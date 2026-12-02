// Package a built OpenTipsoi (npm run build) as the download the in-app updater installs:
//   release/opentipsoi-app-<version>.tar.gz       the server, its migrations and the web interface
//   release/opentipsoi-app-<version>.tar.gz.sig   Ed25519 signature (base64), checked before installing
//   release/release.json                          version, and the oldest container image it runs on
// The signing key comes from UPDATE_SIGNING_KEY (PEM text) or UPDATE_SIGNING_KEY_FILE.
import { execFileSync } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const minImageVersion = pkg.opentipsoi?.minImageVersion ?? version;

const parts = ["apps/server/dist/main.mjs", "apps/server/dist/main.mjs.map", "apps/server/dist/launcher.mjs", "apps/server/drizzle", "apps/web/dist"];
for (const p of parts) if (!existsSync(path.join(root, p))) throw new Error(`${p} is missing: run npm run build first`);

const out = path.join(root, "release");
const stage = path.join(out, "stage");
rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const manifest = { version, minImageVersion };
writeFileSync(path.join(stage, "release.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(path.join(out, "release.json"), JSON.stringify(manifest, null, 2) + "\n");
for (const p of parts) {
  mkdirSync(path.dirname(path.join(stage, p)), { recursive: true });
  execFileSync("cp", ["-R", path.join(root, p), path.join(stage, p)]);
}

const tarball = path.join(out, `opentipsoi-app-${version}.tar.gz`);
// COPYFILE_DISABLE stops macOS tar adding ._ files.
execFileSync("tar", ["-czf", tarball, "-C", stage, "release.json", "apps"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
rmSync(stage, { recursive: true, force: true });

const keyText = process.env.UPDATE_SIGNING_KEY || (process.env.UPDATE_SIGNING_KEY_FILE && readFileSync(process.env.UPDATE_SIGNING_KEY_FILE, "utf8"));
if (keyText) {
  const signature = sign(null, readFileSync(tarball), createPrivateKey(keyText));
  writeFileSync(`${tarball}.sig`, signature.toString("base64") + "\n");
  console.log(`signed ${path.basename(tarball)}`);
} else {
  console.warn("UPDATE_SIGNING_KEY not set: the package is NOT signed, and servers will refuse to install it.");
}
console.log(`packed OpenTipsoi ${version} (runs on images ${minImageVersion} and later) into release/`);
