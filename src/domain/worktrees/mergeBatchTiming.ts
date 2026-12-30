import type { MergeQueue } from "../../contracts/worktrees/auto-merge";

/** Work that an automatic batch would take now, in the order in which it joined. */
export interface WaitingWork {
  readonly queuedAt: number;
  readonly rules: {
    readonly minutes: number;
    /** So many start a batch right away. 0 is off. */
    readonly trigger: number;
  };
  /** Stopped work goes along with a batch, but starts none. */
  readonly stopped: boolean;
  readonly restarted: boolean;
}

/** A shared queue takes the earliest applicable limit. Later arrivals never move its clock forward. */
export function nextBatchStart(
  waiting: ReadonlyArray<WaitingWork>,
  workingSessions: number,
): Pick<MergeQueue, "startsAt" | "triggerSessions" | "workingSessions" | "readySessions"> {
  const fresh = waiting.filter((work) => !work.stopped);
  const first = fresh[0];
  if (!first) return {};
  if (!workingSessions || fresh.some((work) => work.restarted)) return { startsAt: first.queuedAt };

  const minutes = Math.min(...fresh.map(({ rules }) => rules.minutes));
  const trigger = Math.min(...fresh.map(({ rules }) => rules.trigger || Infinity));
  const deadline = first.queuedAt + minutes * 60_000;
  const triggered = fresh[trigger - 1];
  if (triggered) return { startsAt: Math.min(deadline, triggered.queuedAt) };
  return {
    startsAt: deadline,
    workingSessions,
    readySessions: waiting.length,
    ...(Number.isFinite(trigger)
      ? { triggerSessions: trigger + waiting.length - fresh.length }
      : null),
  };
}
