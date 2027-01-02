import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";

export const workflowPath = ".github/workflows/merge-check.yml";

/** Linux is GitHub, macOS is this Mac. */
export type FailedFiles = Readonly<Record<"linux" | "macos", readonly string[]>>;

const parts = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${name} ${index + 1}/${count}`);

/** The jobs on GitHub that have to succeed. `tests/app/github-check.test.ts` compares them with the workflow. */
export const completeJobs: readonly string[] = [
  "Format, lint and types",
  ...parts("App tests", 6),
  ...parts("Integration tests", 4),
];
export const retryJob = "Failed tests";
/** What runs on this Mac at the same time. */
export const macosJob = "macOS tests on this Mac";

/**
 * Parts of the first job on GitHub that also run here, because they end within a minute and were
 * behind every failure of that job. `failure` is what they print about the code.
 */
export const quickChecks = [
  { job: "Types on this Mac", part: "types", script: "typecheck", failure: /error TS\d+: / },
  {
    job: "Unused code on this Mac",
    part: "unused code",
    script: "lint:knip",
    failure: /^[A-Z][A-Za-z ]+ \(\d+\)$/m,
  },
] as const;
export type QuickCheck = (typeof quickChecks)[number];

/** Without a result nothing is lost: GitHub checks the same. */
export function quickFinding(
  { job, failure }: QuickCheck,
  code: number,
  lines: readonly string[],
): Finding | undefined {
  if (code === 0) return;
  const output = usefulOutput(lines);
  return code < 129 && failure.test(output)
    ? { job, blame: "code", reason: "failed", output }
    : { job, blame: "none", reason: `ended with exit code ${code}, not with a result`, output };
}

const shortHash = (file: string) => createHash("sha256").update(file).digest("hex").slice(0, 6);

/** Git allows 255 bytes for a branch name, which has to name the files for GitHub. */
const maxRetriedFiles = 25;
export const canRetry = ({ linux, macos }: FailedFiles) =>
  linux.length + macos.length > 0 && linux.length <= maxRetriedFiles;

/**
 * A pushed branch starts the workflow and can carry no input, and the checked commit has to stay
 * exactly the same. So the name of the branch says which test files to run again.
 */
export function branchName(commit: string, random: string, retry?: readonly string[]) {
  const branch = `merge-check/${commit.slice(0, 9)}-${random}`;
  return retry ? `${branch}/retry-${retry.map(shortHash).join("-")}` : branch;
}

/** The files of `branchName`, found among all test files of the commit. */
export function filesInBranch(branch: string, testFiles: readonly string[]) {
  const hashes = /\/retry-([0-9a-f]{6}(?:-[0-9a-f]{6})*)$/.exec(branch)?.[1]?.split("-");
  if (!hashes) throw new Error(`${branch} names no test.`);
  return hashes.flatMap((hash) => {
    const files = testFiles.filter((file) => shortHash(file) === hash);
    if (files.length === 0) throw new Error(`No test file belongs to ${hash} in ${branch}.`);
    return files;
  });
}

export interface WorkflowRun {
  readonly id: number;
  readonly path: string;
  readonly head_sha: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly html_url: string;
  readonly run_attempt: number;
}
export interface WorkflowJob {
  readonly id: number;
  readonly name: string;
  readonly head_sha: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly started_at: string;
  readonly completed_at: string | null;
  readonly html_url: string;
  readonly steps?: readonly { readonly name: string; readonly conclusion: string | null }[];
}

export interface Finding {
  readonly job: string;
  /** `code`: a check failed. `none`: the check did not run to its end, so it says nothing. */
  readonly blame: "code" | "none";
  readonly reason: string;
  readonly output?: string | undefined;
  readonly failedFiles?: readonly string[] | undefined;
}

const checkSteps = ["Format", "Lint", "Types", "Tests"];
/** Trouble with the machine or its connection, not with the commit. */
export const machineError =
  /ENOSPC|ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ERR_SOCKET|ERR_PNPM_(META_)?FETCH|socket hang up|Response code (429|5\d\d)|HTTP (429|5\d\d)/;

function finding(job: WorkflowJob, log: string | undefined): Finding | undefined {
  const { name, conclusion } = job;
  if (job.status === "completed" && conclusion === "success") return;
  if (conclusion !== "failure") {
    const cancelled = job.steps?.length
      ? "was cancelled, or ran longer than its limit"
      : "was cancelled before it got a machine";
    const reason =
      conclusion === "cancelled" ? cancelled : `ended as "${conclusion ?? job.status}"`;
    return { job: name, blame: "none", reason };
  }
  const output = log === undefined ? undefined : failedOutput(log);
  const failed = (job.steps ?? []).filter((step) => step.conclusion === "failure");
  const steps = failed.map((step) => step.name);
  if (steps.length === 0)
    return { job: name, blame: "none", reason: "ended without a failed step", output };
  const isCode =
    steps.some((step) => checkSteps.includes(step)) ||
    // A lockfile that does not fit package.json, or a broken install script.
    (steps.includes("Set up") && output !== undefined && !machineError.test(output));
  return {
    job: name,
    blame: isCode ? "code" : "none",
    reason: `failed in: ${steps.join(", ")}`,
    output,
    ...(isCode && steps.every((step) => step === "Tests")
      ? { failedFiles: log === undefined ? undefined : failedFilesIn(log) }
      : null),
  };
}

/**
 * What a finished run says about the commit. It passed only if every required job of exactly this
 * commit succeeded.
 */
export function judge({
  commit,
  run,
  jobs,
  required,
  logs,
}: {
  readonly commit: string;
  readonly run: WorkflowRun;
  readonly jobs: readonly WorkflowJob[];
  readonly required: readonly string[];
  readonly logs: ReadonlyMap<number, string>;
}) {
  const findings: Finding[] = [];
  const noResult = (job: string, reason: string) => findings.push({ job, blame: "none", reason });
  if (run.status !== "completed") noResult("The run", `has not ended, but is "${run.status}"`);
  if (run.head_sha !== commit) noResult("The run", `checked ${run.head_sha} instead of ${commit}`);
  for (const name of required) {
    const found = jobs.filter((job) => job.name === name);
    if (found.length === 0) noResult(name, "did not run");
    for (const job of found) {
      if (job.head_sha !== commit) noResult(name, `checked ${job.head_sha} instead of ${commit}`);
      const problem = finding(job, logs.get(job.id));
      if (problem) findings.push(problem);
    }
  }
  // For example a job that is in the workflow, but not in the list above.
  if (findings.length === 0 && run.conclusion !== "success")
    noResult("The run", `ended as "${run.conclusion}", although every required job succeeded`);
  return findings;
}

/** The files to run again, if nothing but these is between the commit and a passed check. */
export function filesToRetry(findings: readonly Finding[]): FailedFiles | undefined {
  const files: Record<keyof FailedFiles, string[]> = { linux: [], macos: [] };
  for (const { job, failedFiles } of findings) {
    if (!failedFiles || failedFiles.length === 0) return;
    files[job === macosJob ? "macos" : "linux"].push(...failedFiles);
  }
  return canRetry(files) ? files : undefined;
}

const linesOf = (log: string) =>
  stripVTControlCharacters(log)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));

const timesPrefix = "Test times: ";
const noise =
  /^\(node:\d+\) |^\(Use `node --trace-warnings|^\[cake:(?:validation|typecheck)\]|^> |^Test times: |^\s*ELIFECYCLE|^Full output: |^##\[|^\s*$/;
