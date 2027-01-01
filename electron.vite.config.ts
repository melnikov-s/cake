import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { rStateTreeInspector } from "r-state-tree/devtools/vite";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

import { recordUsedCode } from "./scripts/used-code/instrument";
import { assetFileNames } from "./scripts/vite-pdf-decoders";
import { standardDecorators } from "./scripts/vite-standard-decorators";
import { buildIdentity, sourceCommit } from "./scripts/build-identity.mjs";
import { buildNativeAssets, nativeBuildMode } from "./scripts/native-build-mode.mjs";

const buildDefine = { __CAKE_BUILD_ID__: JSON.stringify(buildIdentity()) };

// Read before the sources: a commit made during the build then still counts as newer.
const commit = sourceCommit();

const manualReload = process.env.CAKE_MANUAL_RELOAD === "1";

export default defineConfig({
  main: {
    define: buildDefine,
    plugins: [
      ...recordUsedCode(),
      externalizeDepsPlugin(),
      {
        name: "cake-source-build",
        generateBundle() {
          if (commit)
            this.emitFile({
              type: "asset",
              fileName: "source-build.json",
              source: JSON.stringify({ commit, mode: nativeBuildMode() }),
            });
        },
      },
      {
        name: "cake-native-speech",
        async writeBundle(options) {
          if (!options.dir) throw new Error("Cake's main bundle requires an output directory");
          await buildNativeAssets(join(options.dir, "native"), async (script, output) => {
            console.log(`[cake] Running ${script}`);
            await new Promise<void>((resolveBuild, reject) => {
              const child = spawn(
                process.execPath,
                [resolve(import.meta.dirname, "scripts", script), output],
                { stdio: "inherit" },
              );
              child.once("error", reject);
              child.once("close", (code, signal) => {
                if (code === 0) resolveBuild();
                else reject(new Error(`${script} failed (${signal ?? code})`));
              });
            });
          });
        },
      },
    ],
    build: {
      rollupOptions: {
        input: {
          main: resolve(import.meta.dirname, "src/main/main-bootstrap.ts"),
        },
        // The dynamic desktop entry uses import.meta.dirname for native/preload assets.
        // Keep it beside the bootstrap, not in Rollup's default chunks/ directory.
        output: { entryFileNames: "[name].js", chunkFileNames: "[name]-[hash].js" },
      },
    },
  },
  preload: {
    plugins: [...recordUsedCode(), externalizeDepsPlugin({ exclude: ["zod"] })],
    build: {
      rollupOptions: {
        input: resolve(import.meta.dirname, "src/preload/preload.ts"),
        output: {
          format: "cjs",
          entryFileNames: "preload.cjs",
        },
      },
    },
  },
  renderer: {
    define: buildDefine,
    root: resolve(import.meta.dirname, "src/renderer"),
    server: { host: "127.0.0.1", hmr: !manualReload },
    oxc: {
      target: "es2022",
    },
    resolve: {
      alias: {
        "@": resolve(import.meta.dirname, "src/renderer"),
      },
    },
    // Vite's esbuild CSS optimizer supports native ::highlight(); Tailwind's
    // redundant Lightning CSS pass reports this valid selector as unsupported.
    plugins: [
      ...recordUsedCode(),
      react(),
      tailwindcss({ optimize: false }),
      rStateTreeInspector({
        relayFile: resolve(import.meta.dirname, ".r-state-tree-inspector.json"),
      }),
      standardDecorators(),
    ],
    worker: { format: "es", plugins: recordUsedCode },
    build: {
      // Keep third-party editor assets as local files under Cake's intentionally narrow CSP.
      assetsInlineLimit: 0,
      cssMinify: "esbuild",
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, "src/renderer/index.html"),
          "rpc-test-harness": resolve(import.meta.dirname, "src/renderer/rpc-test-harness.html"),
        },
        output: { assetFileNames },
      },
    },
  },
});
