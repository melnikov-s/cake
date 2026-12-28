import { build } from "esbuild";
import { serverBuildOptions } from "../build-server.mjs";
import { lockCheckout } from "../checkout-lock.mjs";
import { electronCapturePath, queueElectronEntrypoint } from "../electron-run-queue.mjs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { captureWork } from "./arguments.ts";

const work = captureWork(process.argv.slice(2));
if (work !== "none") {
  // Supervised like every other launch, so an aborted capture leaves no application behind.
  await queueElectronEntrypoint({ queuePath: electronCapturePath(), unlimited: true });
  // Until this process ends: the capture goes on after the import below has returned.
  process.once("exit", await lockCheckout("screenshots"));
  process.once("exit", await lockCheckout("out", { shared: work === "capture" }));
}

// Native type stripping cannot resolve the app's extensionless source imports.
// Compile the existing harness, retaining its directory-relative paths and CLI.
const output = join(import.meta.dirname, `.compiled-cli-${process.pid}.mjs`);
try {
  await build({
    entryPoints: [join(import.meta.dirname, "cli.ts")],
    outfile: output,
    bundle: true,
    platform: "node",
    packages: "external",
    // Keep the import.meta.url of the queue scripts anchored in scripts/, not this bundled CLI.
    external: ["../queued-electron.mjs", "../validation-queue.mjs"],
    format: "esm",
    // The harness imports backend source, which uses Vite's `?raw` and `?inline`.
    plugins: serverBuildOptions.plugins,
    logLevel: "silent",
  });
  await import(pathToFileURL(output).href);
} finally {
  // esbuild emits a sibling stylesheet when the bundle imports CSS.
  const stylesheet = output.replace(/\.mjs$/, ".css");
  await Promise.all(
    [output, stylesheet].map((path) =>
      unlink(path).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      }),
    ),
  );
}
