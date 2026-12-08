import { execFile } from "node:child_process";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface BackupFile {
  name: string;
  size: number;
  createdAt: string;
}

/** Connection settings as PG* variables, so the password never appears in a process list. */
export function pgEnv(databaseUrl: string): NodeJS.ProcessEnv {
  const u = new URL(databaseUrl);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
    PGSSLMODE: u.searchParams.get("sslmode") ?? "prefer",
  };
}

/**
 * Save the whole database with pg_dump (custom format, restore with scripts/restore.sh or
 * pg_restore). `prefix` names the kind: "nightly" or "before-1.2.0".
 */
export async function backupDatabase(databaseUrl: string, dir: string, prefix: string): Promise<BackupFile> {
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  const name = `opentipsoi-${prefix}-${stamp}.dump`;
  const file = path.join(dir, name);
  try {
    await run("pg_dump", ["--format=custom", `--file=${file}.part`], {
      env: { ...process.env, ...pgEnv(databaseUrl) },
      timeout: 15 * 60_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (err) {
    await rm(`${file}.part`, { force: true });
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === "ENOENT") throw new Error("pg_dump is not installed here, so the database cannot be backed up.");
    throw new Error(`The database backup failed: ${(e.stderr || e.message).trim().split("\n").pop()}`);
  }
  await rename(`${file}.part`, file);
  const st = await stat(file);
  return { name, size: st.size, createdAt: st.mtime.toISOString() };
}

export async function listBackups(dir: string): Promise<BackupFile[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => /^opentipsoi-.+\.dump$/.test(n));
  } catch {
    return [];
  }
  const files = await Promise.all(
    names.map(async (name) => {
      const st = await stat(path.join(dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString() };
    }),
  );
  return files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Keep the newest `keep` backups and delete the rest. The newest backup made before an update is
 * always kept, so the last update can still be undone. Returns the names deleted.
 */
export async function pruneBackups(dir: string, keep: number): Promise<string[]> {
  const all = await listBackups(dir);
  const lastBeforeUpdate = all.find((b) => b.name.startsWith("opentipsoi-before-"))?.name;
  const old = all.slice(Math.max(1, keep)).filter((b) => b.name !== lastBeforeUpdate);
  await Promise.all(old.map((b) => rm(path.join(dir, b.name), { force: true })));
  return old.map((b) => b.name);
}
