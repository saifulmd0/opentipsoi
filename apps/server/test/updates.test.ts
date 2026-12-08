import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pino } from "pino";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Database } from "../src/db/index.js";
import { LiveEvents } from "../src/live.js";
import { compareVersions } from "../src/updates/semver.js";
import { Updater, type UpdaterOptions } from "../src/updates/service.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(path.join(tmpdir(), "opentipsoi-updates-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

/** A release download like scripts/pack-release.mjs makes, with a stand-in server. */
function makeTarball(version: string, minImageVersion = "1.0.0"): Buffer {
  const stage = path.join(work, `stage-${version}-${Math.random()}`);
  mkdirSync(path.join(stage, "apps/server/dist"), { recursive: true });
  writeFileSync(path.join(stage, "release.json"), JSON.stringify({ version, minImageVersion }));
  writeFileSync(path.join(stage, "apps/server/dist/main.mjs"), "process.send?.({ type: 'ready' });\n");
  const file = `${stage}.tar.gz`;
  execFileSync("tar", ["-czf", file, "-C", stage, "release.json", "apps"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  return readFileSync(file);
}

function fakeGithub(files: Record<string, Buffer | string | object>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const body = files[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    const data = Buffer.isBuffer(body) ? new Uint8Array(body) : typeof body === "string" ? body : JSON.stringify(body);
    return new Response(data);
  }) as typeof fetch;
}

function release(version: string, extra: { minImageVersion?: string } = {}) {
  const base = `https://github.example/dl/v${version}`;
  const tarball = makeTarball(version, extra.minImageVersion);
  const sig = sign(null, tarball, keys.privateKey).toString("base64");
  const api = {
    tag_name: `v${version}`,
    name: `OpenTipsoi ${version}`,
    body: `Changes in ${version}`,
    draft: false,
    prerelease: false,
    published_at: "2026-12-02T10:00:00Z",
    html_url: `https://github.com/test/opentipsoi/releases/tag/v${version}`,
    assets: [
      { name: `opentipsoi-app-${version}.tar.gz`, size: tarball.length, browser_download_url: `${base}/app.tar.gz` },
      { name: `opentipsoi-app-${version}.tar.gz.sig`, size: sig.length, browser_download_url: `${base}/app.sig` },
      { name: "release.json", size: 50, browser_download_url: `${base}/release.json` },
    ],
  };
  return { api, files: { [`${base}/app.tar.gz`]: tarball, [`${base}/app.sig`]: sig, [`${base}/release.json`]: { version, minImageVersion: extra.minImageVersion ?? "1.0.0" } } };
}

// Updater only touches the database for its settings and the activity log.
const fakeDb = {
  select: () => ({ from: () => ({ limit: async () => [] }) }),
  insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }),
} as unknown as Database;

function updater(dataDir: string, fetchImpl: typeof fetch, extra: Partial<UpdaterOptions> = {}) {
  const restart = vi.fn();
  const u = new Updater({
    db: fakeDb,
    logger: pino({ level: "silent" }),
    live: new LiveEvents(),
    databaseUrl: "postgres://u:p@localhost/db",
    repo: "test/opentipsoi",
    currentVersion: "1.0.0",
    imageVersion: "1.0.0",
    dataDir,
    underLauncher: true,
    restart,
    fetch: fetchImpl,
    publicKey,
    backup: async (_url, dir, prefix) => {
      mkdirSync(dir, { recursive: true });
      const name = `opentipsoi-${prefix}-20261202-1000.dump`;
      writeFileSync(path.join(dir, name), "backup");
      return { name, size: 6, createdAt: new Date().toISOString() };
    },
    ...extra,
  });
  return { u, restart };
}

const RELEASES_URL = "https://api.github.com/repos/test/opentipsoi/releases?per_page=20";

async function until(fn: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("versions", () => {
  it("compares numerically", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v2.0.0", "2.0.0")).toBe(0);
    expect(compareVersions("1.0.0-beta", "0.0.1")).toBeLessThan(0);
  });
});

