import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import {
  branchName,
  completeJobs,
  failedFilesIn,
  filesInBranch,
  filesToRetry,
  judge,
  machineError,
  macosJob,
  retryJob,
  timesIn,
  usefulOutput,
  workflowPath,
  type FailedFiles,
  type Finding,
  type WorkflowJob,
  type WorkflowRun,
} from "./github-check-plan.ts";
import { leastSavedSeconds } from "./test-shards.ts";

const usage = `pnpm check:github
Checks the current commit: format, lint, types and every app and integration test on GitHub, and at
the same time the tests for macOS on this Mac. It pushes the commit to a temporary branch, which
makes it public, and deletes the branch afterwards. In a worktree it installs the packages of the
commit. Cake's merge queue can use it as its check command.
  --save-times RUN    Save how long the tests took in this finished run, to divide them evenly.
On GitHub:
  --failed-files      Print the test files that the name of the branch asks for.`;

/**
 * GitHub or this Mac gave no result, which says nothing about the commit. Cake's merge queue takes
 * exit codes from 129 to 192 as a crash: it stops, and blames no session.
 */
const noResultCode = 170;
class NoResult extends Error {}
/** The check failed because of the commit. */
class Failed extends Error {}

const root = resolve(import.meta.dirname, "..");
const pollMs = Number(process.env.CAKE_GITHUB_CHECK_POLL_MS ?? 10_000);
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1024 ** 3 }).trim();

/** The programs of this check that run now. */
const running = new Set<ChildProcess>();
let stopping = false;

/** Ends what runs here. The merge queue kills a check three seconds after it asked it to stop. */
async function stopRunning() {
  stopping = true;
  if (running.size === 0) return;
  const ends = [...running].map((child) => new Promise((done) => child.once("close", done)));
  for (const child of running) child.kill("SIGTERM");
  await Promise.race([Promise.all(ends), sleep(2_500)]);
}

interface RunOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly timeout?: number;
  readonly onLine?: (line: string) => void;
}

/** Never settles once the check stops, so nothing takes that for a result or starts the next one. */
function run(
  command: string,
  args: readonly string[],
  { env, timeout, onLine }: RunOptions = {},
): Promise<{ readonly code: number; readonly lines: readonly string[] }> {
  return new Promise((done) => {
    if (stopping) return;
    const child = spawn(command, args, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
    });
    running.add(child);
    const lines: string[] = [];
    for (const stream of [child.stdout, child.stderr])
      createInterface({ input: stream }).on("line", (line) => {
        lines.push(stripVTControlCharacters(line));
        onLine?.(line);
      });
    child.once("error", (error) => lines.push(error.message));
    child.once("close", (code, signal) => {
      running.delete(child);
      if (!stopping) done({ code: signal ? 128 + constants.signals[signal] : (code ?? 1), lines });
    });
  });
}

/** What the two parts of this check do now. A retry can have only one of them. */
let told: { readonly github?: string; readonly mac?: string; readonly url?: string } = {};
/** Shows it in Cake's merge queue beside the check. See `docs/agent/auto-merge.md`. */
function tell(change: typeof told) {
  const path = process.env.CAKE_MERGE_CHECK_STATUS;
  const before = JSON.stringify(told);
  told = { ...told, ...change };
  if (!path || JSON.stringify(told) === before) return;
  const { github, mac, url } = told;
  const status = [github && `GitHub: ${github}`, mac && `This Mac: ${mac}`]
    .filter(Boolean)
    .join(" · ");
  try {
    writeFileSync(
      path,
      JSON.stringify({ status, ...(url ? { name: "View on GitHub", url } : {}) }),
    );
  } catch (error) {
    // The check counts without it.
    console.log(`Could not tell Cake the status: ${String(error)}`);
  }
}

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
    const { code, lines } = await run(
      "git",
      [
        // The access of the GitHub CLI, whatever else is set up on this computer.
        ...["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"],
        ...["push", "--quiet", "origin", `${commit}:refs/heads/${branch}`],
      ],
      { timeout: 5 * 60_000, env: { GIT_TERMINAL_PROMPT: "0" } },
    );
    if (code === 0) return;
    output = lines.join("\n").trim();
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

