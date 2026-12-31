import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, onTestFinished, vi } from "vitest";
import { completeJobs, filesInBranch, retryJobs } from "../../scripts/github-check-plan";

interface FakeJob {
  readonly name: string;
  readonly conclusion: string;
  readonly step?: string;
  readonly log?: string;
}

/** The real script and real Git, with a stand-in for GitHub's API and its command-line program. */
async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cake-github-check-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, "checkout");
  const origin = join(root, "owner/cake.git");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  mkdirSync(checkout);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/gh"), "#!/bin/sh\necho token\n");
  chmodSync(join(root, "bin/gh"), 0o755);
  cpSync(resolve(import.meta.dirname, "../../scripts"), join(checkout, "scripts"), {
    recursive: true,
  });
  mkdirSync(join(checkout, "tests/app"), { recursive: true });
  writeFileSync(join(checkout, "tests/app/a.test.ts"), "");
  git(root, "init", "-q", "--bare", origin);
  git(checkout, "init", "-q");
  git(checkout, "remote", "add", "origin", origin);
  git(checkout, "add", ".");
  git(checkout, "commit", "--no-gpg-sign", "-qm", "Change");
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
  /** As the merge queue starts it: the leader of a process group. */
  const start = (retry = false) => {
    if (!retry) writeFileSync(note, "");
    const child = spawn("node", ["scripts/github-check.ts"], {
      cwd: checkout,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        CAKE_GITHUB_CHECK_POLL_MS: "5",
        CAKE_MERGE_CHECK_FAILURE: note,
        CAKE_MERGE_CHECK_RETRY: retry ? "1" : "",
      },
    });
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
    start,
    check: (retry?: boolean) => start(retry).end(),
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

it("passes when every job passed, and deletes the branch", async () => {
  const { check, commit, branches, lastBranch } = await setup();
  const { code, output } = await check();
  expect(output).toContain(`jobs succeeded for ${commit}`);
  expect(code).toBe(0);
  expect(lastBranch()).toContain("merge-check/");
  expect(branches()).toBe("");
});

it("names a failed test, and runs only its file again", async () => {
  const { github, check, branches, lastBranch, readNote } = await setup();
  const all = github.jobs;
  github.jobs = all.map((job) => (job.name === failedTest.name ? failedTest : job));
  const { code, output } = await check();
  expect(code).toBe(1);
  expect(output).toContain(
    "\nFAIL tests/app/a.test.ts > works\nAssertionError: expected 1 to be 2\n",
  );
  expect(readNote()).toContain("tests/app/a.test.ts");
  expect(branches()).toBe("");

  github.jobs = [{ name: retryJobs.linux, conclusion: "success" }];
  expect(await check(true)).toMatchObject({ code: 0 });
  expect(
    filesInBranch(lastBranch(), "linux", ["tests/app/a.test.ts", "tests/app/b.test.ts"]),
  ).toEqual(["tests/app/a.test.ts"]);
  // The complete check has other jobs, which say nothing about the retry.
  github.jobs = all;
  expect((await check(true)).code).toBe(170);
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
  const { github, check, branches, readNote } = await setup();
  github.jobs = github.jobs.map((job, index) =>
    index === 2 ? { ...job, conclusion: "cancelled" } : job,
  );
  const cancelled = await check();
  expect(cancelled.code).toBe(170);
  expect(cancelled.output).toContain("not the fault of the checked code");
  expect(github.attempt).toBe(3);
  expect(readNote()).toBe("");
  expect(branches()).toBe("");

  github.down = true;
  const down = await check();
  expect(down.code).toBe(170);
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

it("cancels the run and deletes the branch after it was killed", async () => {
  const { github, seen, start, branches } = await setup();
  github.status = "in_progress";
  const { child, end } = start();
  await vi.waitFor(() => expect(seen).toContain("run"), { timeout: 20_000 });
  expect(branches()).not.toBe("");
  process.kill(-child.pid!, "SIGKILL");
  await end();
  await vi.waitFor(() => expect(github.cancelled).toBe(true), { timeout: 20_000 });
  expect(seen).toContain("actions/runs/7/cancel");
  expect(branches()).toBe("");
});
