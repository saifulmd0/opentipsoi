/**
 * The container's first process. It runs the OpenTipsoi server as a child and:
 *  - starts the newest installed version: the one built into the image, or a newer one that
 *    the in-app updater unpacked into the data folder;
 *  - restarts the server when it asks to (after an update) or when it crashes, with a growing
 *    pause, because a MikroTik router does not restart a container whose program stopped;
 *  - goes back to the previous version if a new one stops before it is ready.
 *
 * It stays small and has no dependencies, because it is the one part an update cannot replace.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chownSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RESTART_EXIT_CODE } from "./updates/restart.js";
import { compareVersions } from "./updates/semver.js";

const BUILTIN = process.env.OPENTIPSOI_BUILTIN ?? "/app/release";
const DATA = process.env.OPENTIPSOI_DATA ?? "/data";
const RUN_AS = process.env.OPENTIPSOI_RUN_AS ?? "app";
const UPDATES = path.join(DATA, "updates");
const STATE_FILE = path.join(UPDATES, "state.json");

interface State {
  /** Version to run, if newer than the image's own. */
  current?: string;
  /** The version that ran before `current`, to go back to. */
  previous?: string;
  /** Versions that stopped before they were ready. Never started again. */
  failed?: string[];
}

const log = (msg: string) => console.log(JSON.stringify({ level: 30, time: Date.now(), component: "launcher", msg }));

function readState(): State {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
  } catch {
    return {};
  }
}

function writeState(state: State) {
  mkdirSync(UPDATES, { recursive: true });
  writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

function versionOf(dir: string): string | null {
  try {
    return (JSON.parse(readFileSync(path.join(dir, "release.json"), "utf8")) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}

const entry = (dir: string) => path.join(dir, "apps/server/dist/main.mjs");
const releaseDir = (version: string) => path.join(UPDATES, "releases", version);

/** uid/gid of the unprivileged user the server runs as, when the launcher runs as root. */
function runAsIds(): { uid: number; gid: number } | null {
  if (typeof process.getuid !== "function" || process.getuid() !== 0) return null;
  try {
    const line = readFileSync("/etc/passwd", "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${RUN_AS}:`));
    if (!line) return null;
    const [, , uid, gid] = line.split(":");
    return { uid: Number(uid), gid: Number(gid) };
  } catch {
    return null;
  }
}

/** Data folders mounted from a router disk or a fresh volume may belong to root: hand them over. */
function prepareDataDir(ids: { uid: number; gid: number } | null) {
  try {
    mkdirSync(DATA, { recursive: true });
    if (!ids) return;
    const fix = (p: string, depth: number) => {
      const st = statSync(p);
      if (st.uid !== ids.uid) chownSync(p, ids.uid, ids.gid);
      if (st.isDirectory() && depth > 0) for (const name of readdirSync(p)) fix(path.join(p, name), depth - 1);
    };
    fix(DATA, 2);
  } catch (err) {
    log(`could not prepare ${DATA}: ${(err as Error).message}`);
  }
}

function choose(builtinVersion: string): { dir: string; version: string; downloaded: boolean } {
  const state = readState();
  const v = state.current;
  if (v && !state.failed?.includes(v) && existsSync(entry(releaseDir(v))) && compareVersions(v, builtinVersion) > 0) {
    return { dir: releaseDir(v), version: v, downloaded: true };
  }
  return { dir: BUILTIN, version: builtinVersion, downloaded: false };
}

function main() {
  const builtinVersion = versionOf(BUILTIN);
  if (!builtinVersion || !existsSync(entry(BUILTIN))) {
    log(`no OpenTipsoi build found in ${BUILTIN}`);
    process.exit(1);
  }
  const ids = runAsIds();
  prepareDataDir(ids);

  let child: ChildProcess | null = null;
  let stopping = false;
  let pause = 2000;

  const start = () => {
    const pick = choose(builtinVersion);
    log(`starting OpenTipsoi ${pick.version}${pick.downloaded ? " (installed update)" : ""}`);
    const startedAt = Date.now();
    let ready = false;
    const c = spawn(process.execPath, ["--enable-source-maps", entry(pick.dir)], {
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      env: {
        ...process.env,
        OPENTIPSOI_LAUNCHER: "1",
        OPENTIPSOI_IMAGE_VERSION: builtinVersion,
        OPENTIPSOI_DATA: DATA,
      },
      ...(ids ?? {}),
    });
    child = c;
    c.on("message", (m: { type?: string }) => {
      if (m?.type !== "ready") return;
      ready = true;
      pause = 2000;
    });
    c.on("exit", (code, signal) => {
      child = null;
      if (stopping) process.exit(code ?? 0);
      if (code === RESTART_EXIT_CODE) {
        log("restarting to switch versions");
        return start();
      }
      if (!ready && pick.downloaded) {
        // The new version could not start: go back and do not try it again.
        const state = readState();
        const back = state.previous && state.previous !== pick.version && compareVersions(state.previous, builtinVersion) > 0 ? state.previous : undefined;
        writeState({ current: back, previous: undefined, failed: [...new Set([...(state.failed ?? []), pick.version])] });
        log(`version ${pick.version} stopped before it was ready (code ${code ?? signal}); going back to ${back ?? builtinVersion}`);
        return start();
      }
      if (Date.now() - startedAt > 5 * 60_000) pause = 2000;
      log(`OpenTipsoi stopped (code ${code ?? signal}); starting again in ${pause / 1000} s`);
      setTimeout(start, pause);
      pause = Math.min(pause * 2, 60_000);
    });
  };

  const stop = (sig: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    if (!child) process.exit(0);
    child.kill(sig);
    setTimeout(() => process.exit(0), 15_000).unref();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  start();
}

main();