describe("in-app updates", () => {
  it("finds a newer signed release, backs up, unpacks it and asks for a restart", async () => {
    const r1 = release("1.0.1");
    const r0 = release("1.0.0");
    const dataDir = path.join(work, "data-ok");
    const { u, restart } = updater(dataDir, fakeGithub({ [RELEASES_URL]: [r1.api, r0.api], ...r1.files, ...r0.files }));

    const status = await u.check();
    expect(status.canInstall).toBe(true);
    expect(status.available.map((r) => r.version)).toEqual(["1.0.1"]);
    expect(status.available[0]!.notes).toBe("Changes in 1.0.1");

    u.start("1.0.1", null);
    await until(() => restart.mock.calls.length > 0);
    const state = JSON.parse(readFileSync(path.join(dataDir, "updates/state.json"), "utf8"));
    expect(state).toMatchObject({ current: "1.0.1", previous: "1.0.0" });
    expect(existsSync(path.join(dataDir, "updates/releases/1.0.1/apps/server/dist/main.mjs"))).toBe(true);
    expect((await u.status()).backups[0]!.name).toMatch(/^opentipsoi-before-1\.0\.1-/);
    expect((await u.status()).job).toMatchObject({ state: "restarting" });
  });

  it("refuses a download whose signature does not match", async () => {
    const r = release("1.0.2");
    const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    const dataDir = path.join(work, "data-bad-sig");
    const { u, restart } = updater(dataDir, fakeGithub({ [RELEASES_URL]: [r.api], ...r.files }), { publicKey: other });
    await u.check();
    u.start("1.0.2", null);
    await until(() => u["job"]?.state === "failed");
    expect(u["job"]?.error).toMatch(/signature/);
    expect(restart).not.toHaveBeenCalled();
    expect(existsSync(path.join(dataDir, "updates/state.json"))).toBe(false);
  });

  it("does not install a version that needs a newer container image", async () => {
    const r = release("2.0.0", { minImageVersion: "2.0.0" });
    const { u } = updater(path.join(work, "data-image"), fakeGithub({ [RELEASES_URL]: [r.api], ...r.files }));
    const status = await u.check();
    expect(status.available[0]).toMatchObject({ version: "2.0.0", needsNewImage: true });
    expect(() => u.start("2.0.0", null)).toThrow(/newer container image/);
  });

  it("cannot install when not started by the container's launcher", async () => {
    const { u } = updater(path.join(work, "data-dev"), fakeGithub({ [RELEASES_URL]: [] }), { underLauncher: false });
    const status = await u.status();
    expect(status.canInstall).toBe(false);
    expect(() => u.start("1.0.1", null)).toThrow(/not started from its container image/);
  });
});

