import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";

export const workflowPath = ".github/workflows/merge-check.yml";

export type Machine = "linux" | "macos";
const machines: readonly Machine[] = ["linux", "macos"];
export type FailedFiles = Readonly<Record<Machine, readonly string[]>>;

const parts = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${name} ${index + 1}/${count}`);

/** The jobs that have to succeed. `tests/app/github-check.test.ts` compares them with the workflow. */
export const completeJobs: readonly string[] = [
  "Format, lint and types",
  ...parts("App tests", 6),
  ...parts("Integration tests", 4),
  "macOS tests",
];
export const retryJobs: Readonly<Record<Machine, string>> = {
  linux: "Failed tests (Linux)",
  macos: "Failed tests (macOS)",
};
const machineOf = (job: string): Machine =>
  job === "macOS tests" || job === retryJobs.macos ? "macos" : "linux";

export const requiredJobs = (retry: FailedFiles | undefined) =>
  retry
    ? machines.filter((machine) => retry[machine].length > 0).map((machine) => retryJobs[machine])
    : completeJobs;

const shortHash = (file: string) => createHash("sha256").update(file).digest("hex").slice(0, 6);

/** Git allows 255 bytes for a branch name. */
const maxRetriedFiles = 25;
export const canRetry = ({ linux, macos }: FailedFiles) =>
  linux.length + macos.length > 0 && linux.length + macos.length <= maxRetriedFiles;

/**
 * A pushed branch starts the workflow and can carry no input, and the checked commit has to stay
 * exactly the same. So the name of the branch says which test files to run again.
 */
export function branchName(commit: string, random: string, retry: FailedFiles | undefined) {
  const branch = `merge-check/${commit.slice(0, 9)}-${random}`;
  if (!retry) return branch;
  const files = machines
    .filter((machine) => retry[machine].length > 0)
    .map((machine) => `-${machine}-${retry[machine].map(shortHash).join("-")}`);
  return `${branch}/retry${files.join("")}`;
}

/** The files of `branchName`, found among all test files of the commit. */
export function filesInBranch(branch: string, machine: Machine, testFiles: readonly string[]) {
  const names = new RegExp(`/retry-(?:.*-)?${machine}((?:-[0-9a-f]{6})+)`).exec(branch)?.[1];
  const hashes = names?.split("-").filter(Boolean) ?? [];
  if (hashes.length === 0) throw new Error(`${branch} names no test for ${machine}.`);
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

interface Finding {
  readonly job: string;
  /** `code`: a check failed. `github`: the check did not run to its end, so it says nothing. */
  readonly blame: "code" | "github";
  readonly reason: string;
  readonly output?: string | undefined;
  readonly failedFiles?: readonly string[] | undefined;
}

const checkSteps = ["Format", "Lint", "Types", "Tests"];
const networkError =
  /ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ERR_SOCKET|ERR_PNPM_(META_)?FETCH|socket hang up|Response code (429|5\d\d)|HTTP (429|5\d\d)/;

function finding(job: WorkflowJob, log: string | undefined): Finding | undefined {
  const { name, conclusion } = job;
  if (job.status === "completed" && conclusion === "success") return;
  if (conclusion !== "failure") {
    const cancelled = job.steps?.length
      ? "was cancelled, or ran longer than its limit"
      : "was cancelled before it got a machine";
    const reason =
      conclusion === "cancelled" ? cancelled : `ended as "${conclusion ?? job.status}"`;
    return { job: name, blame: "github", reason };
  }
  const output = log === undefined ? undefined : failedOutput(log);
  const failed = (job.steps ?? []).filter((step) => step.conclusion === "failure");
  const steps = failed.map((step) => step.name);
  if (steps.length === 0)
    return { job: name, blame: "github", reason: "ended without a failed step", output };
  const isCode =
    steps.some((step) => checkSteps.includes(step)) ||
    // A lockfile that does not fit package.json, or a broken install script.
    (steps.includes("Set up") && output !== undefined && !networkError.test(output));
  return {
    job: name,
    blame: isCode ? "code" : "github",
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
  const github = (job: string, reason: string) => findings.push({ job, blame: "github", reason });
  if (run.status !== "completed") github("The run", `has not ended, but is "${run.status}"`);
  if (run.head_sha !== commit) github("The run", `checked ${run.head_sha} instead of ${commit}`);
  for (const name of required) {
    const found = jobs.filter((job) => job.name === name);
    if (found.length === 0) github(name, "did not run");
    for (const job of found) {
      if (job.head_sha !== commit) github(name, `checked ${job.head_sha} instead of ${commit}`);
      const problem = finding(job, logs.get(job.id));
      if (problem) findings.push(problem);
    }
  }
  // For example a job that is in the workflow, but not in the list above.
  if (findings.length === 0 && run.conclusion !== "success")
    github("The run", `ended as "${run.conclusion}", although every required job succeeded`);
  return findings;
}

/** The files to run again, if nothing but these is between the commit and a passed check. */
export function filesToRetry(findings: readonly Finding[]): FailedFiles | undefined {
  const files: Record<Machine, string[]> = { linux: [], macos: [] };
  for (const { job, failedFiles } of findings) {
    if (!failedFiles || failedFiles.length === 0) return;
    files[machineOf(job)].push(...failedFiles);
  }
  return canRetry(files) ? files : undefined;
}

const linesOf = (log: string) =>
  stripVTControlCharacters(log)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));

const timesPrefix = "Test times: ";
const noise =
  /^\(node:\d+\) |^\(Use `node --trace-warnings|^\[cake:validation\]|^> |^Test times: |^\s*ELIFECYCLE|^Full output: |^##\[|^\s*$/;
const maxLines = 300;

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
  return steps
    .filter((lines) => lines.some(isError))
    .map((lines) => {
      // After it GitHub tidies the machine up.
      const useful = lines
        .slice(0, lines.findLastIndex(isError) + 1)
        .filter((line) => !noise.test(line) || /^##\[error\](?!Process completed)/.test(line));
      if (useful.length <= maxLines) return useful.join("\n");
      return [
        ...useful.slice(0, maxLines / 2),
        `… (${useful.length - maxLines} more lines)`,
        ...useful.slice(-maxLines / 2),
      ].join("\n");
    })
    .join("\n");
}

/** What `merge-check.ts` says at its end. Undefined if something failed that belongs to no file. */
function failedFilesIn(log: string) {
  const suites = linesOf(log).flatMap((line) => {
    const files = /^(?:App|Integration) tests failed: (.+)\.$/.exec(line)?.[1];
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
