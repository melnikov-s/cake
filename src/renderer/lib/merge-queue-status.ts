import { useEffect, useState } from "react";
import type { MergeBatchStart } from "../../contracts/application/application-data";
import type { MergeQueue } from "../../contracts/worktrees/auto-merge";
import {
  mergedUnchecked,
  type MergeBatchRecord,
} from "../../contracts/worktrees/merge-queue-history";
import type { MergeAgentRun } from "../../contracts/worktrees/merge-queue-work";
import { managerGoneProblem, mergeStopText } from "../../contracts/worktrees/merge-stop-text";
import { batchDeadlineLabel, workingSessionsLabel } from "../../utils/next-merge-batch";
import type { Project } from "../models/Project";
import type { RequestedMergeQueue } from "./merge-queue-requests";
import { landingHoldLabel } from "./session-wait";

export type MergeQueueActivity = NonNullable<MergeQueue["activity"]>;

/** The same rule as the backend's: only these projects have a merge queue. */
export const hasMergeQueue = (
  project: Pick<Project, "settings" | "mergeManagerSessionId"> | undefined,
) =>
  project !== undefined &&
  project.settings.worktreeLanding !== "pull-request" &&
  Boolean(
    (project.settings.mergeQueueEnabled && project.settings.mergeCheckCommand.trim()) ||
    project.mergeManagerSessionId,
  );

/** What a running batch does. The queue and the rows of its sessions use the same words. */
const mergeQueueActivityLabels = {
  combining: "Combining",
  checking: "Checking",
  asleep: "Waiting for the Mac",
  repairing: "Repairing",
  merging: "Merging",
} satisfies Record<MergeQueueActivity, string>;
/** The same behind other words. */
export const mergeQueueActivityText = (activity: MergeQueueActivity) => {
  const label = mergeQueueActivityLabels[activity];
  return `${label[0]!.toLowerCase()}${label.slice(1)}`;
};

/** How work got into a batch that already ran. */
export const joinedLabel = ({ joinedAt, addedBy }: MergeBatchRecord["sessions"][number]) =>
  joinedAt === undefined
    ? undefined
    : addedBy
      ? "Added while the batch ran"
      : "Joined after a repair";

/**
 * When the check began that is lost if the batch changes now. `none`: nothing has run yet on what the
 * batch combines. Undefined if Cake does not know.
 */
export function checkingSince({ combined, checks }: MergeBatchRecord) {
  if (!combined) return checks.length ? undefined : ("none" as const);
  // A run that ended without a result was already repeated.
  const runs = checks.filter(
    (run) =>
      run.commit === combined.commit &&
      (run.endedAt === undefined || run.result === "passed" || run.result === "exit"),
  );
  return runs.length ? Math.min(...runs.map((run) => run.startedAt)) : ("none" as const);
}

export const mergeBatchStartLabels = {
  automatic: "Automatically",
  manual: "When I start it",
} satisfies Record<MergeBatchStart, string>;

export const countOf = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const repeatedLabels = {
  "failed-tests": "failed tests",
  "failed-step": "failed step",
} satisfies Record<NonNullable<MergeAgentRun["repeats"]>, string>;

/** What Cake runs for the agent of a batch, and on what: as a sentence, and as the name of a job. */
export function agentRunLabels({ repeats, targetBranch, sessionIds }: MergeAgentRun) {
  const what = repeats ? repeatedLabels[repeats] : "command";
  const where = `on ${targetBranch} ${
    sessionIds.length ? `with ${countOf(sessionIds.length, "session")}` : "alone"
  }`;
  return {
    doing: `Running ${repeats ? "the" : "a"} ${what} ${where}`,
    name: `${what[0]!.toUpperCase()}${what.slice(1)} ${where}`,
  };
}

/** Why a project's work stays in the queue once its merge manager is gone. */
export const mergeManagerProblem = (reason: string) => {
  const problem = managerGoneProblem(reason);
  return `${problem.detail} ${mergeStopText(problem, { waiting: [], restart: "manager" }).next}`;
};

/** What stopped or paused the queue. A stop that somebody wanted is no problem. */
export const mergeQueueProblem = (queue: MergeQueue) =>
  queue.stopped === "user" || queue.stopped === "agent"
    ? undefined
    : (queue.problem ?? (queue.activity ? undefined : queue.paused));

export const stoppedByLabel = (by: "user" | "agent" | "problem" | undefined) =>
  `Stopped by ${by === "user" ? "you" : "an agent"}`;

export interface MergeQueueState {
  readonly title: string;
  /** Fits the sidebar beside the queue's name. */
  readonly short: string;
  /** What the title leaves out. */
  readonly facts: readonly string[];
  /** Why no batch starts by itself, or what a batch waits for. */
  readonly why?: string;
  /** The title changes with the time that is left. */
  readonly countsDown?: true;
}

/** Work can be held for different reasons. */
export const holdReasonsLabel = (reasons: readonly string[]) =>
  reasons.length ? landingHoldLabel(reasons.join("; ")) : undefined;

