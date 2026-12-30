/* global console, process */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

// To-do, session-list and Workboard calls on a generated profile with 2,023 worktree records.
// It never reads your Cake or Pi data, and sends no prompts.
// Usage: pnpm measure:worktree-scale [--baseline-ref REV] [--samples 15] [--counts] [--profile FILE]
const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const baseline = option("--baseline-ref");
const profile = option("--profile");
const workload = "scripts/performance/worktree-scale.ts";
const directory = await mkdtemp(join(tmpdir(), "cake-worktree-scale-bundle-"));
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
    // The workload's typed fixture layers must also run against the baseline's services.
    for (const file of [
      workload,
      "tests/helpers/unusedAgentServices.ts",
      "tests/helpers/fakes/applicationState.ts",
      "tests/app/helpers/subagentStorageFixture.ts",
      "tests/app/helpers/coordinationStorageHarness.ts",
      "tests/app/helpers/triggerTestLayer.ts",
    ]) {
      await mkdir(resolve(source, file, ".."), { recursive: true });
      await copyFile(join(root, file), join(source, file));
    }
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
  const result = spawnSync(
    process.execPath,
    [
      ...(profile ? ["--cpu-prof", `--cpu-prof-name=${profile}`, "--cpu-prof-dir=/"] : []),
      bundle,
      option("--samples") ?? "15",
      ...(args.includes("--counts") ? ["--counts"] : []),
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
