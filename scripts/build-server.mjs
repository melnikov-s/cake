import { build } from "esbuild";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import process from "node:process";

import { buildIdentity } from "./build-identity.mjs";
import { recordUsedCodeInServer } from "./used-code/instrument.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

/** Bundle Cake source, raw prompts and inline images; reuse the installed Node dependencies. */
export const serverBuildOptions = {
  absWorkingDir: root,
  define: { __CAKE_BUILD_ID__: JSON.stringify(buildIdentity()) },
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  target: "node22",
  plugins: [
    ...recordUsedCodeInServer(),
    {
      name: "raw-prompts",
      setup(builder) {
        builder.onResolve({ filter: /\?raw$/ }, (args) => ({
          path: resolve(args.resolveDir, args.path.slice(0, -4)),
          namespace: "raw",
        }));
        builder.onLoad({ filter: /.*/, namespace: "raw" }, async (args) => ({
          contents: await readFile(args.path, "utf8"),
          loader: "text",
        }));
      },
    },
    {
      name: "inline-assets",
      setup(builder) {
        builder.onResolve({ filter: /\?inline$/ }, (args) => ({
          path: resolve(args.resolveDir, args.path.slice(0, -7)),
          namespace: "inline",
        }));
        builder.onLoad({ filter: /.*/, namespace: "inline" }, async (args) => ({
          contents: await readFile(args.path),
          loader: "dataurl",
        }));
      },
    },
  ],
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outdir = "out/server";
  await rm(resolve(root, outdir), { recursive: true, force: true });
  await build({
    ...serverBuildOptions,
    entryPoints: { main: "src/server/main.ts" },
    outdir,
    outExtension: { ".js": ".mjs" },
    // One file would hoist a built-in integration's npm imports into the entry and load them
    // while it is off. Separate chunks load only when their dynamic import runs.
    splitting: true,
    chunkNames: "[name]-[hash]",
    sourcemap: true,
  });
}