/** What a queue does, or what its next batch waits for. */
export function mergeQueueState(
  queue: RequestedMergeQueue,
  {
    start,
    manager,
    holdReasons,
    left,
    agentIsIdle = false,
  }: {
    start: MergeBatchStart;
    /** Who decides instead of the timer, and why that is not possible any more. */
    manager: { readonly problem?: string } | undefined;
    holdReasons: readonly string[];
    /** From `useTimeLeft`. */
    left: string | undefined;
    /** The batch waits for its agent, and nothing would wake that. */
    agentIsIdle?: boolean;
  },
): MergeQueueState {
  const inBatch = queue.sessions.filter((session) => session.inBatch).length;
  const waiting = queue.sessions.filter((session) => !session.inBatch && !session.held).length;
  const held = queue.sessions.length - inBatch - waiting;
  const problem = mergeQueueProblem(queue);
  const heldFacts = held ? [`${held} held`] : [];
  const closing = queue.closing?.length ?? 0;
  const facts = [...(waiting ? [`${countOf(waiting, "session")} waiting`] : []), ...heldFacts];
  const withHeld = (text: string) => [text, ...heldFacts].join(" · ");
  if (queue.stopping) return { title: "Stopping the batch", short: "Stopping", facts };
  if (queue.starting !== undefined)
    return {
      title: `Starting a batch of ${countOf(inBatch, "session")}`,
      short: `Starting ${inBatch}`,
      facts,
    };
  if (queue.activity === "asleep") {
    const title = "Waiting for the Mac to wake up";
    return { title, short: `${inBatch} waiting`, facts, why: title };
  }
  if (queue.activity) {
    const activity = mergeQueueActivityLabels[queue.activity];
    const idle = queue.activity === "repairing" && agentIsIdle;
    return {
      title: idle
        ? "The repair agent is idle"
        : queue.activity === "repairing"
          ? `An agent is repairing the batch of ${countOf(inBatch, "session")}`
          : `${activity} ${countOf(inBatch, "session")}`,
      short: `${activity} ${inBatch}`,
      facts,
      why: problem?.summary ?? (idle ? "The repair agent is idle" : undefined),
    };
  }
  if (problem && problem === queue.paused)
    return { title: "Paused", short: withHeld("Paused"), facts, why: problem.summary };
  // Work that joined after the stop has a timer, and its batch takes the stopped work along.
  if (problem) {
    const again =
      left === undefined ? undefined : left ? `Starts again in ${left}` : "Starting again";
    return {
      title: "Stopped",
      short: withHeld("Stopped"),
      facts: again ? [again, ...facts] : facts,
      why: again ?? problem.summary,
    };
  }
  if (!waiting) {
    if (!held)
      return closing
        ? {
            title: `Closing ${countOf(closing, "merged session")}`,
            short: `Closing ${closing}`,
            facts,
          }
        : { title: "Nothing is waiting", short: "", facts };
    const why = holdReasonsLabel(holdReasons) ?? "Waits for release";
    return {
      title: `${countOf(held, "session")} held`,
      short: `${held} held`,
      facts: [why],
      why,
    };
  }
  if (left && queue.workingSessions) {
    const title = workingSessionsLabel(queue.workingSessions);
    const ready = `${queue.readySessions ?? waiting} ready`;
    return {
      title,
      short: withHeld(ready),
      facts: [ready, batchDeadlineLabel(left), ...heldFacts],
      why: title,
      countsDown: true,
    };
  }
  if (left !== undefined)
    return {
      title: left ? `Next batch starts in ${left}` : "Next batch is starting",
      short: withHeld(left ? `${waiting} in ${left}` : `${waiting} starting`),
      facts,
      ...(left ? { countsDown: true } : null),
    };
  const short = withHeld(`${waiting} waiting`);
  if (queue.stopped) {
    const title = stoppedByLabel(queue.stopped);
    return { title, short, facts, why: title };
  }
  const sessions = countOf(waiting, "session waits", "sessions wait");
  if (manager)
    return {
      title: `${sessions} for ${manager.problem ? "a new" : "the"} merge manager`,
      short,
      facts: heldFacts,
      why: manager.problem ? "Merge manager is gone" : "Merge manager decides",
    };
  if (start === "manual")
    return {
      title: `${sessions} for you to start`,
      short,
      facts: heldFacts,
      why: "Waits for you to start",
    };
  return { title: sessions, short, facts: heldFacts };
}

/** What came of a finished batch, for a list of them. */
export function mergeBatchOutcome(batch: MergeBatchRecord) {
  const { sessions, problem } = batch;
  const of = (outcome: string) => sessions.filter((session) => session.outcome === outcome).length;
  const merged = of("merged");
  const returned = of("returned");
  const parts = [
    ...(merged
      ? [
          `merged ${countOf(merged, "session")}${mergedUnchecked(batch) ? " without a complete check" : ""}`,
        ]
      : []),
    ...(returned ? [`sent ${merged ? returned : countOf(returned, "session")} back`] : []),
  ];
  const text = parts.join(", ") || "nothing merged";
  return {
    title: problem
      ? `${problem.summary}${parts.length ? `, ${text}` : ""}`
      : `${text[0]!.toUpperCase()}${text.slice(1)}`,
    status:
      problem?.summary === "Stopped" || (!problem && !parts.length)
        ? ("stopped" as const)
        : problem || !merged
          ? ("failed" as const)
          : ("success" as const),
  };
}

/**
 * The time left in minutes, and during the last one in seconds, so that it never looks frozen.
 * Empty once it is over. It renders again only when the text changes.
 */
export function useTimeLeft(time: number | undefined) {
  const [, setTick] = useState(0);
  const left = time === undefined ? undefined : Math.max(0, time - Date.now());
  const [step, unit] = left !== undefined && left <= 60_000 ? [1_000, "s"] : [60_000, "min"];
  useEffect(() => {
    if (!left) return;
    const timer = window.setTimeout(() => setTick((tick) => tick + 1), left % step || step);
    return () => window.clearTimeout(timer);
  });
  return left === undefined ? undefined : left === 0 ? "" : `${Math.ceil(left / step)} ${unit}`;
}

/** The current time, once a second while something runs. */
export function useNow(running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}
