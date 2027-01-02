import { contextProjectPath } from "../../contracts/automations/automation-data";
import type { AutomationSessionSummary } from "../models/AutomationSessionSummary";
import type { AutomationSummary } from "../models/AutomationSummary";

/** In the order of the list: what needs a person first. */
export const automationGroupLabels = {
  review: "Needs review",
  failed: "Failed",
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  archived: "Archived",
} as const;
type AutomationGroup = keyof typeof automationGroupLabels;
const groupOrder: readonly AutomationGroup[] = [
  "review",
  "failed",
  "running",
  "waiting",
  "paused",
  "archived",
];

export interface AutomationEntry {
  readonly automation: AutomationSummary;
  readonly group: AutomationGroup;
  /** Finished runs that wait for a person, oldest first. */
  readonly kept: readonly AutomationSessionSummary[];
  /** When its newest run that is still going began. */
  readonly runningSince?: string;
}

/** A run is kept until it is resolved, and a follow-up in it can make it work again. */
const needsReview = (session: AutomationSessionSummary) =>
  session.keptForReviewAt !== undefined && !session.running && !session.resolved;

export function automationEntry(
  automation: AutomationSummary,
  sessions: readonly AutomationSessionSummary[],
): AutomationEntry {
  const own = sessions.filter(({ identity }) => identity?.automationId === automation.id);
  const kept = own
    .filter(needsReview)
    .sort((a, b) => a.keptForReviewAt!.localeCompare(b.keptForReviewAt!));
  const runningSince = own
    .filter(({ running }) => running)
    .map(({ createdAt }) => createdAt)
    .sort()
    .at(-1);
  const { state, lastRun } = automation;
  // Resolving the run that failed is how a person says that it is dealt with.
  const failed =
    lastRun?.outcome === "failed" && own.some(({ identity }) => identity?.runId === lastRun.runId);
  const group = (): AutomationGroup => {
    if (kept.length > 0 || state._tag === "suspended") return "review";
    if (failed) return "failed";
    if (automation.activity.runningSessions > 0) return "running";
    if (state._tag === "archived") return "archived";
    return state._tag === "paused" ? "paused" : "waiting";
  };
  return { automation, group: group(), kept, ...(runningSince ? { runningSince } : null) };
}

/** The next to run comes first. Elsewhere the newest result does. */
function compareEntries(a: AutomationEntry, b: AutomationEntry) {
  const byName = a.automation.name.localeCompare(b.automation.name);
  if (a.group === "waiting") {
    const [next, other] = [a.automation.nextScheduledAt, b.automation.nextScheduledAt];
    if (next === other) return byName;
    return next === undefined ? 1 : other === undefined ? -1 : next.localeCompare(other);
  }
  const ended = ({ automation }: AutomationEntry) => automation.lastRun?.finishedAt ?? "";
  return ended(b).localeCompare(ended(a)) || byName;
}

export function sortEntries(entries: readonly AutomationEntry[]) {
  return entries.toSorted(
    (a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) || compareEntries(a, b),
  );
}

export function groupEntries(entries: readonly AutomationEntry[]) {
  const sorted = sortEntries(entries);
  return groupOrder.flatMap((group) => {
    const items = sorted.filter((entry) => entry.group === group);
    return items.length ? [{ group, items }] : [];
  });
}

/** What the tab says while another one is open. */
export function automationSigns(entries: readonly AutomationEntry[]) {
  const count = (group: AutomationGroup) => entries.filter((entry) => entry.group === group).length;
  // Also those that wait in another group for an earlier run.
  const running = entries.filter(
    ({ automation }) => automation.activity.runningSessions > 0,
  ).length;
  const [review, failed, waiting, paused] = [
    count("review"),
    count("failed"),
    count("waiting"),
    count("paused"),
  ];
  const facts = [
    running && `${running} running`,
    review && `${review} ${review === 1 ? "needs" : "need"} review`,
    failed && `${failed} failed`,
    waiting && `${waiting} waiting`,
    paused && `${paused} paused`,
  ].filter(Boolean);
  return {
    running,
    worst: failed ? "failed" : review ? "attention" : undefined,
    allPaused: paused > 0 && !running && !review && !failed && !waiting,
    text: facts.join(", ") || "none",
  } as const;
}

/** One thing that waits for the user: a finished run, or an automation that Cake suspended. */
export interface AutomationAttention {
  readonly key: string;
  readonly automation: AutomationSummary;
  /** The run to look at. Without it, the automation itself is what needs the user. */
  readonly run?: AutomationSessionSummary;
}

/** The oldest run first, then what stopped altogether. */
export function automationAttention(
  entries: readonly AutomationEntry[],
  projectPath: string | undefined,
): AutomationAttention[] {
  const own = entries.filter(
    ({ automation }) => contextProjectPath(automation.context) === projectPath,
  );
  const runs = own
    .flatMap(({ automation, kept }) => kept.map((run) => ({ key: run.sessionId, automation, run })))
    .sort((a, b) => a.run.keptForReviewAt!.localeCompare(b.run.keptForReviewAt!));
  const suspended = own
    .filter(({ automation }) => automation.state._tag === "suspended")
    .map(({ automation }) => ({ key: automation.id!, automation }));
  return [...runs, ...suspended];
}
