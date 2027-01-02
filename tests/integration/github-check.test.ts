import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, onTestFinished, vi } from "vitest";
import { completeJobs, filesInBranch, macosJob, retryJob } from "../../scripts/github-check-plan";
import { writeWholeFile } from "../helpers/write-whole-file";

interface FakeJob {
  readonly name: string;
  readonly conclusion: string;
  readonly step?: string;
  readonly log?: string;
}

/** Stands in for `pnpm install` and the download of a browser. */
const fakePnpm = `#!/bin/sh
echo "pnpm $*" >> "$FAKE_MAC/log"
[ "$1" != install ] || { mkdir -p node_modules && touch node_modules/installed; }
[ ! -e "$FAKE_MAC/$1-fails" ] || { cat "$FAKE_MAC/$1-fails"; exit 1; }
`;
/** Stands in for the tests on this Mac, which `scripts/validation-run.mjs` starts. */
const fakeTests = `import { appendFileSync, readFileSync } from "node:fs";
const { FAKE_MAC, CAKE_MERGE_CHECK_FAILURE: note, CAKE_MERGE_CHECK_RETRY: retry } = process.env;
const log = (line) => appendFileSync(FAKE_MAC + "/log", line + "\\n");
log("tests " + process.argv.slice(2).join(" ") + (retry === "1" ? " retry " + readFileSync(note, "utf8").trim() : ""));
const { output, code, waits } = JSON.parse(readFileSync(FAKE_MAC + "/tests", "utf8"));
if (waits) { log("waits " + process.pid); setInterval(() => {}, 1000); }
else { console.log(output); process.exitCode = code; }
`;

/** Stands in for a quick check. It waits for as long as its file says so. */
const fakeQuickCheck = (name: string) => `import { appendFileSync, readFileSync } from "node:fs";
const read = () => JSON.parse(readFileSync(process.env.FAKE_MAC + "/${name}", "utf8"));
appendFileSync(process.env.FAKE_MAC + "/quick-log", "${name} " + (read().waits ? "waits " + process.pid : "ran") + "\\n");
const look = setInterval(() => {
  const { output, code, waits } = read();
  if (waits) return;
  clearInterval(look);
  console.log(output);
  process.exitCode = code;
}, 20);
`;
interface FakeResult {
  readonly output?: string;
  readonly code?: number;
  readonly waits?: boolean;
}

/**
 * The real script, queue and Git, in a worktree whose packages are a link to the main checkout.
 * GitHub's API, its command-line program, pnpm and the tests themselves are stand-ins.
 */
