import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  branchName,
  filesInBranch,
  filesToRetry,
  judge,
  requiredJobs,
  timesIn,
  workflowPath,
  type FailedFiles,
  type Machine,
  type WorkflowJob,
  type WorkflowRun,
} from "./github-check-plan.ts";
import { leastSavedSeconds } from "./test-shards.ts";

const usage = `pnpm check:github
Checks the current commit on GitHub: format, lint, types and every app and integration test. It
pushes the commit to a temporary branch, which makes it public, and deletes the branch afterwards.
Cake's merge queue can use it as its check command.
  --save-times RUN    Save how long the tests took in this finished run, to divide them evenly.
On GitHub:
  --failed-files linux|macos   Print the test files that the name of the branch asks for.`;

/**
 * GitHub gave no result, which says nothing about the commit. Cake's merge queue takes exit codes
 * from 129 to 192 as a crash: it stops, and blames no session.
 */
const noResultCode = 170;
class NoResult extends Error {}
/** The check failed because of the commit. */
class Failed extends Error {}

const root = resolve(import.meta.dirname, "..");
const pollMs = Number(process.env.CAKE_GITHUB_CHECK_POLL_MS ?? 10_000);
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1024 ** 3 }).trim();

interface Connection {
  readonly api: string;
  readonly repository: string;
  readonly token: string;
}

