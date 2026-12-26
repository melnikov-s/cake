import { Cause, Clock, Duration, Effect, Exit, Result } from "effect";
import type { CakeSessionHandle } from "../../services/integrations/CakeSessionRuntimes";

/**
 * How long one runtime call (acquire, receipt, submit, publish) may take while a person waits
 * for a delivery. Pi admission normally answers in milliseconds; a call this slow is stuck, and
 * failing it releases the delivery lock with a visible error instead of hanging every send.
 */
export const DELIVERY_RUNTIME_TIMEOUT = Duration.seconds(30);
/**
 * How long a send may take while an agent's program starts. Claude Code and Antigravity give up by
 * themselves before this, and say why. It ends a send to an integration that never gives up.
 */
export const AGENT_START_TIMEOUT = Duration.seconds(150);

/** What a send was waiting for when its time was up. */
export interface SendWait {
  readonly seconds: number;
  /** In plain words, after "it waited for". */
  readonly step: string;
  readonly stepSeconds?: number;
}
const inSeconds = (milliseconds: number) => Math.round(milliseconds / 1_000);

/**
 * Limits a hand-over to an agent. Past the ordinary deadline it goes on only while the agent's
 * program starts. When time is up the send is canceled first, and `onExpired` then decides.
 */
export const withSendDeadline = Effect.fn("Delivery.withSendDeadline")(function* <A, E, R, E2, R2>(
  handle: Pick<CakeSessionHandle, "sendStep">,
  target: { readonly sessionId: string; readonly turnId?: string | undefined },
  send: Effect.Effect<A, E, R>,
  onExpired: (wait: SendWait) => Effect.Effect<A, E2, R2>,
) {
  const began = yield* Clock.currentTimeMillis;
  const expired = Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(DELIVERY_RUNTIME_TIMEOUT);
      const now = yield* Clock.currentTimeMillis;
      const step = handle.sendStep?.();
      const wait: SendWait = {
        seconds: inSeconds(now - began),
        step: step?.name ?? "the agent to accept it",
        ...(step ? { stepSeconds: inSeconds(now - step.since) } : null),
      };
      if (!step?.startsAgent || now - began >= Duration.toMillis(AGENT_START_TIMEOUT)) return wait;
      yield* Effect.logWarning("A message is waiting for its agent", { ...target, ...wait });
    }
  });
  const timed = send.pipe(
    Effect.onExit((exit) =>
      Effect.gen(function* () {
        const elapsed = (yield* Clock.currentTimeMillis) - began;
        if (elapsed < Duration.toMillis(DELIVERY_RUNTIME_TIMEOUT)) return;
        if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return;
        yield* Effect.logWarning("A slow send ended", {
          ...target,
          seconds: inSeconds(elapsed),
          sent: Exit.isSuccess(exit),
        });
      }),
    ),
  );
  const result = yield* Effect.raceFirst(
    timed.pipe(Effect.map(Result.succeed)),
    expired.pipe(Effect.map(Result.fail)),
  );
  return Result.isSuccess(result) ? result.success : yield* onExpired(result.failure);
});

/** Fails a stuck runtime call with the caller's own error instead of waiting forever. */
export const withDeliveryDeadline =
  <E2>(onTimeout: () => E2) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | E2, R> =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: DELIVERY_RUNTIME_TIMEOUT,
        orElse: () => Effect.fail(onTimeout()),
      }),
    );
