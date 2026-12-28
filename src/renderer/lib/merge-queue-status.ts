import { useEffect, useState } from "react";
import type { MergeBatchStart, MergeQueue } from "../../contracts/worktrees/auto-merge";
import type { MergeBatchRecord } from "../../contracts/worktrees/merge-queue-history";
import type { Project } from "../models/Project";

export type MergeQueueActivity = NonNullable<MergeQueue["activity"]>;

/** The same rule as the backend's: only these projects have a merge queue. */
export const hasMergeQueue = (
  project: Pick<Project, "settings" | "mergeManagerSessionId"> | undefined,
) =>
  project !== undefined &&
  project.settings.worktreeLanding !== "pull-request" &&
  Boolean(project.settings.mergeCheckCommand.trim() || project.mergeManagerSessionId);

/** What a running batch does. The queue and the rows of its sessions use the same words. */
export const mergeQueueActivityLabels = {
  combining: "Combining",
  checking: "Checking",
  searching: "Checking",
  merging: "Merging",
} satisfies Record<MergeQueueActivity, string>;

export const mergeBatchStartLabels = {
  automatic: "Automatically",
  manual: "When I start it",
} satisfies Record<MergeBatchStart, string>;

export const countOf = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** Why a project's work stays in the queue once its merge manager is gone. */
export const mergeManagerProblem = (problem: string) =>
  `The merge manager cannot decide any more: ${problem}. Nothing merges by itself. Choose another one in Project settings, or start the batch yourself.`;

/** What stopped the queue. A stop that somebody wanted is no problem. */
export const mergeQueueProblem = (queue: MergeQueue) =>
  queue.stopped === "user" || queue.stopped === "agent" ? undefined : queue.problem;

/** The state of a queue in a few words: `short` fits the sidebar beside its name. */
export function mergeQueueState(
  queue: MergeQueue,
  {
    start,
    managed,
    minutes,
  }: { start: MergeBatchStart; managed: boolean; minutes: number | undefined },
) {
  const inBatch = queue.sessions.filter((session) => session.inBatch).length;
  const waiting = queue.sessions.filter((session) => !session.inBatch && !session.held).length;
  const held = queue.sessions.length - inBatch - waiting;
  if (queue.stopping) return { title: "Stopping the check", short: "Stopping" };
  if (queue.activity) {
    const activity = mergeQueueActivityLabels[queue.activity];
    return {
      title:
        queue.activity === "searching"
          ? `Finding what fails in ${countOf(inBatch, "session")}`
          : `${activity} ${countOf(inBatch, "session")}`,
      short: `${activity} ${inBatch}`,
    };
  }
  if (mergeQueueProblem(queue)) return { title: "Stopped", short: "Stopped" };
  if (!waiting)
    return held
      ? { title: `${countOf(held, "session")} held`, short: `${held} held` }
      : { title: "Nothing is waiting", short: "" };
  if (minutes !== undefined)
    return {
      title: minutes ? `Next batch starts in ${minutes} min` : "Next batch is starting",
      short: `${waiting} in ${minutes} min`,
    };
  const short = `${waiting} waiting`;
  if (queue.stopped)
    return { title: `Stopped by ${queue.stopped === "user" ? "you" : "an agent"}`, short };
  const sessions = countOf(waiting, "session waits", "sessions wait");
  if (managed) return { title: `${sessions} for the merge manager`, short };
  return start === "manual"
    ? { title: `${sessions} for you to start`, short }
    : { title: sessions, short };
}

/** What came of a finished batch, for a list of them. */
export function mergeBatchOutcome({ sessions, problem }: MergeBatchRecord) {
  const of = (outcome: string) => sessions.filter((session) => session.outcome === outcome).length;
  const merged = of("merged");
  const returned = of("returned");
  const parts = [
    ...(merged ? [`merged ${countOf(merged, "session")}`] : []),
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

/** Minutes left, rounded up. It renders again only when that number changes. */
export function useMinutesUntil(time: number | undefined) {
  const [, setTick] = useState(0);
  const left = time === undefined ? undefined : Math.max(0, time - Date.now());
  useEffect(() => {
    if (!left) return;
    const timer = window.setTimeout(() => setTick((tick) => tick + 1), left % 60_000 || 60_000);
    return () => window.clearTimeout(timer);
  });
  return left === undefined ? undefined : Math.ceil(left / 60_000);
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