async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cake-github-check-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, "main");
  const checkout = join(root, "checkout");
  const mac = join(root, "mac");
  const origin = join(root, "owner/cake.git");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  mkdirSync(mac);
  mkdirSync(join(root, "bin"));
  for (const [name, program] of [
    ["gh", "#!/bin/sh\necho token\n"],
    ["pnpm", fakePnpm],
  ] as const) {
    writeFileSync(join(root, "bin", name), program);
    chmodSync(join(root, "bin", name), 0o755);
  }
  const setResult = (part: "tests" | "types" | "knip", result: FakeResult) =>
    writeWholeFile(join(mac, part), JSON.stringify({ output: "", code: 0, ...result }));
  const setTests = (tests: FakeResult) => setResult("tests", tests);
  for (const part of ["tests", "types", "knip"] as const) setResult(part, {});
  writeFileSync(join(root, "bin/knip"), `#!/usr/bin/env node\n${fakeQuickCheck("knip")}`);
  chmodSync(join(root, "bin/knip"), 0o755);
  cpSync(resolve(import.meta.dirname, "../../scripts"), join(main, "scripts"), { recursive: true });
  writeFileSync(join(main, "scripts/merge-check.ts"), fakeTests);
  writeFileSync(join(main, "scripts/typecheck.ts"), fakeQuickCheck("types"));
  writeFileSync(join(main, ".gitignore"), "node_modules\n");
  writeFileSync(join(main, "pnpm-lock.yaml"), "packages\n");
  mkdirSync(join(main, "node_modules"));
  mkdirSync(join(main, "tests/app"), { recursive: true });
  writeFileSync(join(main, "tests/app/a.test.ts"), "");
  git(root, "init", "-q", "--bare", origin);
  git(main, "init", "-q");
  git(main, "remote", "add", "origin", origin);
  git(main, "add", ".");
  git(main, "commit", "--no-gpg-sign", "-qm", "Change");
  git(main, "worktree", "add", "-q", "--detach", checkout);
  symlinkSync(join(main, "node_modules"), join(checkout, "node_modules"));
  const commit = git(checkout, "rev-parse", "HEAD");
  const branches = () => git(origin, "for-each-ref", "--format=%(refname:lstrip=2)");

  const seen: string[] = [];
  const github = {
    jobs: completeJobs.map((name): FakeJob => ({ name, conclusion: "success" })),
    status: "completed",
    cancelled: false,
    down: false,
    attempt: 1,
    /** The jobs after they ran again. */
    rerun: undefined as readonly FakeJob[] | undefined,
    /** A branch of another check, whose run goes on. */
    active: "",
  };
  let branch = "";
  const server = createServer((request, response) => {
    const path = request.url!.replace("/repos/owner/cake/", "");
    const answer = (status: number, body: unknown = {}) => {
      response.writeHead(status);
      response.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const status = github.cancelled ? "completed" : github.status;
    const failed = github.jobs.some((job) => job.conclusion !== "success");
    const conclusion = failed ? "failure" : "success";
    const run = {
      id: 7,
      path: ".github/workflows/merge-check.yml",
      head_sha: commit,
      status,
      conclusion: status === "completed" ? conclusion : null,
      html_url: "run",
      run_attempt: github.attempt,
    };
    if (github.down) return answer(503);
    if (request.method === "DELETE") {
      const name = path.replace("git/refs/heads/", "");
      if (!branches().split("\n").includes(name)) return answer(422);
      git(origin, "update-ref", "-d", `refs/heads/${name}`);
      return answer(204);
    }
    if (path === "actions/runs/7/rerun-failed-jobs") {
      github.attempt++;
      github.jobs = [...(github.rerun ?? github.jobs)];
      return answer(201);
    }
    if (request.method === "POST") {
      github.cancelled = true;
      seen.push(path);
      return answer(202);
    }
    if (path === "git/matching-refs/heads/merge-check/")
      return answer(
        200,
        branches()
          .split("\n")
          .filter(Boolean)
          .map((name) => ({ ref: `refs/heads/${name}` })),
      );
    if (path.startsWith("actions/runs?")) {
      branch = new URL(request.url!, "http://github").searchParams.get("branch")!;
      const pushed = branches().split("\n").includes(branch) || seen.includes(branch);
      if (pushed) seen.push(branch);
      const found = branch === github.active ? { ...run, status: "in_progress" } : run;
      return answer(200, { workflow_runs: pushed ? [found] : [] });
    }
    if (path === "actions/runs/7") {
      seen.push("run");
      return answer(200, run);
    }
    if (path.startsWith("actions/runs/7/jobs"))
      return answer(200, {
        jobs: github.jobs.map(({ name, conclusion, step }, id) => ({
          id,
          name,
          head_sha: commit,
          status,
          conclusion: status === "completed" ? conclusion : null,
          created_at: "2026-12-30T16:00:00Z",
          started_at: "2026-12-30T16:00:10Z",
          completed_at: status === "completed" ? "2026-12-30T16:01:10Z" : null,
          steps: step === undefined ? [] : [{ name: step, conclusion: "failure" }],
        })),
      });
    const id = /^actions\/jobs\/(\d+)\/logs$/.exec(path)?.[1];
    return answer(id ? 200 : 404, github.jobs[Number(id)]?.log ?? "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => void server.close());

  const note = join(root, "note");
  const status = join(root, "status");
  /** As the merge queue starts it: the leader of a process group. */
  const start = (retry = false, cwd = checkout) => {
    if (!retry) writeFileSync(note, "");
    const child = spawn("node", ["scripts/github-check.ts"], {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        CAKE_GITHUB_CHECK_POLL_MS: "5",
        FAKE_MAC: mac,
        // This suite can itself be part of a merge check.
        CAKE_MERGE_CHECK: undefined,
        CAKE_MERGE_CHECK_FAILURE: note,
        CAKE_MERGE_CHECK_RETRY: retry ? "1" : "",
        CAKE_MERGE_CHECK_STATUS: status,
      },
    });
    // A failed test must not leave the check behind. This ends both of its parts.
    onTestFinished(() => void child.kill("SIGTERM"));
    const output = Promise.all([text(child.stdout), text(child.stderr)]).then((all) =>
      all.join(""),
    );
    const code = new Promise<number | null>((done) => child.once("exit", done));
    return { child, end: async () => ({ output: await output, code: await code }) };
  };
  return {
    github,
    seen,
    commit,
    branches,
    leave: (name: string) => git(checkout, "push", "-q", "origin", `HEAD:refs/heads/${name}`),
    lastBranch: () => branch,
    readNote: () => readFileSync(note, "utf8"),
    readStatus: () => JSON.parse(readFileSync(status, "utf8")),
    start,
    check: (retry?: boolean, cwd?: string) => start(retry, cwd).end(),
    main,
    checkout,
    setTests,
    setTypes: (types: FakeResult) => setResult("types", types),
    setKnip: (knip: FakeResult) => setResult("knip", knip),
    /** The quick checks that ran on this Mac. */
    quickHere: () => {
      const log = join(mac, "quick-log");
      return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").sort() : [];
    },
    failInstall: (output: string) => writeFileSync(join(mac, "install-fails"), output),
    /** What ran on this Mac since `forget`. */
    ranHere: () => {
      const log = join(mac, "log");
      return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    },
    forget: () => rmSync(join(mac, "log"), { force: true }),
  };
}

const failedTest: FakeJob = {
  name: completeJobs[1]!,
  conclusion: "failure",
  step: "Tests",
  log: [
    "2026-12-30T16:37:01.5Z ##[group]Run pnpm test:merge",
    "2026-12-30T16:37:01.5Z ##[endgroup]",
    "2026-12-30T16:37:01.5Z FAIL tests/app/a.test.ts > works",
    "2026-12-30T16:37:01.5Z AssertionError: expected 1 to be 2",
    "2026-12-30T16:37:01.5Z App tests failed: tests/app/a.test.ts.",
    "2026-12-30T16:37:01.5Z ##[error]Process completed with exit code 1.",
  ].join("\n"),
};

/** What `pnpm test:merge` prints. */
const failedHere = {
  output:
    "FAIL tests/app/a.test.ts > works on macOS\nAssertionError: expected 3 to be 4\nApp tests failed: tests/app/a.test.ts.",
  code: 1,
};
const install = "pnpm install --frozen-lockfile";
const installBrowser = "pnpm exec playwright install chromium";
const macosTests = "tests app integration --all --macos --base HEAD";

it("passes when every job and the tests on this Mac passed, and deletes the branch", async () => {
  const { check, commit, branches, lastBranch, ranHere, main, checkout } = await setup();
  const { code, output } = await check();
  expect(output).toContain(`11 jobs on GitHub and ${macosJob} succeeded for ${commit}`);
  expect(code).toBe(0);
  expect(ranHere()).toEqual([install, installBrowser, macosTests]);
  // Its own packages, instead of the link to those of the main checkout.
  expect(readdirSync(join(main, "node_modules"))).toEqual([]);
  expect(lstatSync(join(checkout, "node_modules")).isDirectory()).toBe(true);
  expect(lastBranch()).toContain("merge-check/");
  expect(branches()).toBe("");
});

it("names a test that failed on GitHub, and runs only its file again there", async () => {
  const { github, check, branches, lastBranch, readNote, readStatus, ranHere, forget } =
    await setup();
  const all = github.jobs;
  github.jobs = all.map((job) => (job.name === failedTest.name ? failedTest : job));
  const { code, output } = await check();
  expect(code).toBe(1);
  expect(output).toContain(
    "\nFAIL tests/app/a.test.ts > works\nAssertionError: expected 1 to be 2\n",
  );
  expect(readNote()).toContain("tests/app/a.test.ts");
  const count = completeJobs.length;
  expect(readStatus()).toEqual({
    status: `GitHub: ${count} of ${count} jobs done, 1 failed · This Mac: passed`,
    name: "View on GitHub",
    url: "run",
  });
  expect(branches()).toBe("");

  forget();
  github.jobs = [{ name: retryJob, conclusion: "success" }];
  expect(await check(true)).toMatchObject({ code: 0 });
  expect(readStatus()).toMatchObject({ status: "GitHub: 1 of 1 jobs done", url: "run" });
  expect(filesInBranch(lastBranch(), ["tests/app/a.test.ts", "tests/app/b.test.ts"])).toEqual([
    "tests/app/a.test.ts",
  ]);
  expect(ranHere()).toEqual([]);
  // The complete check has other jobs, which say nothing about the retry.
  github.jobs = all;
  expect((await check(true)).code).toBe(170);
});

it("names a test that failed on this Mac, and runs only its file again here", async () => {
  const { github, check, lastBranch, readNote, readStatus, setTests, ranHere, forget, seen } =
    await setup();
  setTests(failedHere);
  const { code, output } = await check();
  expect(code).toBe(1);
  expect(output).toContain(
    `\n${macosJob} failed.\nFAIL tests/app/a.test.ts > works on macOS\nAssertionError: expected 3 to be 4\n`,
  );
  // The jobs on GitHub went on to their end.
  expect(output).toContain(`✓ ${completeJobs.at(-1)}`);
  expect(JSON.parse(readNote()).files).toEqual({ linux: [], macos: ["tests/app/a.test.ts"] });

  forget();
  seen.length = 0;
  expect(await check(true)).toMatchObject({ code: 1 });
  // Nothing runs on GitHub, so there is nothing to open.
  expect(readStatus()).toEqual({ status: "This Mac: failed: the macOS tests" });
  setTests({});
  expect(await check(true)).toMatchObject({ code: 0 });
  expect(ranHere().filter((line) => line.startsWith("tests"))).toEqual([
    `${macosTests} retry tests/app/a.test.ts`,
    `${macosTests} retry tests/app/a.test.ts`,
  ]);
  expect(seen).toEqual([]);

  // Each part runs again what failed there.
  setTests(failedHere);
  github.jobs = github.jobs.map((job) => (job.name === failedTest.name ? failedTest : job));
  expect((await check()).code).toBe(1);
  setTests({});
  github.jobs = [{ name: retryJob, conclusion: "success" }];
  forget();
  expect(await check(true)).toMatchObject({ code: 0 });
  expect(filesInBranch(lastBranch(), ["tests/app/a.test.ts"])).toHaveLength(1);
  expect(ranHere()).toContain(`${macosTests} retry tests/app/a.test.ts`);
});

const wrongType = {
  output: "src/a.ts(3,5): error TS2322: Type 'number' is not assignable to type 'string'.",
  code: 2,
};
const unusedExport = { output: "Unused exports (1)\nunused  src/b.ts:1:14", code: 1 };

it("names every error in types and unused code at once, and stops the run on GitHub", async () => {
  const { github, seen, start, branches, readNote, readStatus, setTypes, setKnip, setTests } =
    await setup();
  // It would go on for as long as this test.
  github.status = "in_progress";
  setTypes({ waits: true });
  setKnip(unusedExport);
  setTests(failedHere);
  const { end } = start();
  // The run started before the quick checks ended, and one failure does not end the other check.
  await vi.waitFor(
    () => {
      expect(seen).toContain("run");
      expect(readStatus().status).toMatch(/This Mac: running types; failed: .*unused code/);
    },
    { timeout: 20_000 },
  );
  expect(github.cancelled).toBe(false);
  setTypes(wrongType);
  const { code, output } = await end();
  expect(code).toBe(1);
  expect(output).toContain(`\nTypes on this Mac failed.\n${wrongType.output}\n`);
  expect(output).toContain(`\nUnused code on this Mac failed.\n${unusedExport.output}\n`);
  expect(output).toContain(`\n${macosJob} failed.\nFAIL tests/app/a.test.ts > works on macOS\n`);
  expect(output).toContain("Did not wait for GitHub");
  // Without the tests on GitHub, a retry of the failed ones would prove too little.
  expect(readNote()).toBe("");
  expect(readStatus().status).toMatch(/^GitHub: stopped · This Mac: failed: /);
  await vi.waitFor(() => expect(github.cancelled).toBe(true), { timeout: 20_000 });
  await vi.waitFor(() => expect(branches()).toBe(""), { timeout: 20_000 });
});

it("starts the run on GitHub without waiting for the quick checks, and needs only GitHub to pass", async () => {
  const { github, seen, start, branches, setTypes, setKnip, quickHere, readStatus } = await setup();
  github.status = "in_progress";
  setTypes({ waits: true });
  setKnip({ output: "Error: out of memory", code: 2 });
  const { end } = start();
  await vi.waitFor(() => expect(seen).toContain("run"), { timeout: 20_000 });
  await vi.waitFor(
    () => {
      expect(quickHere()).toEqual(["knip ran", expect.stringMatching(/^types waits \d+$/)]);
      // Only the types: GitHub's success ends what still runs here, before it can report.
      expect(readStatus().status).toMatch(/This Mac: running types$/);
    },
    { timeout: 20_000 },
  );
  github.status = "completed";
  const { code, output } = await end();
  expect(output).toContain("Unused code on this Mac ended with exit code 2, not with a result.");
  expect(code).toBe(0);
  expect(github.cancelled).toBe(false);
  expect(branches()).toBe("");
  expect(readStatus().status).toMatch(/ · This Mac: passed$/);
  const pid = Number(/\d+$/.exec(quickHere().at(-1)!)![0]);
  expect(() => process.kill(pid, 0)).toThrow("ESRCH");
});

it("blames the code for a type error if GitHub gives no result", async () => {
  const { github, start, setTypes, readStatus } = await setup();
  github.down = true;
  setTypes({ waits: true });
  const { end } = start();
  await vi.waitFor(
    () => expect(readStatus().status).toBe("GitHub: no result · This Mac: running types"),
    { timeout: 20_000 },
  );
  setTypes(wrongType);
  const { code, output } = await end();
  expect(code).toBe(1);
  expect(output).toContain(`\nTypes on this Mac failed.\n${wrongType.output}\n`);
  expect(output).toContain("\nGitHub gave no result: GitHub does not answer: HTTP 503.");
});

it("does not blame the code if this Mac cannot run the tests", async () => {
  const { check, setTests, failInstall, readNote } = await setup();
  setTests({ output: "No code-server", code: 170 });
  const { code, output } = await check();
  expect(code).toBe(170);
  expect(output).toContain(
    `${macosJob} ended with exit code 170, not with a result.\nNo code-server`,
  );
  failInstall("ERR_PNPM_META_FETCH_FAIL  ENOTFOUND");
  expect((await check()).code).toBe(170);
  failInstall("ERR_PNPM_OUTDATED_LOCKFILE  Cannot install");
  expect((await check()).code).toBe(1);
  expect(readNote()).toBe("");
});

it("never installs packages into the main checkout", async () => {
  const { check, main, ranHere } = await setup();
  const refused = await check(false, main);
  expect(refused.code).toBe(1);
  expect(refused.output).toContain("Run pnpm install first");
  expect(ranHere()).toEqual([]);

  mkdirSync(join(main, "node_modules/.pnpm"));
  cpSync(join(main, "pnpm-lock.yaml"), join(main, "node_modules/.pnpm/lock.yaml"));
  expect(await check(false, main)).toMatchObject({ code: 0 });
  expect(ranHere()).toEqual([installBrowser, macosTests]);
});

it("runs jobs again that got no machine", async () => {
  const { github, check } = await setup();
  github.rerun = github.jobs;
  github.jobs = github.jobs.map((job, index) =>
    index === 2 ? { ...job, conclusion: "cancelled" } : job,
  );
  const { code, output } = await check();
  expect(output).toContain(
    `${completeJobs[2]} was cancelled before it got a machine. It runs again.`,
  );
  expect(code).toBe(0);
  expect(github.attempt).toBe(2);
});

it("never passes without a result, and does not blame the code", async () => {
  const { github, check, branches, readNote, readStatus } = await setup();
  github.jobs = github.jobs.map((job, index) =>
    index === 2 ? { ...job, conclusion: "cancelled" } : job,
  );
  const cancelled = await check();
  expect(cancelled.code).toBe(170);
  expect(cancelled.output).toContain("not the fault of the checked code");
  expect(github.attempt).toBe(3);
  expect(readStatus().status).toContain("jobs done, 1 without a result · ");
  expect(readNote()).toBe("");
  expect(branches()).toBe("");

  github.down = true;
  const down = await check();
  expect(down.code).toBe(170);
  expect(readStatus()).toEqual({ status: "GitHub: no result · This Mac: passed" });
  expect(down.output).toContain("GitHub does not answer: HTTP 503");
});

it("deletes the branch of an earlier check that could not clean up", async () => {
  const { github, check, leave, branches } = await setup();
  leave("merge-check/left");
  expect((await check()).code).toBe(0);
  expect(branches()).toBe("");

  // Another check can still wait for this one.
  github.active = "merge-check/active";
  leave(github.active);
  expect((await check()).code).toBe(0);
  expect(branches()).toBe("merge-check/active");
});

it.each(["SIGTERM", "SIGKILL"] as const)("stops every part after %s", async (signal) => {
  const {
    github,
    seen,
    start,
    branches,
    setTests,
    setTypes,
    setKnip,
    ranHere,
    quickHere,
    readStatus,
  } = await setup();
  github.status = "in_progress";
  for (const wait of [setTests, setTypes, setKnip]) wait({ waits: true });
  const { child, end } = start();
  const pids = await vi.waitFor(
    () => {
      const lines = [...ranHere(), ...quickHere()].join("\n");
      const found = [...lines.matchAll(/waits (\d+)/g)].map((match) => Number(match[1]));
      expect(found).toHaveLength(3);
      return found;
    },
    { timeout: 20_000 },
  );
  await vi.waitFor(() => expect(seen).toContain("run"), { timeout: 20_000 });
  expect(branches()).not.toBe("");
  await vi.waitFor(() =>
    expect(readStatus()).toMatchObject({
      status: expect.stringMatching(
        `^GitHub: 0 of ${completeJobs.length} jobs done · This Mac: running the macOS tests, `,
      ),
      url: "run",
    }),
  );
  // The merge queue asks the whole group to stop, somebody else perhaps only this process.
  process.kill(signal === "SIGTERM" ? child.pid! : -child.pid!, signal);
  await end();
  for (const pid of pids)
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow("ESRCH"), {
      timeout: 20_000,
    });
  await vi.waitFor(() => expect(github.cancelled).toBe(true), { timeout: 20_000 });
  expect(seen).toContain("actions/runs/7/cancel");
  await vi.waitFor(() => expect(branches()).toBe(""), { timeout: 20_000 });
});
