import {
  checkSteps,
  type FailedTests,
  type MergeCheckRun,
  type MergeQueueProblem,
} from "../../contracts/worktrees/merge-queue-history";
import type { FailedMergeCheck as Failure } from "../../services/storage/MergeQueueStorage";
import type { TargetFailure } from "../../services/worktrees/WorktreeLandingCoordinator";

/**
 * Why the merge queue stopped, in words for somebody who does not open a log. The first paragraph
 * says why, the next ones how it happened. They name a cause only if Cake has evidence for it.
 * `failure` is what the check printed about it, which the view shows with the steps of the check.
 * `mergeStopText` adds what that means for the work, and what happens next.
 */

const durationText = (ms: number) => {
  const seconds = Math.max(1, Math.round(ms / 1_000));
  if (seconds < 90) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `${minutes} minutes`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} hours${rest ? ` ${rest} min` : ""}`;
};
const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
const sentence = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;

const kinds: ReadonlyArray<readonly [name: string, plural: boolean, pattern: RegExp]> = [
  ["the format check", false, /format|fmt|prettier/i],
  ["the lint check", false, /lint|knip/i],
  ["the type check", false, /type-?check|check-?types|\btsc\b|\btsgo\b|\bmypy\b/i],
  ["the tests", true, /test|jest|playwright|\bspec\b/i],
];
/** Its kind, only if the command leaves no doubt, and the command itself. */
const commandText = (command: string) => {
  const matching = kinds.filter(([, , pattern]) => pattern.test(command));
  const [kind] = matching.length === 1 ? matching : [];
  const text = cut(command.replace(/\s+/g, " ").trim(), 80);
  return kind
    ? { name: `${kind[0]} (${text})`, was: kind[1] ? "were" : "was" }
    : { name: `the command “${text}”`, was: "was" };
};

/** One step that ran beside others, in a run of its own. */
const isBeside = (run: MergeCheckRun) => run.round !== undefined && run.next === undefined;
/** The command that a check ended in. Without steps it is the whole check. */
const endedIn = (run: MergeCheckRun) => {
  const step = checkSteps(run).find(({ status }) => status === "failed" || status === "stopped");
  return { ...commandText(step?.command ?? run.command), step };
};
const ranFor = (run: MergeCheckRun) =>
  run.endedAt === undefined ? undefined : durationText(run.endedAt - run.startedAt);

const failedTestText = ({ names, partial }: FailedTests, error: string | undefined) => {
  const more = names.length - 1;
  return [
    names[0],
    error,
    more
      ? `${partial ? "At least " : ""}${more} more ${more === 1 ? "test" : "tests"} failed.`
      : partial && "More tests can have failed.",
  ]
    .filter(Boolean)
    .join("\n");
};
/** What failed, by what the check itself printed. */
const errorText = ({ failedTests, error, lastLine }: Failure) =>
  failedTests
    ? failedTestText(failedTests, error)
    : (error ??
      (lastLine
        ? `Cake does not recognize an error in the output. Its last line: ${lastLine}`
        : "The check printed nothing."));

const failureText = (failure: Failure) => {
  const { run } = failure;
  const time = run && ranFor(run);
  const where = run ? `${endedIn(run).name} failed` : "the check failed";
  const when = run?.retry
    ? `. Cake ran only the failed tests again, and they failed again${time ? ` after ${time}` : ""}.`
    : `${time ? (isBeside(run) ? ` after ${time}` : `, ${time} after the check started`) : ""}.`;
  return `${where}${when}\n${errorText(failure)}`;
};
/** The first one says most about the work. More than one if steps ran at the same time. */
type Failures = readonly [Failure, ...Failure[]];

/** What else went wrong at the same time, in one paragraph each. */
const besideText = (failure: Failure, { timeLimit }: Pick<Limits, "timeLimit">) => {
  if (failure.reason === "exit") return sentence(failureText(failure));
  const name = failure.run ? endedIn(failure.run).name : "another step";
  return `${sentence(name)} gave no result: ${
    {
      crash: "a program in it crashed",
      timeout: `it was not finished after ${durationText(timeLimit)}, which is its time limit`,
      sleep: "it failed while the Mac slept",
      start: "Cake could not start it",
    }[failure.reason]
  }.`;
};
/** The output of each and the checks that it belongs to. */
const evidenceOf = (failures: Failures) => {
  const [checkId, ...otherCheckIds] = failures.flatMap(({ run }) => run?.id ?? []);
  return {
    output: failures.map(({ message }) => message).join("\n\n"),
    ...(checkId === undefined ? null : { checkId }),
    ...(otherCheckIds.length ? { otherCheckIds } : null),
  };
};
interface Limits {
  readonly runs: number;
  readonly timeLimit: number;
}
const paragraphs = (...parts: ReadonlyArray<string | false | undefined>) =>
  parts.filter(Boolean).join("\n\n");
const failureOf = (...parts: ReadonlyArray<string | false | undefined>) => {
  const failure = paragraphs(...parts);
  return failure ? { failure } : null;
};

/** A check that is no verdict on the work, or that failed for all of it together. */
export function checkProblem(failures: Failures, limits: Limits): MergeQueueProblem {
  const [failure, ...others] = failures;
  const problem = firstProblem(failure, limits);
  return {
    ...problem,
    ...failureOf(problem.failure, ...others.map((other) => besideText(other, limits))),
    ...evidenceOf(failures),
  };
}

function firstProblem(failure: Failure, { runs, timeLimit }: Limits): MergeQueueProblem {
  const { reason, run, slept, message, failedTests } = failure;
  const time = run && ranFor(run);
  const ended = run && endedIn(run);
  const during = ended && `${sentence(ended.name)} ${ended.was} running at that point.`;
  const common = { cause: "batch" as const };
  /** Cake's own words for how the command ended, with its exit code. */
  const how = message.split("\n", 1)[0]?.replace(/^The worktree check command/, "It");
  switch (reason) {
    case "sleep":
      return {
        summary: "Mac slept during the check",
        detail: paragraphs(
          "The Mac slept while the check was running. Tests and connections can time out during sleep, so this failure does not show whether the work is good.",
          [
            time &&
              `The last check took ${time}${slept ? `, and the Mac was asleep for about ${durationText(slept)} of that` : ""}.`,
            ended && `It ended in ${ended.name}.`,
            `Cake ran the check ${runs} times, and the Mac slept each time.`,
          ]
            .filter(Boolean)
            .join(" "),
        ),
        fix: "Keep the Mac awake, with the lid open, until the check is over.",
        needsUser: true,
      };
    case "timeout": {
      const step =
        ended?.step?.startedAt !== undefined && ended.step.endedAt !== undefined
          ? durationText(ended.step.endedAt - ended.step.startedAt)
          : undefined;
      return {
        summary: "Check ran out of time",
        detail: paragraphs(
          `The check was not finished after ${durationText(timeLimit)}, which is its time limit, so Cake stopped it. Cake does not know why it took so long.`,
          [
            ended &&
              `${sentence(ended.name)} ${ended.was} still running${step ? `, for ${step} by then` : ""}.`,
            run?.estimate &&
              `${isBeside(run) ? "That step" : "The whole check"} usually takes about ${durationText(run.estimate.duration)}.`,
          ]
            .filter(Boolean)
            .join(" "),
        ),
        ...failureOf(
          failedTests &&
            `Before that, a test failed:\n${failedTestText(failedTests, failure.error)}`,
        ),
        ...common,
      };
    }
    case "crash":
      return {
        summary: "Check crashed",
        detail: paragraphs(
          "A program in the check crashed, so there is no result. Cake does not know why it crashed.",
          [how, time && `The check had run for ${time}.`, during].filter(Boolean).join(" "),
        ),
        ...common,
      };
    case "start":
      return {
        summary: "Check could not start",
        detail: paragraphs("Cake could not run the check command, so nothing was checked.", how),
        ...common,
      };
    case "exit":
      return {
        summary: "Check failed",
        detail:
          "Cake checked the sessions of this batch together, so it does not know which one causes this.",
        failure: sentence(failureText(failure)),
        fix: "What fails has to be repaired, or the session that causes it left out.",
        ...common,
      };
  }
}

/**
 * The agent that had to decide about the batch cannot, or gave up. `lost` says why, `failures` are
 * what it had to repair.
 */
export function agentProblem(
  lost: MergeQueueProblem,
  failures: Failures,
  limits: Limits,
): MergeQueueProblem {
  const noResult = failures[0].reason === "exit" ? undefined : checkProblem(failures, limits);
  return {
    ...lost,
    detail: paragraphs(
      lost.detail,
      noResult && `The last check gave no result. ${noResult.detail}`,
    ),
    ...(noResult
      ? failureOf(noResult.failure)
      : failureOf(...failures.map((failure) => besideText(failure, limits)))),
    ...evidenceOf(failures),
  };
}

/** The target fails the same way without the batch. `reason` is what the agent of the batch found. */
export function targetProblem(
  { branch, failedTests, error, command }: TargetFailure,
  reason: string,
  failures: Failures,
): MergeQueueProblem {
  const failed = failedTests
    ? failedTestText(failedTests, error)
    : (error ?? `The command “${cut(command.replace(/\s+/g, " ").trim(), 80)}” fails there.`);
  return {
    summary: `Check fails on ${branch}`,
    detail: paragraphs(
      `The check fails on ${branch} too, without the work of this batch.`,
      failed,
      `The agent of the batch found:\n${reason}`,
    ),
    fix: `Project Chat is told about this and gets it repaired on ${branch}.`,
    cause: "target",
    resumes: true,
    ...evidenceOf(failures),
  };
}

export const unexpectedProblem = (message: string): MergeQueueProblem => ({
  summary: "Batch stopped",
  detail: paragraphs(
    "Cake met an error of its own and could not finish the batch. This says nothing about the work.",
    `The error: ${message}`,
  ),
  cause: "batch",
});

export const repairProblem = (reason: string): MergeQueueProblem => ({
  summary: "Repair stopped",
  detail: `The merge manager’s repair was not applied. ${reason}`,
  fix: "The merge manager has to review the work again.",
  cause: "batch",
});

/** Something runs in the process group of a check from before a restart, and maybe belongs to it. */
export const uncertainProblem = (processGroup: number): MergeQueueProblem => ({
  summary: "An earlier check may still run",
  detail: paragraphs(
    "Cake was closed while a check was running. Some processes may be left of it, but Cake cannot tell whether they belong to the check, so it does not stop them. It starts no second check beside them.",
    `They are in process group ${processGroup}. To see them: ps -A -o pgid,pid,command | grep ${processGroup}`,
  ),
  fix: "These processes have to end.",
  resumes: true,
});

export const unfinishedProblem = (message: string): MergeQueueProblem => ({
  summary: "Unfinished merge",
  detail: paragraphs(
    "Cake was interrupted while it merged, and could neither finish that merge nor take it back. Nothing else merges before that.",
    message.trim(),
  ),
  resumes: true,
});

/**
 * `runs` are what the stop ended, if a check was running. `repairing` is what had failed before,
 * if the agent of the batch had not repaired it yet.
 */
export function stoppedProblem(
  by: "user" | "agent",
  runs: ReadonlyArray<MergeCheckRun>,
  repairing: ReadonlyArray<Failure> = [],
): MergeQueueProblem {
  const [first, ...others] = repairing;
  const failed = repairing.filter(({ reason }) => reason === "exit").map(failureText);
  return {
    summary: "Stopped",
    detail: paragraphs(
      `${by === "user" ? "The user" : "An agent"} stopped this batch.${
        first
          ? " Its check had failed before, and an agent had taken over the batch."
          : " Nothing failed."
      }`,
      runs
        .map((run) => {
          const ended = endedIn(run);
          const time = ranFor(run);
          const since = isBeside(run) ? `for ${time}` : `${time} after the check started`;
          return `${sentence(ended.name)} ${ended.was} running${time ? `, ${since}` : ""}.`;
        })
        .join(" "),
    ),
    ...failureOf(...failed.map((text, index) => (index ? sentence(text) : `Before that, ${text}`))),
    ...(first && evidenceOf([first, ...others])),
  };
}

/** Why the queue does not take the work at all, although nobody holds it. */
export const heldProblem = (
  summary: string,
  about: Pick<MergeQueueProblem, "detail" | "fix" | "needsUser">,
): MergeQueueProblem => ({ summary, ...about, merged: [], resumes: true });
