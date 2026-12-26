import { Clock, Effect } from "effect";

/** What a message on its way to the agent waits for now. */
export interface SendStep {
  /** In plain words, after "Cake waited for". */
  readonly name: string;
  readonly since: number;
  /** An agent's program starts or is asked for its models, which can take longer than a call. */
  readonly startsAgent: boolean;
}

export function trackSendStep() {
  let current: SendStep | undefined;
  return {
    current: () => current,
    during: <A, E, R>(
      { name, startsAgent }: Omit<SendStep, "since">,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.flatMap(Clock.currentTimeMillis, (since) => {
        const step = { name, since, startsAgent };
        current = step;
        return effect.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (current === step) current = undefined;
            }),
          ),
        );
      }),
  };
}