describe("launcher", () => {
  it("goes back to the built-in version when an installed one cannot start", async () => {
    const builtin = path.join(work, "builtin");
    const data = path.join(work, "launcher-data");
    const marker = path.join(work, "which.txt");
    mkdirSync(path.join(builtin, "apps/server/dist"), { recursive: true });
    writeFileSync(path.join(builtin, "release.json"), JSON.stringify({ version: "1.0.0" }));
    writeFileSync(
      path.join(builtin, "apps/server/dist/main.mjs"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "builtin " + process.env.OPENTIPSOI_IMAGE_VERSION); process.send({ type: "ready" }); setInterval(() => {}, 1000);\n`,
    );
    const broken = path.join(data, "updates/releases/1.0.1/apps/server/dist");
    mkdirSync(broken, { recursive: true });
    writeFileSync(path.join(data, "updates/releases/1.0.1/release.json"), JSON.stringify({ version: "1.0.1" }));
    writeFileSync(path.join(broken, "main.mjs"), "process.exit(1);\n");
    writeFileSync(path.join(data, "updates/state.json"), JSON.stringify({ current: "1.0.1", previous: "1.0.0" }));

    const child = spawn(process.execPath, ["--import", "tsx", path.join(here, "../src/launcher.ts")], {
      env: { ...process.env, OPENTIPSOI_BUILTIN: builtin, OPENTIPSOI_DATA: data },
      stdio: "ignore",
    });
    try {
      await until(() => existsSync(marker), 10_000);
      expect(readFileSync(marker, "utf8")).toBe("builtin 1.0.0");
      const state = JSON.parse(readFileSync(path.join(data, "updates/state.json"), "utf8"));
      expect(state.failed).toEqual(["1.0.1"]);
      expect(state.current).toBeUndefined();
    } finally {
      child.kill("SIGTERM");
    }
  });
});

describe("update check without the GitHub API", () => {
  it("finds the newest release from the release pages when the API refuses, and installs it", async () => {
    const r = release("1.0.3");
    const dl = "https://github.com/test/opentipsoi/releases/download/v1.0.3";
    const files: Record<string, Buffer | string | object> = {
      [`${dl}/opentipsoi-app-1.0.3.tar.gz`]: r.files["https://github.example/dl/v1.0.3/app.tar.gz"]!,
      [`${dl}/opentipsoi-app-1.0.3.tar.gz.sig`]: r.files["https://github.example/dl/v1.0.3/app.sig"]!,
      [`${dl}/release.json`]: { version: "1.0.3", minImageVersion: "1.0.0" },
    };
    const inner = fakeGithub(files);
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.github.com/")) return new Response("API rate limit exceeded", { status: 403 });
      if (url === "https://github.com/test/opentipsoi/releases/latest") {
        expect(init?.redirect).toBe("manual");
        return new Response(null, { status: 302, headers: { location: "https://github.com/test/opentipsoi/releases/tag/v1.0.3" } });
      }
      return inner(input, init);
    }) as typeof fetch;
    const { u, restart } = updater(path.join(work, "data-pages"), fetchImpl);

    const status = await u.check();
    expect(status.checkError).toBeNull();
    expect(status.available).toEqual([expect.objectContaining({ version: "1.0.3", url: "https://github.com/test/opentipsoi/releases/tag/v1.0.3", needsNewImage: false })]);
    u.start("1.0.3", null);
    await until(() => restart.mock.calls.length > 0);
    expect(u["job"]).toMatchObject({ state: "restarting" });
  });

  it("reports both failures when the release pages cannot be read either", async () => {
    const { u } = updater(path.join(work, "data-pages-down"), (async () => new Response("no", { status: 403 })) as unknown as typeof fetch);
    const status = await u.check();
    expect(status.checkError).toMatch(/GitHub answered 403 for https:\/\/api\.github\.com.*release pages: GitHub answered 403/);
    expect(status.available).toEqual([]);
  });
});

describe("backups", () => {
  function backupsIn(dataDir: string, names: string[]) {
    const dir = path.join(dataDir, "backups");
    mkdirSync(dir, { recursive: true });
    // Oldest first: each one a day newer than the one before.
    names.forEach((n, i) => {
      const file = path.join(dir, `opentipsoi-${n}.dump`);
      writeFileSync(file, "x");
      const when = new Date(Date.UTC(2026, 10, 1 + i));
      utimesSync(file, when, when);
    });
    return () => readdirSync(dir).sort();
  }

  it("keeps the newest ones, and always the newest backup from before an update", async () => {
    const dataDir = path.join(work, "data-keep");
    const left = backupsIn(dataDir, ["before-1.0.1-20261101-0300", "nightly-20261102-0200", "manual-20261103-1000", "nightly-20261104-0200", "nightly-20261105-0200"]);
    const { u } = updater(dataDir, fakeGithub({}));
    await u.saveSettings({ backupKeep: 2 });
    expect(left()).toEqual(["opentipsoi-before-1.0.1-20261101-0300.dump", "opentipsoi-nightly-20261104-0200.dump", "opentipsoi-nightly-20261105-0200.dump"]);
    expect((await u.status()).backups.map((b) => b.name)).toHaveLength(3);
  });

  it("deletes one backup, and only real backup files", async () => {
    const dataDir = path.join(work, "data-delete");
    const left = backupsIn(dataDir, ["nightly-20261101-0200", "nightly-20261102-0200"]);
    const { u } = updater(dataDir, fakeGithub({}));
    expect(await u.deleteBackup("opentipsoi-nightly-20261101-0200.dump")).toBe(true);
    expect(left()).toEqual(["opentipsoi-nightly-20261102-0200.dump"]);
    expect(await u.deleteBackup("opentipsoi-nightly-20261101-0200.dump")).toBe(false);
    expect(await u.deleteBackup("../state.json")).toBe(false);
    expect(await u.deleteBackup("opentipsoi-x/../../y.dump")).toBe(false);
  });
});
