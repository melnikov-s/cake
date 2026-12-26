import { Clock, Effect } from "effect";

const SLOW_MS = 250;

export interface PhaseTimer {
  /** Ends the current phase and starts the next. Entering a phase again adds to it. */
  readonly enter: (phase: string) => void;
  /** Numbers only, such as how many locations were searched. */
  readonly count: (counts: Readonly<Record<string, number>>) => void;
}

/**
 * Logs where the time went when `use` is slow, including when it fails or is interrupted.
 * Name phases and counts with fixed words: never IDs, titles, paths, queries or error text.
 */
export const logSlowPhases = Effect.fn("logSlowPhases")(function* <A, E, R>(
  operation: string,
  firstPhase: string,
  use: (timer: PhaseTimer) => Effect.Effect<A, E, R>,
) {
  const clock = yield* Clock.Clock;
  const now = () => Number(clock.monotonicTimeNanosUnsafe()) / 1e6;
  const startedAt = now();
  const phasesMs: Record<string, number> = {};
  const counts: Record<string, number> = {};
  let phase = firstPhase;
  let phaseStartedAt = startedAt;
  let completed = false;
  const enter = (next: string) => {
    const at = now();
    phasesMs[phase] = Math.round((phasesMs[phase] ?? 0) + at - phaseStartedAt);
    phase = next;
    phaseStartedAt = at;
  };
  return yield* Effect.suspend(() =>
    use({ enter, count: (values) => void Object.assign(counts, values) }),
  ).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        completed = true;
      }),
    ),
    Effect.ensuring(
      Effect.suspend(() => {
        const totalMs = Math.round(now() - startedAt);
        if (totalMs < SLOW_MS) return Effect.void;
        const lastPhase = phase;
        enter(phase);
        return Effect.logWarning("Slow session lookup", {
          operation,
          completed,
          phase: lastPhase,
          phasesMs,
          totalMs,
          ...counts,
        });
      }),
    ),
  );
});
