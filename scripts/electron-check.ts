import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { serialSpecs } from "./electron-suite.ts";
import { combineRecording, saveRecording } from "./used-code/recording.ts";

export interface SuiteResult {
  readonly passed: boolean;
  /** The failed test files. Empty after a failure that belongs to none, also beside others. */
  readonly failed: readonly string[];
}

interface PlaywrightSuite {
  readonly title: string;
  readonly suites?: readonly PlaywrightSuite[];
  readonly specs?: readonly {
    readonly title: string;
    readonly file: string;
    readonly ok: boolean;
    readonly tests: readonly { readonly results: readonly { readonly duration: number }[] }[];
  }[];
}
interface PlaywrightReport {
  readonly config: { readonly rootDir: string };
  readonly suites: readonly PlaywrightSuite[];
  readonly errors: readonly unknown[];
}

/** Which spec files passed and which tests failed, from the report of Playwright's JSON reporter. */
export function readReport(root: string, report: PlaywrightReport) {
  const failedTests: { file: string; name: string }[] = [];
  const files = new Set<string>();
  const milliseconds: Record<string, number> = {};
  const visit = ({ suites = [], specs = [] }: PlaywrightSuite, parents: string[]) => {
    for (const spec of specs) {
      const file = relative(root, resolve(report.config.rootDir, spec.file));
      files.add(file);
      for (const test of spec.tests)
        for (const result of test.results)
          milliseconds[file] = (milliseconds[file] ?? 0) + result.duration;
      if (!spec.ok) failedTests.push({ file, name: [...parents, spec.title].join(" > ") });
    }
    for (const suite of suites) visit(suite, [...parents, suite.title]);
  };
  // The outermost suites are the files themselves.
  for (const suite of report.suites) visit(suite, []);
  const failed = new Set(failedTests.map(({ file }) => file));
  return {
    times: Object.fromEntries(
      Object.entries(milliseconds).map(([file, ms]) => [file, Math.round(ms / 100) / 10]),
    ),
    failedTests,
    failed: report.errors.length > 0 ? [] : [...failed].sort(),
    passed: report.errors.length > 0 ? [] : [...files].filter((file) => !failed.has(file)).sort(),
  };
}

type Environment = Readonly<Record<string, string | undefined>>;

const run = (root: string, command: string, args: readonly string[], env: Environment) =>
  new Promise<number>((done, fail) => {
    const child = spawn(command, args, { cwd: root, env, stdio: "inherit" });
    child.once("error", fail);
    child.once("close", (code) => done(code ?? 1));
  });

async function build(root: string, env: Environment) {
  if ((await run(root, "pnpm", ["build:slim"], env)) !== 0) throw new Error("The build failed.");
  if ((await run(root, process.execPath, ["scripts/build-server.mjs"], env)) !== 0)
    throw new Error("The server build failed.");
}

async function playwright(root: string, specs: readonly string[], env: Environment) {
  const directory = mkdtempSync(join(tmpdir(), "cake-e2e-report-"));
  const path = join(directory, "report.json");
  try {
    const code = await run(
      root,
      "pnpm",
      ["exec", "playwright", "test", ...specs, "--reporter=line,json"],
      {
        ...env,
        PLAYWRIGHT_JSON_OUTPUT_FILE: path,
        // With one worker the whole suite outlasts the default 30-minute deadline.
        CAKE_ELECTRON_RUN_TIMEOUT_MINUTES: "180",
      },
    );
    if (!existsSync(path)) return { ok: false, passed: [], failed: [], failedTests: [] };
    const report = readReport(root, JSON.parse(readFileSync(path, "utf8")));
    if (env.GITHUB_ACTIONS) console.log(`Test times: ${JSON.stringify(report.times)}`);
    return { ok: code === 0, ...report };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Builds Cake and runs these end-to-end specs. */
export async function runSpecs(
  root: string,
  specs: readonly string[],
  env: Environment,
): Promise<SuiteResult> {
  await build(root, env);
  const { ok, failed, failedTests } = await playwright(root, specs, env);
  // The form in which Cake finds failed tests in the output of a check.
  for (const { file, name } of failedTests) console.log(`FAIL ${file} > ${name}`);
  return { passed: ok, failed };
}

/**
 * Runs these specs with a build that records which source functions each of them calls, and saves
 * that for the checks that choose specs. A spec that fails here runs again with the normal build,
 * which decides whether it passes. It stays without a recording, so every check runs it.
 */
export async function recordSpecs(
  root: string,
  commit: string,
  specs: readonly string[],
  env: Environment,
): Promise<SuiteResult> {
  const directory = mkdtempSync(join(tmpdir(), "cake-e2e-recording-"));
  const passed: string[] = [];
  try {
    await build(root, { ...env, CAKE_RECORD_USED_CODE: "1" });
    const isSerial = (spec: string) => serialSpecs.has(basename(spec));
    // Two runs, because a recording gives every spec a project of its own, which loses the order.
    for (const group of [specs.filter((spec) => !isSerial(spec)), specs.filter(isSerial)])
      if (group.length > 0)
        passed.push(
          ...(await playwright(root, group, { ...env, CAKE_USED_CODE_DIRECTORY: directory }))
            .passed,
        );
    const recording = combineRecording(directory, { commit, passed });
    if (recording.specs.length > 0)
      console.log(
        `Recorded what ${recording.specs.length} of ${specs.length} specs use, in ${saveRecording(root, recording)}.`,
      );
    else console.log("No spec was recorded, so an earlier recording stays.");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const again = specs.filter((spec) => !passed.includes(spec));
  if (again.length > 0) return runSpecs(root, again, env);
  // Nothing may start the recording build later.
  await build(root, env);
  return { passed: true, failed: [] };
}
