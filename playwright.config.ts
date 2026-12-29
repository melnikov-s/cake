import { globSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { defineConfig } from "@playwright/test";
import { queueElectronEntrypoint } from "./scripts/electron-run-queue.mjs";
import { electronSuite } from "./scripts/electron-suite";

const testDir = "tests/electron";
const cli = /[\\/](?:@playwright[\\/]test|playwright)[\\/]cli\.js$/.test(process.argv[1] ?? "");
// Worker processes load this file too and must get the same projects.
const suiteArgs = "CAKE_ELECTRON_SUITE_ARGS";
if (cli) process.env[suiteArgs] = JSON.stringify(process.argv.slice(3));
const suite = electronSuite(
  JSON.parse(process.env[suiteArgs] ?? "[]"),
  globSync(join(import.meta.dirname, testDir, "**/*.spec.ts")),
);

// Config analysis (for example Knip) and `--list` start no Electron, so they must not reserve a run.
// Whole-suite scripts raise the run deadline; targeted reruns keep the 30-minute default.
const deadlineMinutes = Number(process.env.CAKE_ELECTRON_RUN_TIMEOUT_MINUTES);
if (cli && !process.argv.includes("--list"))
  await queueElectronEntrypoint({
    args: [...process.argv.slice(1, 3), ...suite.args],
    workers: suite.workers,
    ...(deadlineMinutes > 0 ? { timeoutMs: Math.round(deadlineMinutes * 60_000) } : {}),
  });

// Projects share no worker. A recording needs that, to tell which spec file uses what.
const projects = process.env.CAKE_USED_CODE_DIRECTORY
  ? suite.projects.flatMap(({ workers, testMatch }) =>
      testMatch.map((file) => ({
        name: basename(file),
        testMatch: [file],
        ...(workers ? { workers } : null),
      })),
    )
  : suite.projects;

export default defineConfig({
  reporter: "line",
  globalSetup: "./scripts/electron-playwright-setup.ts",
  testDir,
  // Native desktop activation requires the separate foreground config, not an inherited env flag.
  grepInvert: /@foreground|@performance/,
  // Tests of one file run in order in one worker, so they can share an application.
  fullyParallel: false,
  // Knip looks for these below testDir, so neither can be absolute.
  projects: projects.map((project) => ({
    ...project,
    testMatch: project.testMatch.map(
      (file) => `**/${relative(join(import.meta.dirname, testDir), file)}`,
    ),
  })),
  // The number of applications this run was admitted with; see scripts/electron-suite.ts.
  workers: Number(process.env.CAKE_ELECTRON_WORKERS || 1),
  // A test takes up to three times as long beside other sessions' work as alone.
  timeout: 60_000,
  use: {
    trace: "retain-on-failure",
  },
});
