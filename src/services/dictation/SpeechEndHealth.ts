import { Clock, Context, Effect, Layer, Ref } from "effect";
import type { SpeechEndProblem, SpeechEndStatus } from "../../contracts/dictation/speech-end";

const FAILURES_BEFORE_PAUSE = 3;
const PAUSE_MS = 60_000;

interface Health {
  /** The model that failed. Another one starts afresh. */
  readonly model: string;
  readonly failures: number;
  readonly problem?: SpeechEndProblem;
  readonly pausedUntil?: number;
  readonly episode: number;
}

/**
 * Whether the end-of-speech model works, for all windows. After repeated failures it isn't asked
 * for a minute; then one pause tries it again. Nothing is saved.
 */
export class SpeechEndHealth extends Context.Service<
  SpeechEndHealth,
  {
    readonly status: (model: string) => Effect.Effect<SpeechEndStatus>;
    /** The problem, while the model is not to be asked. */
    readonly resting: (model: string) => Effect.Effect<SpeechEndProblem | undefined>;
    readonly worked: (model: string) => Effect.Effect<void>;
    readonly failed: (model: string, problem: SpeechEndProblem) => Effect.Effect<void>;
  }
>()("cake/services/dictation/SpeechEndHealth") {
  static readonly layer = Layer.effect(
    SpeechEndHealth,
    Effect.gen(function* () {
      const health = yield* Ref.make<Health>({ model: "", failures: 0, episode: 0 });
      const of = (current: Health, model: string): Health =>
        current.model === model ? current : { model, failures: 0, episode: current.episode };
      const read = (model: string) => Ref.get(health).pipe(Effect.map((all) => of(all, model)));
      return SpeechEndHealth.of({
        status: (model) =>
          read(model).pipe(
            Effect.map(({ pausedUntil, problem, episode }) => ({
              paused: pausedUntil === undefined ? null : (problem ?? "failed"),
              episode,
            })),
          ),
        resting: Effect.fnUntraced(function* (model: string) {
          const { pausedUntil, problem } = yield* read(model);
          const now = yield* Clock.currentTimeMillis;
          return pausedUntil !== undefined && now < pausedUntil ? problem : undefined;
        }),
        worked: (model) => Ref.update(health, ({ episode }) => ({ model, failures: 0, episode })),
        failed: Effect.fnUntraced(function* (model: string, problem: SpeechEndProblem) {
          const now = yield* Clock.currentTimeMillis;
          yield* Ref.update(health, (all) => {
            const current = of(all, model);
            const failures = current.failures + 1;
            if (failures < FAILURES_BEFORE_PAUSE) return { ...current, failures, problem };
            return {
              ...current,
              failures,
              problem,
              pausedUntil: now + PAUSE_MS,
              episode: current.pausedUntil === undefined ? now : current.episode,
            };
          });
        }),
      });
    }),
  );
}