function connect(): Connection {
  const origin = git("remote", "get-url", "origin");
  const repository = /([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(origin)?.[1];
  if (!repository) throw new Error(`${origin} is no repository on GitHub.`);
  const { status, stdout, stderr, error } = spawnSync("gh", ["auth", "token"], {
    encoding: "utf8",
  });
  if (status !== 0)
    throw new NoResult(`The GitHub CLI gives no access: ${(error?.message ?? stderr).trim()}`);
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  return { api, repository, token: stdout.trim() };
}

/** Asks GitHub, and keeps asking for about ten minutes while it does not answer. */
async function request({ api, repository, token }: Connection, path: string, method = "GET") {
  let problem = "";
  for (let attempt = 0; attempt < 40; attempt++) {
    if (attempt === 1) console.log(`GitHub does not answer (${problem}). Trying again.`);
    if (attempt > 0) await sleep(Math.min(pollMs * attempt, 15_000));
    try {
      const response = await fetch(`${api}/repos/${repository}/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(60_000),
      });
      const body = await response.text();
      const limited =
        response.status === 429 || (response.status === 403 && /rate limit/i.test(body));
      if (response.status < 500 && !limited) return { status: response.status, body };
      problem = `HTTP ${response.status}`;
    } catch (error) {
      problem = error instanceof Error ? String(error.cause ?? error.message) : String(error);
    }
  }
  throw new NoResult(`GitHub does not answer: ${problem}`);
}

async function get<Result>(connection: Connection, path: string): Promise<Result> {
  const { status, body } = await request(connection, path);
  if (status !== 200) throw new NoResult(`GitHub answered HTTP ${status} to ${path}: ${body}`);
  return JSON.parse(body);
}

async function runsOf(connection: Connection, branch: string) {
  const { workflow_runs: runs } = await get<{ workflow_runs: WorkflowRun[] }>(
    connection,
    `actions/runs?branch=${encodeURIComponent(branch)}&event=push&per_page=20`,
  );
  return runs.filter((run) => run.path === workflowPath);
}

/** Without skipped jobs, so a required one among them counts as missing. */
async function jobsOf(connection: Connection, id: number | string) {
  const { jobs } = await get<{ jobs: WorkflowJob[] }>(
    connection,
    `actions/runs/${id}/jobs?per_page=100`,
  );
  return jobs.filter(({ conclusion }) => conclusion !== "skipped");
}

async function logOf(connection: Connection, job: WorkflowJob) {
  const { status, body } = await request(connection, `actions/jobs/${job.id}/logs`);
  return status === 200 ? body : undefined;
}

/**
 * Deletes the branch, and cancels its run if that has not ended. A stopped check has three seconds
 * until it is killed, which a slow connection can exceed. So this is a process of its own that
 * outlives the check: it starts when the check closes the pipe between them, or is gone.
 */
async function cleanUp() {
  const [first = "", ...rest] = (await text(process.stdin)).split("\n");
  const { branch, ...connection }: Connection & { branch: string } = JSON.parse(first);
  const ended = rest.includes("ended");
  // GitHub can take a moment to start the run of a branch that was just pushed.
  for (let look = 0; look < (ended ? 1 : 12); look++) {
    if (look > 0) await sleep(5_000);
    const { status, body } = await request(connection, `git/refs/heads/${branch}`, "DELETE");
    if (status !== 204 && status !== 404 && status !== 422)
      throw new Error(`HTTP ${status}: ${body}`);
    if (ended) return;
    const runs = await runsOf(connection, branch);
    const active = runs.filter((run) => run.status !== "completed");
    for (const run of active) await request(connection, `actions/runs/${run.id}/cancel`, "POST");
    if (runs.length > 0 && active.length === 0) return;
  }
}

/**
 * Deletes branches of checks that could not clean up, for example because the computer restarted.
 * A branch whose run still goes on can belong to a check that waits for it.
 */
async function deleteLeftBranches(connection: Connection) {
  const refs = await get<{ ref: string }[]>(connection, "git/matching-refs/heads/merge-check/");
  for (const { ref } of refs) {
    const runs = await runsOf(connection, ref.replace("refs/heads/", ""));
    if (runs.length > 0 && runs.every((run) => run.status === "completed"))
      await request(connection, `git/${ref}`, "DELETE");
  }
}

function prepareCleanUp(connection: Connection, branch: string) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--clean-up"], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const exit = new Promise<number | null>((done) => {
    child.once("exit", done);
    child.once("error", () => done(1));
  });
  child.stdin.write(`${JSON.stringify({ ...connection, branch })}\n`);
  return async (runEnded: boolean) => {
    child.stdin.end(runEnded ? "ended\n" : "");
    const waiting = new AbortController();
    const code = await Promise.race([
      exit,
      sleep(90_000, undefined, { signal: waiting.signal }).catch(() => undefined),
    ]);
    waiting.abort();
    child.unref();
    if (code !== 0)
      console.log(`Could not delete the branch ${branch} on GitHub yet. Look whether it is gone.`);
  };
}

async function push(commit: string, branch: string) {
  let output = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(pollMs * attempt);
    const { status, stderr, error } = spawnSync(
      "git",
      [
        // The access of the GitHub CLI, whatever else is set up on this computer.
        ...["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"],
        ...["push", "--quiet", "origin", `${commit}:refs/heads/${branch}`],
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 5 * 60_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    if (status === 0) return;
    output = (error?.message ?? stderr).trim();
    // GitHub refuses commits that contain a secret, or a file that is too large.
    if (/GH\d{3}|declined/.test(output))
      throw new Failed(`GitHub refused the commits of this check:\n${output}`);
  }
  throw new NoResult(`Could not push the commit: ${output}`);
}

async function findRun(connection: Connection, commit: string, branch: string) {
  // Also GitHub takes minutes to start a run on a bad day.
  for (let attempt = 0; attempt < 90; attempt++) {
    const run = (await runsOf(connection, branch)).find(({ head_sha: sha }) => sha === commit);
    if (run) return run;
    await sleep(pollMs);
  }
  throw new NoResult("GitHub started no run for the pushed branch.");
}

const minutes = (from: string, to: string) => {
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

async function waitForEnd(connection: Connection, { id }: WorkflowRun, attempt: number) {
  let shown = "";
  for (;;) {
    const run = await get<WorkflowRun>(connection, `actions/runs/${id}`);
    const jobs = await jobsOf(connection, id);
    const count = (status: string) => jobs.filter((job) => job.status === status).length;
    const done = count("completed");
    const running = count("in_progress");
    const line = `Jobs: ${done} done, ${running} running, ${jobs.length - done - running} waiting for a machine.`;
    if (line !== shown) console.log((shown = line));
    // Right after a rerun was asked for, GitHub can still show the attempt before it.
    if (run.status === "completed" && run.run_attempt >= attempt) return { run, jobs };
    await sleep(pollMs);
  }
}

/** Also counts the first one. GitHub gives up on a job after 15 minutes without a free machine. */
const maxAttempts = 3;

/** Waits for the run. Jobs without a result run again, unless another one failed. */
async function resultOf(
  connection: Connection,
  commit: string,
  started: WorkflowRun,
  required: readonly string[],
) {
  for (let attempt = started.run_attempt; ; attempt++) {
    const { run, jobs } = await waitForEnd(connection, started, attempt);
    const logs = new Map<number, string>();
    for (const job of jobs.filter(({ conclusion }) => conclusion === "failure")) {
      const log = await logOf(connection, job);
      if (log !== undefined) logs.set(job.id, log);
    }
    const findings = judge({ commit, run, jobs, required, logs });
    if (
      findings.length === 0 ||
      findings.some(({ blame }) => blame === "code") ||
      attempt >= maxAttempts
    )
      return { jobs, findings };
    const { status } = await request(
      connection,
      `actions/runs/${run.id}/rerun-failed-jobs`,
      "POST",
    );
    if (status !== 201) return { jobs, findings };
    for (const { job, reason } of findings) console.log(`${job} ${reason}. It runs again.`);
  }
}

interface RetryNote {
  readonly commit: string;
  readonly files: FailedFiles;
}

async function check() {
  // How Cake asks for only the failed tests. See `docs/agent/auto-merge.md`.
  const notePath = process.env.CAKE_MERGE_CHECK_FAILURE;
  const commit = git("rev-parse", "HEAD");
  let retry: FailedFiles | undefined;
  if (process.env.CAKE_MERGE_CHECK_RETRY === "1") {
    const note: RetryNote = JSON.parse(readFileSync(notePath ?? "", "utf8"));
    if (note.commit !== commit)
      throw new Error(`The failed tests belong to ${note.commit}, but this is ${commit}.`);
    retry = note.files;
  }
  if (git("status", "--porcelain", "--untracked-files=no") !== "")
    throw new Error("Commit your changes first: GitHub checks exactly one commit.");

  const connection = connect();
  await deleteLeftBranches(connection);
  const required = requiredJobs(retry);
  const branch = branchName(commit, randomBytes(3).toString("hex"), retry);
  const finish = prepareCleanUp(connection, branch);
  let runEnded = false;
  try {
    console.log(`Checking ${commit} on GitHub, on the temporary branch ${branch}.`);
    if (retry) console.log(`Only these failed before: ${Object.values(retry).flat().join(", ")}`);
    await push(commit, branch);
    const started = await findRun(connection, commit, branch);
    console.log(started.html_url);
    const { jobs, findings } = await resultOf(connection, commit, started, required);
    runEnded = true;

    const ran = jobs.filter((job) => required.includes(job.name) && job.completed_at !== null);
    for (const job of ran)
      console.log(
        `${job.conclusion === "success" ? "✓" : "✗"} ${job.name}: ${minutes(job.started_at, job.completed_at!)}, after ${minutes(job.created_at, job.started_at)} of waiting`,
      );
    if (findings.length === 0)
      return console.log(`Passed: all ${required.length} jobs succeeded for ${commit}.`);

    for (const { job, reason, output } of findings) {
      console.log(`\n${job} ${reason}.`);
      if (output) console.log(output);
    }
    const files = filesToRetry(findings);
    if (files && notePath)
      writeFileSync(notePath, JSON.stringify({ commit, files } satisfies RetryNote));
    const without = findings.filter(({ blame }) => blame === "github");
    if (without.length === findings.length)
      throw new NoResult(`${without.map(({ job, reason }) => `${job} ${reason}`).join("; ")}.`);
    throw new Failed(
      without.length > 0
        ? `The commit failed. GitHub also gave no result for: ${without.map(({ job }) => job).join(", ")}.`
        : "The commit failed.",
    );
  } finally {
    await finish(runEnded);
  }
}

async function saveTimes(id: string) {
  const connection = connect();
  const times: Record<string, number> = {};
  for (const job of await jobsOf(connection, id))
    if (/^(App|Integration) tests /.test(job.name))
      Object.assign(times, timesIn((await logOf(connection, job)) ?? ""));
  const slow = Object.entries(times)
    .filter(([, seconds]) => seconds > leastSavedSeconds)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  writeFileSync(
    resolve(root, "scripts/test-times.json"),
    `${JSON.stringify(Object.fromEntries(slow), undefined, 2)}\n`,
  );
  console.log(`Saved ${slow.length} of ${Object.keys(times).length} files.`);
}

const { values } = parseArgs({
  options: {
    "failed-files": { type: "string" },
    "save-times": { type: "string" },
    "clean-up": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});
try {
  if (values.help) console.log(usage);
  else if (values["clean-up"]) await cleanUp();
  else if (values["save-times"]) await saveTimes(values["save-times"]);
  else if (values["failed-files"]) {
    const machine = values["failed-files"] as Machine;
    const testFiles = git("ls-files", "tests").split("\n");
    for (const file of filesInBranch(process.env.GITHUB_REF_NAME ?? "", machine, testFiles))
      console.log(file);
  } else await check();
} catch (error) {
  if (error instanceof NoResult) {
    console.log(
      `\nNo result from GitHub. This is not the fault of the checked code.\n${error.message}`,
    );
    process.exitCode = noResultCode;
  } else if (error instanceof Failed) {
    console.log(`\n${error.message}`);
    process.exitCode = 1;
  } else throw error;
}
