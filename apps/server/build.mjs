// Bundle the server, the protocol package and all npm dependencies into dist/main.mjs.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

// Everything is bundled into one file so the image needs no node_modules (smaller on routers).
// pino-pretty is only loaded in an interactive terminal, never in the container.
const external = ["pino-pretty"];

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  minify: true,
  keepNames: true,
  // Some dependencies are CommonJS and call require(); give the ESM bundle one.
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  external,
  logLevel: "info",
  define: { __OPENTIPSOI_VERSION__: JSON.stringify(version) },
};

await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.mjs" });
// The container's first process: starts the newest installed version (see src/launcher.ts).
await build({ ...common, entryPoints: ["src/launcher.ts"], outfile: "dist/launcher.mjs", banner: undefined, sourcemap: false });
