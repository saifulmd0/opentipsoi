import { execFile } from "node:child_process";
import { verify } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Logger } from "pino";
import type { AuthUser } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { auditLog, companySettings, updateSettings } from "../db/schema.js";
import type { LiveEvents } from "../live.js";
import { backupDatabase, listBackups, pruneBackups, type BackupFile } from "./backup.js";
import { UPDATE_PUBLIC_KEY } from "./key.js";
import { compareVersions, parseVersion } from "./semver.js";

const run = promisify(execFile);

export interface ReleaseInfo {
  version: string;
  notes: string;
  publishedAt: string | null;
  url: string;
  /** This release needs a newer container image than the one running (new Node.js, system packages). */
  needsNewImage: boolean;
  minImageVersion: string | null;
}

export interface UpdateJob {
  version: string;
  state: "running" | "failed" | "restarting";
  step: string;
  error?: string;
  startedAt: string;
}

export interface UpdateSettings {
  autoInstall: boolean;
  installHour: number;
  /** How many database backups to keep. */
  backupKeep: number;
}

export interface UpdateStatus {
  currentVersion: string;
  imageVersion: string | null;
  repo: string;
  canInstall: boolean;
  cannotInstallReason: string | null;
  /** Newer releases, newest first. */
  available: ReleaseInfo[];
  checkedAt: string | null;
  checkError: string | null;
  /** Versions that were installed but could not start, so OpenTipsoi went back. */
  failedVersions: string[];
  settings: UpdateSettings;
  job: UpdateJob | null;
  nightlyBackups: boolean;
  backups: BackupFile[];
}

interface GithubAsset {
  name: string;
  size: number;
  browser_download_url: string;
}
interface GithubRelease {
  tag_name: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  html_url: string;
  assets: GithubAsset[];
}

interface Candidate extends ReleaseInfo {
  tarball: GithubAsset;
  signature: GithubAsset;
}

interface LauncherState {
  current?: string;
  previous?: string;
  failed?: string[];
}

export interface UpdaterOptions {
  db: Database;
  logger: Logger;
  live: LiveEvents;
  databaseUrl: string;
  /** owner/name on GitHub. */
  repo: string;
  currentVersion: string;
  /** Version built into the container image (from the launcher); null when not in the container. */
  imageVersion: string | null;
  /** Writable folder for downloaded versions and backups (/data in the container). */
  dataDir: string | null;
  /** Started by the container's launcher, which can switch versions. */
  underLauncher: boolean;
  /** Stop the server so the launcher starts the new version. */
  restart: () => void;
  /** Back up the database every night into dataDir/backups (for routers, which have no backup container). */
  nightlyBackups?: boolean;
  /** Check GitHub for new versions (off in tests). */
  checkForUpdates?: boolean;
  fetch?: typeof fetch;
  publicKey?: string;
  /** Replaces pg_dump in tests. */
  backup?: typeof backupDatabase;
}

const MAX_DOWNLOAD = 100 * 1024 * 1024;
const CHECK_EVERY_MS = 6 * 3600_000;
const tarballName = (v: string) => `opentipsoi-app-${v}.tar.gz`;

/** Finds, checks, downloads and installs new versions of OpenTipsoi from GitHub releases. */
export class Updater {
  private readonly log: Logger;
  private readonly fetch: typeof fetch;
  private candidates: Candidate[] = [];
  private checkedAt: Date | null = null;
  private checkError: string | null = null;
  private job: UpdateJob | null = null;
  private timer: NodeJS.Timeout | null = null;
  private autoTriedOn: string | null = null;
  private nightlyRunning = false;

  constructor(private readonly opts: UpdaterOptions) {
    this.log = opts.logger.child({ component: "updates" });
    this.fetch = opts.fetch ?? fetch;
  }

  private get updatesDir() {
    return this.opts.dataDir ? path.join(this.opts.dataDir, "updates") : null;
  }
  private get backupDir() {
    return this.opts.dataDir ? path.join(this.opts.dataDir, "backups") : null;
  }

  private cannotInstallReason(): string | null {
    if (!this.opts.underLauncher || !this.opts.dataDir) {
      return "This copy of OpenTipsoi was not started from its container image, so it cannot install updates itself. Update it the way it was installed.";
    }
    return null;
  }

  async settings(): Promise<UpdateSettings> {
    const [row] = await this.opts.db.select().from(updateSettings).limit(1);
    return { autoInstall: row?.autoInstall ?? false, installHour: row?.installHour ?? 3, backupKeep: row?.backupKeep ?? 14 };
  }

