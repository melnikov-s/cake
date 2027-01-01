import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { rStateTreeInspector } from "r-state-tree/devtools/vite";
import { assetFileNames } from "./scripts/vite-pdf-decoders.ts";
import { recordUsedCode } from "./scripts/used-code/instrument.ts";
import { standardDecorators } from "./scripts/vite-standard-decorators.ts";

export default defineConfig({
  root: resolve(import.meta.dirname, "src/renderer/browser"),
  publicDir: resolve(import.meta.dirname, "src/renderer/public"),
  resolve: { alias: { "@": resolve(import.meta.dirname, "src/renderer") } },
  // Use Vite's esbuild CSS optimizer, which recognizes native ::highlight().
  server: { host: "127.0.0.1" },
  plugins: [
    ...recordUsedCode(),
    react(),
    tailwindcss({ optimize: false }),
    rStateTreeInspector({
      relayFile: resolve(import.meta.dirname, ".r-state-tree-browser-inspector.json"),
    }),
    standardDecorators(),
  ],
  oxc: { target: "es2022" },
  worker: { format: "es", plugins: recordUsedCode },
  build: {
    outDir: resolve(import.meta.dirname, "out/browser"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    cssMinify: "esbuild",
    sourcemap: false,
    rollupOptions: { output: { assetFileNames } },
  },
});
