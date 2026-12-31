import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  branchName,
  canRetry,
  completeJobs,
  failedOutput,
  filesInBranch,
  filesToRetry,
  judge,
  requiredJobs,
  retryJobs,
  timesIn,
  type WorkflowJob,
  type WorkflowRun,
} from "../../scripts/github-check-plan";
import { divide, macosTests } from "../../scripts/test-shards";

const root = resolve(import.meta.dirname, "../..");
const commit = "a".repeat(40);

const run = (changes: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: 1,
  path: ".github/workflows/merge-check.yml",
  head_sha: commit,
  status: "completed",
  conclusion: "success",
  html_url: "",
  run_attempt: 1,
  ...changes,
});
const job = (id: number, name: string, changes: Partial<WorkflowJob> = {}): WorkflowJob => ({
  id,
  name,
  head_sha: commit,
  status: "completed",
  conclusion: "success",
  created_at: "",
  started_at: "",
  completed_at: "",
  html_url: "",
  ...changes,
});
const failedIn = (...steps: string[]) => ({
  conclusion: "failure",
  steps: steps.map((name) => ({ name, conclusion: "failure" })),
});
const log = (...lines: string[]) =>
  [
    "##[group]Run pnpm test",
    "env:",
    "##[endgroup]",
    ...lines,
    "##[error]Process completed with exit code 1.",
  ]
    .map((line) => `2026-12-30T16:37:01.5015902Z ${line}\r\n`)
    .join("");

function verdict(
  jobs: readonly WorkflowJob[],
  { logs = {}, ...rest }: { logs?: Record<number, string>; run?: WorkflowRun } = {},
) {
  const required = ["Types", "App tests 1/1", "macOS tests"];
  return judge({
    commit,
    run: rest.run ?? run(),
    jobs,
    required,
    logs: new Map(Object.entries(logs).map(([id, text]) => [Number(id), text])),
  });
}
const types = job(1, "Types");
const app = job(2, "App tests 1/1");
const macos = job(3, "macOS tests");

describe("the result of a run on GitHub", () => {
  it("passes only if every required job of the commit succeeded", () => {
    expect(verdict([types, app, macos])).toEqual([]);
    const blames = (...args: Parameters<typeof verdict>) =>
      verdict(...args).map(({ job, blame }) => `${job}: ${blame}`);
    expect(blames([types, app])).toEqual(["macOS tests: github"]);
    for (const conclusion of ["cancelled", "skipped", "timed_out", "neutral", null])
      expect(blames([types, job(2, app.name, { conclusion }), macos])).toEqual([
        "App tests 1/1: github",
      ]);
    expect(blames([types, job(2, app.name, { status: "in_progress" }), macos])).toHaveLength(1);
    expect(blames([types, job(2, app.name, { head_sha: "b" }), macos])).toHaveLength(1);
    expect(blames([types, app, macos], { run: run({ head_sha: "b" }) })).toEqual([
      "The run: github",
    ]);
    expect(blames([types, app, macos], { run: run({ status: "queued" }) })).toHaveLength(1);
    expect(blames([types, app, macos], { run: run({ conclusion: "failure" }) })).toHaveLength(1);
  });

  it("tells a failed check from trouble on GitHub", () => {
    const blame = (steps: string[], text?: string) =>
      verdict([job(1, "Types", failedIn(...steps)), app, macos], {
        logs: text === undefined ? {} : { 1: log(text) },
      })[0]?.blame;
    expect(blame(["Types"], "src/a.ts(1,1): error TS2322: no")).toBe("code");
    expect(blame(["Types"])).toBe("code");
    expect(blame(["Check out"], "fatal: unable to access")).toBe("github");
    expect(blame(["Install browsers"], "Error: Download failed")).toBe("github");
    expect(blame(["Set up"], "ERR_PNPM_OUTDATED_LOCKFILE Cannot install")).toBe("code");
    expect(blame(["Set up"], "ERR_PNPM_META_FETCH_FAIL ETIMEDOUT")).toBe("github");
    // The machine was lost.
    expect(blame([])).toBe("github");
  });

  it("retries the failed files, unless something else is wrong too", () => {
    const failedTests = {
      2: log(
        "✗ Test run failed in 3s",
        "App tests failed: tests/app/a.test.ts, tests/app/b.test.ts.",
      ),
      3: log("App tests failed: tests/app/a.test.ts."),
    };
    const failedApp = job(2, app.name, failedIn("Tests"));
    const files = (...args: Parameters<typeof verdict>) => filesToRetry(verdict(...args));
    expect(
      files([types, failedApp, job(3, macos.name, failedIn("Tests"))], { logs: failedTests }),
    ).toEqual({
      linux: ["tests/app/a.test.ts", "tests/app/b.test.ts"],
      macos: ["tests/app/a.test.ts"],
    });
    expect(files([types, failedApp], { logs: failedTests })).toBeUndefined();
    expect(
      files([job(1, "Types", failedIn("Types")), failedApp, macos], { logs: failedTests }),
    ).toBeUndefined();
    expect(
      files([types, failedApp, macos], { logs: { 2: log("App tests failed: see above.") } }),
    ).toBeUndefined();
    expect(files([types, failedApp, macos])).toBeUndefined();
  });

  it("prints what failed without the additions of GitHub", () => {
    expect(
      failedOutput(
        log(
          "(node:12) ExperimentalWarning: SQLite",
          "FAIL tests/app/a.test.ts > works",
          "\u001B[31mno\u001B[0m",
        ) +
          "2026-12-30T16:37:02.0000000Z ##[group]Run echo fine\n2026-12-30T16:37:02.0000000Z ##[endgroup]\nfine\n",
      ),
    ).toBe("FAIL tests/app/a.test.ts > works\nno");
    expect(timesIn(log('Test times: {"tests/app/a.test.ts":1.5}'))).toEqual({
      "tests/app/a.test.ts": 1.5,
    });
  });
});

