import { checkSteps, type MergeBatchRecord } from "../../contracts/worktrees/merge-queue-history";

/**
 * How often waiting work can join one running batch. Each time can bring a new failure, and that
 * delays everything in the batch. In a replay of Cake's own batches a third time saved nothing.
 */
export const JOIN_LIMIT = 2;
/** The middle of so many runs is the estimate. */
const ESTIMATE_RUNS = 5;

/** What the next check of a batch does with one step of the project's command, if nothing joins. */
export interface StepAhead {
  /** `part`: another command runs in its place. `kept`: an earlier result counts. */
  readonly runs: "all" | "part" | "kept";
  /** How long all of it takes. Undefined if nobody knows. */
  readonly duration: number | undefined;
}
interface CheckAhead {
  readonly steps: ReadonlyArray<StepAhead>;
  /** From this step on, all of them run at the same time. */
  readonly together?: number | undefined;
}
export interface JoinQuestion {
  /** Sessions in the batch, and sessions that would join it. */
  readonly running: number;
  readonly waiting: number;
  /** How often work has joined this batch. */
  readonly joined: number;
  /** One for each project that the batch checks. */
  readonly checks: ReadonlyArray<CheckAhead>;
}

/**
 * Whether waiting work joins a batch that is about to check again. If it does, everything of the
 * check has to run, because no result counts for the new commit. Then the batch merges later by what
 * it could have left out, and the waiting work earlier by what the batch still had to run. It joins
 * if that shortens the average wait. If the complete check runs anyway, nobody waits longer.
 */
export function joiningPays({ running, waiting, joined, checks }: JoinQuestion): boolean {
  if (!waiting || !running || joined >= JOIN_LIMIT) return false;
  if (checks.every(({ steps }) => steps.every(({ runs }) => runs === "all"))) return true;
  let full = 0;
  let ahead = 0;
  for (const { steps, together = steps.length } of checks) {
    const all: number[] = [];
    const next: number[] = [];
    for (const { runs, duration } of steps) {
      if (duration === undefined) return false;
      all.push(duration);
      // Nobody knows how long a part takes. Too little only keeps work out.
      next.push(runs === "all" ? duration : 0);
    }
    const timeOf = (durations: ReadonlyArray<number>) =>
      durations.slice(0, together).reduce((sum, duration) => sum + duration, 0) +
      Math.max(0, ...durations.slice(together));
    full += timeOf(all);
    ahead += timeOf(next);
  }
  return waiting * ahead > running * (full - ahead);
}

/** How long each of these steps took when it last passed completely, from newest batches first. */
export function stepDurations(
  batches: ReadonlyArray<MergeBatchRecord>,
  projectPath: string,
  commands: ReadonlyArray<string>,
): ReadonlyArray<number | undefined> {
  const passed = batches
    .flatMap((batch) => batch.checks.toReversed())
    .filter((run) => run.projectPath === projectPath && run.of === "batch" && !run.retry)
    .flatMap((run) => checkSteps(run))
    .flatMap(({ command, status, startedAt, endedAt }) =>
      status === "passed" && startedAt !== undefined && endedAt !== undefined
        ? [{ command, duration: endedAt - startedAt }]
        : [],
    );
  return commands.map((command) => {
    const last = passed
      .filter((step) => step.command === command)
      .slice(0, ESTIMATE_RUNS)
      .map(({ duration }) => duration)
      .sort((a, b) => a - b);
    return last[Math.floor(last.length / 2)];
  });
}