  async saveSettings(patch: Partial<UpdateSettings>) {
    const now = new Date();
    await this.opts.db
      .insert(updateSettings)
      .values({ id: 1, ...patch, updatedAt: now })
      .onConflictDoUpdate({ target: updateSettings.id, set: { ...patch, updatedAt: now } });
    if (patch.backupKeep !== undefined) await this.limitBackups(patch.backupKeep);
  }

  /** Delete backups beyond the number to keep. */
  private async limitBackups(keep?: number): Promise<void> {
    if (!this.backupDir) return;
    const deleted = await pruneBackups(this.backupDir, keep ?? (await this.settings()).backupKeep);
    if (deleted.length) this.log.info({ deleted }, "old backups deleted");
  }

  private async launcherState(): Promise<LauncherState> {
    if (!this.updatesDir) return {};
    try {
      return JSON.parse(await readFile(path.join(this.updatesDir, "state.json"), "utf8")) as LauncherState;
    } catch {
      return {};
    }
  }

  private async writeLauncherState(state: LauncherState) {
    const dir = this.updatesDir!;
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "state.json");
    await writeFile(`${file}.tmp`, JSON.stringify(state, null, 2));
    await rename(`${file}.tmp`, file);
  }

  async status(): Promise<UpdateStatus> {
    const reason = this.cannotInstallReason();
    const state = await this.launcherState();
    return {
      currentVersion: this.opts.currentVersion,
      imageVersion: this.opts.imageVersion,
      repo: this.opts.repo,
      canInstall: !reason,
      cannotInstallReason: reason,
      available: this.candidates.map(({ tarball: _t, signature: _s, ...r }) => r),
      checkedAt: this.checkedAt?.toISOString() ?? null,
      checkError: this.checkError,
      failedVersions: state.failed ?? [],
      settings: await this.settings(),
      job: this.job,
      nightlyBackups: !!this.opts.nightlyBackups && !!this.backupDir,
      backups: this.backupDir ? await listBackups(this.backupDir) : [],
    };
  }

  private async getJson<T>(url: string): Promise<T> {
    const res = await this.fetch(url, {
      headers: { accept: "application/vnd.github+json", "user-agent": `OpenTipsoi/${this.opts.currentVersion}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url}`);
    return (await res.json()) as T;
  }

  /** Ask GitHub which releases are newer than this one. */
  async check(): Promise<UpdateStatus> {
    try {
      const releases = await this.getJson<GithubRelease[]>(`https://api.github.com/repos/${this.opts.repo}/releases?per_page=20`);
      const found: Candidate[] = [];
      for (const r of releases) {
        const version = r.tag_name.replace(/^v/, "");
        if (r.draft || r.prerelease || !parseVersion(version) || compareVersions(version, this.opts.currentVersion) <= 0) continue;
        const tarball = r.assets.find((a) => a.name === tarballName(version));
        const signature = r.assets.find((a) => a.name === `${tarballName(version)}.sig`);
        if (!tarball || !signature) continue;
        const manifest = r.assets.find((a) => a.name === "release.json");
        let minImageVersion: string | null = null;
        if (manifest) {
          try {
            minImageVersion = (await this.getJson<{ minImageVersion?: string }>(manifest.browser_download_url)).minImageVersion ?? null;
          } catch {
            // The signed copy inside the download is checked again before installing.
          }
        }
        found.push({
          version,
          notes: (r.body ?? "").trim(),
          publishedAt: r.published_at,
          url: r.html_url,
          minImageVersion,
          needsNewImage: this.needsNewImage(minImageVersion),
          tarball,
          signature,
        });
      }
      this.candidates = found.sort((a, b) => compareVersions(b.version, a.version));
      this.checkError = null;
    } catch (err) {
      // GitHub's API allows only 60 unsigned requests an hour per internet address, which a shared
      // connection can use up. The public release pages have no such limit: ask them instead.
      this.log.warn({ err }, "update check through the GitHub API failed, trying the release pages");
      try {
        this.candidates = await this.checkReleasePages();
        this.checkError = null;
      } catch (err2) {
        this.checkError = `Could not check for updates: ${(err as Error).message}; the release pages: ${(err2 as Error).message}`;
        this.log.warn({ err: err2 }, "update check failed");
      }
    }
    this.checkedAt = new Date();
    return this.status();
  }

/**
   * The newest release from GitHub's public pages instead of its API: /releases/latest redirects to
   * the newest release's tag, and its files are at /releases/download/<tag>/. Only the newest
   * version is found this way, without its notes; the download is still checked against its signature.
   */
  private async checkReleasePages(): Promise<Candidate[]> {
    const base = `https://github.com/${this.opts.repo}/releases`;
    const res = await this.fetch(`${base}/latest`, {
      headers: { "user-agent": `OpenTipsoi/${this.opts.currentVersion}` },
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    const tag = /\/releases\/tag\/([^/?#]+)$/.exec(res.headers.get("location") ?? "")?.[1];
    if (!tag) throw new Error(`GitHub answered ${res.status} for ${base}/latest`);
    const version = decodeURIComponent(tag).replace(/^v/, "");
    if (!parseVersion(version) || compareVersions(version, this.opts.currentVersion) <= 0) return [];
    const dl = `${base}/download/${tag}`;
    const asset = (name: string): GithubAsset => ({ name, size: 0, browser_download_url: `${dl}/${name}` });
    // Make sure the release has its files before offering it.
    const manifest = await this.getJson<{ version?: string; minImageVersion?: string }>(`${dl}/release.json`);
    if (manifest.version && manifest.version !== version) throw new Error(`release.json of ${tag} names version ${manifest.version}`);
    const minImageVersion = manifest.minImageVersion ?? null;
    return [
      {
        version,
        notes: "",
        publishedAt: null,
        url: `${base}/tag/${tag}`,
        minImageVersion,
        needsNewImage: this.needsNewImage(minImageVersion),
        tarball: asset(tarballName(version)),
        signature: asset(`${tarballName(version)}.sig`),
      },
    ];
  }

  private needsNewImage(minImageVersion: string | null) {
    return !!minImageVersion && !!this.opts.imageVersion && compareVersions(this.opts.imageVersion, minImageVersion) < 0;
  }

  private progress(step: string) {
    if (!this.job) return;
    this.job = { ...this.job, step };
    this.opts.live.publish({ type: "update", job: this.job });
    this.log.info({ version: this.job.version }, step);
  }

  /** Start installing `version` in the background. Returns at once; progress goes out as live events. */
  start(version: string, user: AuthUser | null): UpdateJob {
    const reason = this.cannotInstallReason();
    if (reason) throw new UpdateError(reason);
    if (this.job && this.job.state !== "failed") throw new UpdateError("An update is already being installed.");
    const candidate = this.candidates.find((c) => c.version === version);
    if (!candidate) throw new UpdateError(`Version ${version} is not available. Check for updates first.`);
    if (candidate.needsNewImage) throw new UpdateError(newImageMessage(candidate.minImageVersion!));
    this.job = { version, state: "running", step: "Starting", startedAt: new Date().toISOString() };
    void this.install(candidate, user);
    return this.job;
  }

  private async install(c: Candidate, user: AuthUser | null) {
    const updates = this.updatesDir!;
    const downloads = path.join(updates, "downloads");
    const releases = path.join(updates, "releases");
    const tmp = path.join(releases, `.unpacking-${c.version}`);
    try {
      await mkdir(downloads, { recursive: true });
      await mkdir(releases, { recursive: true });

      this.progress("Downloading");
      if (c.tarball.size > MAX_DOWNLOAD) throw new Error("The download is larger than expected.");
      const [data, sig] = await Promise.all([this.download(c.tarball.browser_download_url), this.download(c.signature.browser_download_url)]);

      this.progress("Checking the signature");
      const signature = Buffer.from(sig.toString("utf8").trim(), "base64");
      if (!verify(null, data, this.opts.publicKey ?? UPDATE_PUBLIC_KEY, signature)) {
        throw new Error("The download's signature does not match, so it was not installed.");
      }
      const file = path.join(downloads, tarballName(c.version));
      await writeFile(file, data);

      this.progress("Unpacking");
      await rm(tmp, { recursive: true, force: true });
      await mkdir(tmp, { recursive: true });
      await run("tar", ["-xzf", file, "-C", tmp], { timeout: 5 * 60_000 });
      const manifest = JSON.parse(await readFile(path.join(tmp, "release.json"), "utf8")) as { version?: string; minImageVersion?: string };
      if (manifest.version !== c.version) throw new Error("The download contains a different version than expected.");
      if (this.needsNewImage(manifest.minImageVersion ?? null)) throw new Error(newImageMessage(manifest.minImageVersion!));
      await stat(path.join(tmp, "apps/server/dist/main.mjs"));
      await rm(file, { force: true });

      this.progress("Backing up the database");
      const backup = await (this.opts.backup ?? backupDatabase)(this.opts.databaseUrl, this.backupDir!, `before-${c.version}`);
      await this.limitBackups();

      const target = path.join(releases, c.version);
      await rm(target, { recursive: true, force: true });
      await rename(tmp, target);
      const state = await this.launcherState();
      await this.writeLauncherState({
        current: c.version,
        previous: this.opts.currentVersion,
        failed: (state.failed ?? []).filter((v) => v !== c.version),
      });
      await this.pruneReleases([c.version, this.opts.currentVersion]);

      await this.opts.db.insert(auditLog).values({
        userId: user && !user.isApiKey ? user.id : null,
        actor: user ? (user.isApiKey ? "API key" : `${user.name} <${user.email}>`) : "automatic update",
        action: "update.install",
        entity: "system",
        entityId: c.version,
        details: { from: this.opts.currentVersion, to: c.version, backup: backup.name },
      });

      this.job = { ...this.job!, state: "restarting", step: "Restarting" };
      this.opts.live.publish({ type: "update", job: this.job });
      this.log.info({ from: this.opts.currentVersion, to: c.version, backup: backup.name }, "update installed, restarting");
      setTimeout(() => this.opts.restart(), 1000).unref();
    } catch (err) {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      this.job = { ...this.job!, state: "failed", error: (err as Error).message };
      this.opts.live.publish({ type: "update", job: this.job });
      this.log.error({ err, version: c.version }, "update failed");
    }
  }

  private async download(url: string): Promise<Buffer> {
    const res = await this.fetch(url, {
      headers: { "user-agent": `OpenTipsoi/${this.opts.currentVersion}` },
      redirect: "follow",
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!res.ok) throw new Error(`The download failed (${res.status}).`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD) throw new Error("The download is larger than expected.");
    return buf;
  }

  private async pruneReleases(keep: string[]) {
    const dir = path.join(this.updatesDir!, "releases");
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!keep.includes(name)) await rm(path.join(dir, name), { recursive: true, force: true });
    }
  }

  async backupNow(prefix = "manual"): Promise<BackupFile> {
    if (!this.backupDir) throw new UpdateError("There is no data folder to keep backups in.");
    const b = await backupDatabase(this.opts.databaseUrl, this.backupDir, prefix);
    await this.limitBackups();
    return b;
  }

  /** Delete one backup for good. */
  async deleteBackup(name: string): Promise<boolean> {
    const file = this.backupPath(name);
    if (!file) return false;
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return false;
    await rm(file, { force: true });
    return true;
  }

  backupPath(name: string): string | null {
    if (!this.backupDir || !/^opentipsoi-[A-Za-z0-9.-]+\.dump$/.test(name)) return null;
    return path.join(this.backupDir, name);
  }

  /** Check every 6 hours; install automatically and take nightly backups when turned on. */
  startSchedule() {
    if (this.timer) return;
    const tick = () => void this.tick().catch((err) => this.log.error({ err }, "update schedule failed"));
    setTimeout(tick, 60_000).unref();
    this.timer = setInterval(tick, 10 * 60_000);
    this.timer.unref();
  }

  stopSchedule() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick() {
    const [company] = await this.opts.db.select({ timeZone: companySettings.timeZone }).from(companySettings).limit(1);
    const tz = company?.timeZone ?? "Asia/Dhaka";
    const now = new Date();
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(now));

    if (this.opts.nightlyBackups && this.backupDir && hour >= 2 && !this.nightlyRunning) {
      // One a day: skip if the last nightly backup is less than 20 hours old.
      const done = (await listBackups(this.backupDir)).some(
        (b) => b.name.startsWith("opentipsoi-nightly-") && now.getTime() - new Date(b.createdAt).getTime() < 20 * 3600_000,
      );
      if (!done) {
        this.nightlyRunning = true;
        try {
          const b = await backupDatabase(this.opts.databaseUrl, this.backupDir, "nightly");
          await this.limitBackups();
          this.log.info({ file: b.name, size: b.size }, "nightly backup saved");
        } catch (err) {
          this.log.error({ err }, "nightly backup failed");
        } finally {
          this.nightlyRunning = false;
        }
      }
    }

    if (this.opts.checkForUpdates === false) return;
    if (!this.checkedAt || now.getTime() - this.checkedAt.getTime() > CHECK_EVERY_MS) await this.check();

    const settings = await this.settings();
    if (!settings.autoInstall || hour !== settings.installHour || this.autoTriedOn === today || this.cannotInstallReason()) return;
    const failed = (await this.launcherState()).failed ?? [];
    const next = this.candidates.find((c) => !c.needsNewImage && !failed.includes(c.version));
    if (!next || (this.job && this.job.state !== "failed")) return;
    this.autoTriedOn = today;
    this.log.info({ version: next.version }, "installing update automatically");
    this.start(next.version, null);
  }
}

export class UpdateError extends Error {}

function newImageMessage(min: string) {
  return `Version needs a newer container image (${min} or later). Update the image as described in docs/UPDATING.md.`;
}
