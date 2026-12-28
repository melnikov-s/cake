/* global console, process */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

// What a day of session-record and application-state updates writes to disk, on generated data.
// It never reads your Cake data.
// Usage: pnpm measure:state-writes [--baseline-ref REV] [--scale 1]
const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const baseline = option("--baseline-ref");
const workload = "scripts/performance/state-writes.ts";
const directory = await mkdtemp(join(tmpdir(), "cake-state-writes-bundle-"));
try {
  let source = root;
  if (baseline) {
    // The complete older source, with today's workload.
    source = join(directory, "source");
    await mkdir(join(source, "scripts/performance"), { recursive: true });
    const archive = join(directory, "source.tar");
    execFileSync(
      "git",
      ["archive", "-o", archive, baseline, "src", "docs", "tests/fixtures", "tsconfig.json"],
      {
        cwd: root,
      },
    );
    execFileSync("tar", ["-xf", archive, "-C", source]);
    await copyFile(join(root, workload), join(source, workload));
  }
  // External packages resolve beside the bundle, not from the checkout.
  await symlink(join(root, "node_modules"), join(directory, "node_modules"));
  const bundle = join(directory, "workload.mjs");
  await build({
    absWorkingDir: source,
    entryPoints: [workload],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    loader: { ".md": "text" },
    plugins: [
      {
        // Vite's `?raw` text imports.
        name: "raw-text",
        setup(builder) {
          builder.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({
            path: resolve(resolveDir, path.slice(0, -"?raw".length)),
            namespace: "raw-text",
          }));
          builder.onLoad({ filter: /.*/, namespace: "raw-text" }, async ({ path }) => ({
            contents: await readFile(path, "utf8"),
            loader: "text",
          }));
        },
      },
    ],
    sourcemap: "inline",
    logLevel: "error",
  });
  console.log(`Implementation: ${baseline ?? "working tree"}`);
  const result = spawnSync(process.execPath, [bundle, option("--scale") ?? "1"], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