it("names the files of a retry in the branch", () => {
  const testFiles = Array.from({ length: 1200 }, (_, index) => `tests/app/${index}.test.ts`);
  const retry = { linux: testFiles.slice(0, 24), macos: testFiles.slice(-1) };
  const branch = branchName(commit, "abc123", retry);
  expect(branch.length).toBeLessThan(250);
  expect(filesInBranch(branch, "linux", testFiles)).toEqual(expect.arrayContaining(retry.linux));
  expect(filesInBranch(branch, "macos", testFiles)).toEqual(expect.arrayContaining(retry.macos));
  expect(() => filesInBranch(branch, "macos", [])).toThrow("No test file");
  expect(() =>
    filesInBranch(branchName(commit, "abc123", undefined), "linux", testFiles),
  ).toThrow();
  expect(canRetry({ linux: testFiles.slice(0, 26), macos: [] })).toBe(false);
  expect(requiredJobs({ linux: [], macos: ["a"] })).toEqual([retryJobs.macos]);
});

it("divides the tests by their time, each into one group", () => {
  const files = ["a", "b", "c", "d", "e", "f"];
  const groups = divide(files, { a: 10, b: 6, c: 5 }, 2);
  expect(groups.flat().sort()).toEqual(files);
  expect(groups).toEqual([
    ["a", "d", "e"],
    ["b", "c", "f"],
  ]);
});

it("requires exactly the jobs of the workflow", () => {
  const workflow = readFileSync(resolve(root, ".github/workflows/merge-check.yml"), "utf8");
  const names = workflow
    .split(/^  (?=[\w-]+:$)/m)
    .slice(1)
    .flatMap((text) => {
      const name = /^    name: (.+)$/m.exec(text)?.[1];
      if (name === undefined) return [];
      const shards = /shard: \[(.+)\]/.exec(text)?.[1]?.split(", ") ?? [""];
      return shards.map((shard) => name.replace("${{ matrix.shard }}", shard));
    });
  expect(names).toEqual([...completeJobs, ...Object.values(retryJobs)]);
});

it("runs every test for macOS on macOS", () => {
  // They need a speech model that neither this Mac nor GitHub sets up, so no check runs them.
  const withModel = [
    "tests/integration/dictation-native.test.ts",
    "tests/integration/local-speech-native.test.ts",
  ];
  const onlyThere = /\b(skipIf|runIf)\(.*(darwin|"\/(usr|opt)\/)|process\.platform === "darwin"/;
  const files = globSync("tests/{app,full-app,integration}/**/*.test.{ts,tsx}", { cwd: root });
  const found = files.filter((file) => onlyThere.test(readFileSync(resolve(root, file), "utf8")));
  expect(found.sort()).toEqual([...macosTests, ...withModel].sort());
});