const minutes = (from: string | number, to: string | number) => {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  const seconds = Math.max(0, Math.round(ms / 1000));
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
    const waiting = jobs.length - done - running;
    const failed = jobs.filter(({ conclusion }) => conclusion === "failure").length;
    const passed = jobs.filter(({ conclusion }) => conclusion === "success").length;
    const lost = done - failed - passed;
    tell({
      github: [
        `${done} of ${jobs.length} jobs done`,
        ...(failed ? [`${failed} failed`] : []),
        ...(lost ? [`${lost} without a result`] : []),
        ...(waiting ? [`${waiting} waiting for a machine`] : []),
      ].join(", "),
    });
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

async function checkOnGitHub(
  connection: Connection,
  commit: string,
  retry: readonly string[] | undefined,
): Promise<readonly Finding[]> {
  const required = retry ? [retryJob] : completeJobs;
  const branch = branchName(commit, randomBytes(3).toString("hex"), retry);
  let finish: ((runEnded: boolean) => Promise<void>) | undefined;
  let runEnded = false;
  tell({ github: "starting" });
  try {
    await deleteLeftBranches(connection);
    finish = prepareCleanUp(connection, branch);
    console.log(`Checking on GitHub, on the temporary branch ${branch}.`);
    await push(commit, branch);
    const started = await findRun(connection, commit, branch);
    console.log(started.html_url);
    tell({ url: started.html_url });
    const { jobs, findings } = await resultOf(connection, commit, started, required);
    runEnded = true;
    const ran = jobs.filter((job) => required.includes(job.name) && job.completed_at !== null);
    for (const job of ran)
      console.log(
        `${job.conclusion === "success" ? "✓" : "✗"} ${job.name}: ${minutes(job.started_at, job.completed_at!)}, after ${minutes(job.created_at, job.started_at)} of waiting`,
      );
    return findings;
  } catch (error) {
    // This Mac can still find a failure.
    if (error instanceof NoResult) {
      tell({ github: "no result" });
      return [{ job: "GitHub", blame: "none", reason: `gave no result: ${error.message}` }];
    }
    if (error instanceof Failed) {
      tell({ github: "refused the commit" });
      return [{ job: "GitHub", blame: "code", reason: `refused it: ${error.message}` }];
    }
    throw error;
  } finally {
    await finish?.(runEnded);
  }
}

const hasChanges = () => git("status", "--porcelain", "--untracked-files=no") !== "";

/** The checkout that worktrees link to. Its packages belong to the user. */
function isMainCheckout() {
  const [own, shared] = git(
    ...["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
  ).split("\n");
  return own === shared;
}

function requirePackagesOfMain() {
  const installed = join(root, "node_modules/.pnpm/lock.yaml");
  const wanted = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
  if (!existsSync(installed) || readFileSync(installed, "utf8") !== wanted)
    throw new Error(
      "The packages here are not those of this commit, and a check does not change them in the main checkout. Run pnpm install first.",
    );
}

/** Gives this worktree the packages of its commit, without a change to those of the main checkout. */
async function installPackages(): Promise<Finding | undefined> {
  const modules = join(root, "node_modules");
  // Through a link, pnpm would install into the main checkout. This removes only the link.
  if (lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(modules);
  const { code, lines } = await run("pnpm", ["install", "--frozen-lockfile"]);
  if (code === 0) return;
  const output = usefulOutput(lines);
  return {
    job: macosJob,
    // The commit can have a lockfile that does not fit package.json, or a broken install script.
    blame: code > 0 && code < 129 && !machineError.test(output) ? "code" : "none",
    reason: "could not install the packages",
    output,
  };
}

async function runMacosTests(
  commit: string,
  retry: readonly string[] | undefined,
): Promise<Finding | undefined> {
  const browser = await run("pnpm", ["exec", "playwright", "install", "chromium"]);
  const none = { job: macosJob, blame: "none" } as const;
  if (browser.code !== 0)
    return {
      ...none,
      reason: "could not install the browser",
      output: usefulOutput(browser.lines),
    };
  const directory = mkdtempSync(join(tmpdir(), "cake-macos-tests-"));
  process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
  // How `pnpm test:merge` gets the files of a retry.
  const note = join(directory, "failed-files");
  writeFileSync(note, retry?.map((file) => `${file}\n`).join("") ?? "");
  const { code, lines } = await run(
    process.execPath,
    [
      // What `pnpm test:merge` starts. pnpm would not pass on every signal.
      ...["scripts/validation-run.mjs", "test:merge", "app", "integration"],
      ...["--all", "--macos", "--base", "HEAD"],
    ],
    {
      env: { CAKE_MERGE_CHECK_FAILURE: note, CAKE_MERGE_CHECK_RETRY: retry ? "1" : "" },
      // Says how long it waited for other work on this Mac.
      onLine: (line) => {
        if (line.startsWith("[cake:validation]")) console.log(line);
      },
    },
  );
  if (git("rev-parse", "HEAD") !== commit || hasChanges())
    return { ...none, reason: "gave no result: the checkout changed while they ran" };
  if (code === 0) return;
  const output = usefulOutput(lines);
  if (code >= 129)
    return { ...none, reason: `ended with exit code ${code}, not with a result`, output };
  const failedFiles = failedFilesIn(lines.join("\n"));
  return { job: macosJob, blame: "code", reason: "failed", output, failedFiles };
}

async function checkOnThisMac(
  commit: string,
  retry: readonly string[] | undefined,
  install: boolean,
): Promise<readonly Finding[]> {
  const from = Date.now();
  if (install) tell({ mac: "installing packages" });
  const failedInstall = install ? await installPackages() : undefined;
  const installed = Date.now();
  if (!failedInstall) tell({ mac: "running the macOS tests" });
  const finding = failedInstall ?? (await runMacosTests(commit, retry));
  tell({ mac: !finding ? "passed" : finding.blame === "code" ? "failed" : "no result" });
  console.log(
    `${finding ? "✗" : "✓"} ${macosJob}: ${minutes(from, Date.now())}, of which ${minutes(from, installed)} to install the packages`,
  );
  return finding ? [finding] : [];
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
  if (hasChanges()) throw new Error("Commit your changes first: this checks exactly one commit.");
  const onGitHub = !retry || retry.linux.length > 0;
  const onThisMac = !retry || retry.macos.length > 0;
  const isMain = isMainCheckout();
  if (onThisMac && isMain) requirePackagesOfMain();
  const connection = onGitHub ? connect() : undefined;

  const from = Date.now();
  console.log(`Checking ${commit}.`);
  if (retry) console.log(`Only these failed before: ${Object.values(retry).flat().join(", ")}`);
  const parts = await Promise.all([
    connection ? checkOnGitHub(connection, commit, retry?.linux) : [],
    onThisMac ? checkOnThisMac(commit, retry?.macos, !isMain) : [],
  ]);
  const findings = parts.flat();
  const names = [
    ...(onGitHub ? [retry ? "1 job on GitHub" : `${completeJobs.length} jobs on GitHub`] : []),
    ...(onThisMac ? [macosJob] : []),
  ].join(" and ");
  const time = minutes(from, Date.now());
  if (findings.length === 0)
    return console.log(`Passed in ${time}: ${names} succeeded for ${commit}.`);

  for (const { job, reason, output } of findings) {
    console.log(`\n${job} ${reason}.`);
    if (output) console.log(output);
  }
  const files = filesToRetry(findings);
  if (files && notePath)
    writeFileSync(notePath, JSON.stringify({ commit, files } satisfies RetryNote));
  const without = findings.filter(({ blame }) => blame === "none");
  if (without.length === findings.length)
    throw new NoResult(`${without.map(({ job, reason }) => `${job} ${reason}`).join("; ")}.`);
  throw new Failed(
    without.length > 0
      ? `The commit failed after ${time}. There is also no result for: ${without.map(({ job }) => job).join(", ")}.`
      : `The commit failed after ${time}.`,
  );
}

async function saveTimes(id: string) {
  const connection = connect();
  const times: Record<string, number> = {};
  for (const job of await jobsOf(connection, id))
    if (/^(App|Integration|Electron) tests /.test(job.name))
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
    "failed-files": { type: "boolean", default: false },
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
    const testFiles = git("ls-files", "tests").split("\n");
    for (const file of filesInBranch(process.env.GITHUB_REF_NAME ?? "", testFiles))
      console.log(file);
  } else {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
      process.once(signal, async () => {
        await stopRunning();
        // The clean-up on GitHub starts when this process is gone.
        process.exit(128 + constants.signals[signal]);
      });
    await check();
  }
} catch (error) {
  await stopRunning();
  if (error instanceof NoResult) {
    console.log(`\nNo result. This is not the fault of the checked code.\n${error.message}`);
    process.exitCode = noResultCode;
  } else if (error instanceof Failed) {
    console.log(`\n${error.message}`);
    process.exitCode = 1;
  } else throw error;
}
