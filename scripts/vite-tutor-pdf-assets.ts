import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

/** PDF.js asks for these files by their original names, not individual hashed URLs. */
export function tutorPdfAssets(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const assets = new Map<string, string>();
  for (const group of ["cmaps", "standard_fonts"]) {
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (entry.isFile())
        assets.set(`tutor-pdf/${group}/${entry.name}`, join(root, group, entry.name));
    }
  }
  return {
    name: "cake-tutor-pdf-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = assets.get(req.url?.slice(1) ?? "");
        if (!file) return next();
        res.setHeader("Content-Type", "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of assets)
        this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
    },
  };
}