const maxLines = 300;

/** Without what the package manager and the queue add. */
export function usefulOutput(lines: readonly string[]) {
  const useful = lines.filter(
    (line) => !noise.test(line) || /^##\[error\](?!Process completed)/.test(line),
  );
  if (useful.length <= maxLines) return useful.join("\n");
  return [
    ...useful.slice(0, maxLines / 2),
    `… (${useful.length - maxLines} more lines)`,
    ...useful.slice(-maxLines / 2),
  ].join("\n");
}

/** The output of the failed steps, without what GitHub and the package manager add. */
export function failedOutput(log: string) {
  const steps: string[][] = [[]];
  let inHeader = false;
  for (const line of linesOf(log)) {
    if (line.startsWith("##[group]Run ")) {
      steps.push([]);
      inHeader = true;
    } else if (inHeader) inHeader = !line.startsWith("##[endgroup]");
    else steps.at(-1)!.push(line);
  }
  const isError = (line: string) => line.startsWith("##[error]");
  return (
    steps
      .filter((lines) => lines.some(isError))
      // After it GitHub tidies the machine up.
      .map((lines) => usefulOutput(lines.slice(0, lines.findLastIndex(isError) + 1)))
      .join("\n")
  );
}

/** What `merge-check.ts` says at its end. Undefined if something failed that belongs to no file. */
export function failedFilesIn(log: string) {
  const suites = linesOf(log).flatMap((line) => {
    const files = /^(?:App|Integration|End-to-end) tests failed: (.+)\.$/.exec(line)?.[1];
    return files === undefined ? [] : [files];
  });
  const files = suites.flatMap((list) => list.split(", "));
  return files.length > 0 && files.every((file) => file.startsWith("tests/")) ? files : undefined;
}

/** The test times that a job printed. */
export const timesIn = (log: string): Record<string, number> =>
  Object.assign(
    {},
    ...linesOf(log)
      .filter((line) => line.startsWith(timesPrefix))
      .map((line) => JSON.parse(line.slice(timesPrefix.length))),
  );
