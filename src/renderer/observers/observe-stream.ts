import { Effect, Schedule, Stream } from "effect";
import { CakeIpcClient, type CakeIpcClientService } from "../../ipc/client/CakeIpcClient";

const retrySchedule = Schedule.min([
  Schedule.exponential("250 millis"),
  Schedule.spaced("1 second"),
]);

export type StreamFailureAction = "retry" | "stop";

export interface StreamOptions<Value> {
  /**
   * Whether this value shows that the source works again, so that the next failure starts with a
   * short wait. Without this, every value does.
   */
  readonly recovered?: (value: Value) => boolean;
  readonly classifyFailure?: (error: unknown) => StreamFailureAction;
  readonly onStopped?: (error: unknown) => void;
  readonly reportFailure: (error: unknown) => void;
}

export type ExecuteRendererEffect = <Success, Failure>(
  effect: Effect.Effect<Success, Failure, CakeIpcClient>,
  signal?: AbortSignal,
) => Promise<Success>;

/** Runs one independently cancellable, retrying renderer RPC Stream. */
export const observeStream = <Value, Failure>(
  execute: ExecuteRendererEffect,
  source: (client: CakeIpcClientService) => Stream.Stream<Value, Failure>,
  consume: (value: Value) => void,
  options: StreamOptions<Value>,
) => {
  const controller = new AbortController();
  let reported: string | undefined;
  // A retry can fail for another reason, such as a refusal after a lost connection.
  const reportOnce = (error: unknown) => {
    const failure = String(error);
    if (reported === failure) return;
    reported = failure;
    options.reportFailure(error);
  };
  const schedule = retrySchedule.pipe(
    Schedule.setInputType<Failure>(),
    Schedule.while(({ input }) => (options.classifyFailure?.(input) ?? "retry") === "retry"),
  );
  const attempt = Effect.suspend(() => {
    let recovered = false;
    return Effect.flatMap(CakeIpcClient, (client) =>
      source(client).pipe(
        Stream.runForEach((value) =>
          Effect.sync(() => {
            recovered ||= options.recovered?.(value) ?? true;
            consume(value);
            reported = undefined;
          }),
        ),
      ),
    ).pipe(
      Effect.catch((error) =>
        Effect.sync(() => reportOnce(error)).pipe(
          Effect.andThen(
            (options.classifyFailure?.(error) ?? "retry") === "stop" || !recovered
              ? Effect.fail(error)
              : Effect.void,
          ),
        ),
      ),
    );
  });
  const run = attempt.pipe(
    Effect.retry(schedule),
    Effect.andThen(Effect.sleep("250 millis")),
    Effect.repeat(Schedule.forever),
    Effect.asVoid,
  );

  void execute(run, controller.signal).catch((error: unknown) => {
    if (!controller.signal.aborted) {
      reportOnce(error);
      options.onStopped?.(error);
    }
  });
  return () => controller.abort();
};
