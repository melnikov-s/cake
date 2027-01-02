import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  branchName,
  canRetry,
  completeJobs,
  failedOutput,
  failedFilesIn,
  filesInBranch,
  filesToRetry,
  judge,
  macosJob,
  quickChecks,
  quickFinding,
  retryJob,
  timesIn,
  type WorkflowJob,
  type WorkflowRun,
} from "../../scripts/github-check-plan";
import { divide, macOnlySpecs, macosTests } from "../../scripts/test-shards";
import { electronSpecs } from "../../scripts/used-code/choose-specs";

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
  const required = ["Types", "App tests 1/1", "Integration tests 1/1"];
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
const integration = job(3, "Integration tests 1/1");

describe("the result of a run on GitHub", () => {
  it("passes only if every required job of the commit succeeded", () => {
    expect(verdict([types, app, integration])).toEqual([]);
    const blames = (...args: Parameters<typeof verdict>) =>
      verdict(...args).map(({ job, blame }) => `${job}: ${blame}`);
    expect(blames([types, app])).toEqual(["Integration tests 1/1: none"]);
    for (const conclusion of ["cancelled", "skipped", "timed_out", "neutral", null])
      expect(blames([types, job(2, app.name, { conclusion }), integration])).toEqual([
        "App tests 1/1: none",
      ]);
    expect(blames([types, job(2, app.name, { status: "in_progress" }), integration])).toHaveLength(
      1,
    );
    expect(blames([types, job(2, app.name, { head_sha: "b" }), integration])).toHaveLength(1);
    expect(blames([types, app, integration], { run: run({ head_sha: "b" }) })).toEqual([
      "The run: none",
    ]);
    expect(blames([types, app, integration], { run: run({ status: "queued" }) })).toHaveLength(1);
    expect(blames([types, app, integration], { run: run({ conclusion: "failure" }) })).toHaveLength(
      1,
    );
  });

  it("tells a failed check from trouble on GitHub", () => {
    const blame = (steps: string[], text?: string) =>
      verdict([job(1, "Types", failedIn(...steps)), app, integration], {
        logs: text === undefined ? {} : { 1: log(text) },
      })[0]?.blame;
    expect(blame(["Types"], "src/a.ts(1,1): error TS2322: no")).toBe("code");
    expect(blame(["Types"])).toBe("code");
    expect(blame(["Check out"], "fatal: unable to access")).toBe("none");
    expect(blame(["Install browsers"], "Error: Download failed")).toBe("none");
    expect(blame(["Set up"], "ERR_PNPM_OUTDATED_LOCKFILE Cannot install")).toBe("code");
    expect(blame(["Set up"], "ERR_PNPM_META_FETCH_FAIL ETIMEDOUT")).toBe("none");
    // The machine was lost.
    expect(blame([])).toBe("none");
  });

  it("retries the failed files, unless something else is wrong too", () => {
    const failedTests = {
      2: log(
        "✗ Test run failed in 3s",
        "App tests failed: tests/app/a.test.ts, tests/app/b.test.ts.",
      ),
      3: log("Integration tests failed: tests/integration/a.test.ts."),
    };
    const failedApp = job(2, app.name, failedIn("Tests"));
    const files = (...args: Parameters<typeof verdict>) => filesToRetry(verdict(...args));
    const failedOnGitHub = verdict(
      [types, failedApp, job(3, integration.name, failedIn("Tests"))],
      {
        logs: failedTests,
      },
    );
    const linux = ["tests/app/a.test.ts", "tests/app/b.test.ts", "tests/integration/a.test.ts"];
    expect(filesToRetry(failedOnGitHub)).toEqual({ linux, macos: [] });
    const onThisMac = { job: macosJob, blame: "code", reason: "failed" } as const;
    expect(
      filesToRetry([...failedOnGitHub, { ...onThisMac, failedFiles: ["tests/app/a.test.ts"] }]),
    ).toEqual({ linux, macos: ["tests/app/a.test.ts"] });
    expect(filesToRetry([...failedOnGitHub, { ...onThisMac, failedFiles: [] }])).toBeUndefined();
    expect(files([types, failedApp], { logs: failedTests })).toBeUndefined();
    expect(
      files([job(1, "Types", failedIn("Types")), failedApp, integration], { logs: failedTests }),
    ).toBeUndefined();
    expect(
      files([types, failedApp, integration], { logs: { 2: log("App tests failed: see above.") } }),
    ).toBeUndefined();
    expect(files([types, failedApp, integration])).toBeUndefined();
  });

  it("keeps Electron failures on the machine where they occurred and never retries a partial list", () => {
    const file = "tests/electron/a.smoke.spec.ts";
    const message = `End-to-end tests failed: ${file}.`;
    const failedFiles = failedFilesIn(log(message));
    const failure = { failedFiles, blame: "code", reason: "failed" } as const;
    expect(
      filesToRetry([
        { ...failure, job: "Electron tests 1/8" },
        { ...failure, job: macosJob },
      ]),
    ).toEqual({ linux: [file], macos: [file] });
    expect(
      failedFilesIn(
        log("App tests failed: tests/app/a.test.ts.", "End-to-end tests failed: see above."),
      ),
    ).toBeUndefined();
    expect(
      failedFilesIn(log("Integration tests failed: tests/integration/a.test.ts.", message)),
    ).toEqual(["tests/integration/a.test.ts", file]);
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

it("blames the code only for an error that a quick check names", () => {
  const [types, knip] = quickChecks;
  const typeError = "src/a.ts(1,1): error TS2322: no";
  expect(quickFinding(types, 0, [])).toBeUndefined();
  expect(
    quickFinding(types, 2, [
      "[cake:typecheck] full check",
      typeError,
      "[cake:validation] released",
    ]),
  ).toMatchObject({ blame: "code", output: typeError });
  expect(quickFinding(knip, 1, ["Unused devDependencies (1)", "a  package.json"])?.blame).toBe(
    "code",
  );
  // The queue could not start it, it crashed, or something ended it.
  expect(quickFinding(types, 1, ["[cake:validation] database is locked"])?.blame).toBe("none");
  expect(quickFinding(knip, 2, ["Error: ENOSPC"])?.blame).toBe("none");
  expect(quickFinding(types, 137, [typeError])?.blame).toBe("none");
});

it("names the files of a retry in the branch", () => {
  const testFiles = Array.from({ length: 1200 }, (_, index) => `tests/app/${index}.test.ts`);
  const retry = testFiles.slice(0, 25);
  const branch = branchName(commit, "abc123", retry);
  expect(branch.length).toBeLessThan(250);
  expect(filesInBranch(branch, testFiles)).toEqual(expect.arrayContaining(retry));
  expect(() => filesInBranch(branch, [])).toThrow("No test file");
  expect(() => filesInBranch(branchName(commit, "abc123"), testFiles)).toThrow("names no test");
  expect(canRetry({ linux: testFiles.slice(0, 26), macos: [] })).toBe(false);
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
  expect(names).toEqual([...completeJobs, retryJob]);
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
  expect(found.sort()).toEqual(
    [...macosTests.filter((file) => !file.startsWith("tests/electron/")), ...withModel].sort(),
  );
});

it("keeps Mac-only Electron assertions, including those in otherwise portable specs", () => {
  const regular = electronSpecs(root);
  const onMac = macosTests.filter((file) => file.startsWith("tests/electron/"));
  expect(onMac).toEqual(expect.arrayContaining(macOnlySpecs));
  expect(regular).toEqual(expect.arrayContaining(onMac));
  // Keyboard equivalents such as Meta vs Control are not Mac-only assertions.
  const mac =
    /\/opt\/homebrew\/bin\/code-server|process\.platform !== "darwin"|if \(process\.platform === "darwin"|dictationEnabled:|dictationStore: store|seedCaptureDictation/;
  const needsMac = regular.filter((file) => mac.test(readFileSync(resolve(root, file), "utf8")));
  // Opt-in: needs a native helper, Parakeet model and recorded audio fixtures.
  expect(needsMac.filter((file) => !onMac.includes(file))).toEqual([
    "tests/electron/dictation-recorded.smoke.spec.ts",
  ]);
});
