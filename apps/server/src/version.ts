import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

declare const __OPENTIPSOI_VERSION__: string | undefined;

/** The version of this build: set by build.mjs, or read from package.json when run from source. */
export const APP_VERSION: string = typeof __OPENTIPSOI_VERSION__ === "string" ? __OPENTIPSOI_VERSION__ : sourceVersion();

function sourceVersion(): string {
  try {
    const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../package.json");
    return (JSON.parse(readFileSync(pkg, "utf8")) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}
