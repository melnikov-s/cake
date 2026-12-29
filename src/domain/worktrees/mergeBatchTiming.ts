import type { MergeQueue } from "../../contracts/worktrees/auto-merge";

/** Work that a batch would take now, in the order in which it joined. */
export interface WaitingWork {
  readonly projectPath: string;
  readonly queuedAt: number;
  /** The settings of its own project. */
  readonly rules: {
    readonly minutes: number;
    /** So many start a batch right away. 0 is off. */
    readonly trigger: number;
    readonly minimum: number;
  };
  /** The last batch ended early with it. It goes along with a batch, but starts none. */
  readonly stopped: boolean;
  /** Somebody started the queue again with it, whatever the numbers and the timer say. */
  readonly restarted: boolean;
}

/**
 * When the next batch may start by itself, or what it still waits for. Projects on one repository
 * share a batch, so everything in it counts, and the first project whose settings allow it starts
 * it. All of this follows from when the work joined, so it is the same after a restart of Cake.
 */
export function nextBatchStart(
  waiting: ReadonlyArray<WaitingWork>,
): Pick<MergeQueue, "startsAt" | "triggerSessions" | "missingSessions"> {
  const fresh = waiting.filter((work) => !work.stopped);
  const starts: number[] = [];
  const missing: number[] = [];
  const triggers: number[] = [];
  // Each project's timer runs from its first session.
  for (const first of new Map(
    fresh.toReversed().map((work) => [work.projectPath, work]),
  ).values()) {
    const { minutes, trigger, minimum } = first.rules;
    const restarted = fresh.find(
      (work) => work.restarted && work.projectPath === first.projectPath,
    );
    if (restarted) {
      starts.push(restarted.queuedAt);
      continue;
    }
    const enoughAt = waiting[minimum - 1]?.queuedAt;
    if (enoughAt === undefined) {
      missing.push(minimum - waiting.length);
      continue;
    }
    const triggeredAt = trigger ? fresh[trigger - 1]?.queuedAt : undefined;
    if (trigger && triggeredAt === undefined)
      triggers.push(trigger + waiting.length - fresh.length);
    const dueAt = first.queuedAt + minutes * 60_000;
    starts.push(Math.max(enoughAt, Math.min(dueAt, triggeredAt ?? dueAt)));
  }
  if (starts.length)
    return {
      startsAt: Math.min(...starts),
      ...(triggers.length ? { triggerSessions: Math.min(...triggers) } : null),
    };
  return missing.length ? { missingSessions: Math.min(...missing) } : {};
}
