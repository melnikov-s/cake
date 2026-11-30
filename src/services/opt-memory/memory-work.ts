import { Duration, Effect, Schedule, Schema } from "effect";
import { MEMORY_SUMMARY_ATTEMPTS } from "../../contracts/cake-chats/memory-blocker";
import {
  CompletionFailureCategory,
  PiModelCompletionError,
  UnauthenticatedPiModelError,
  UnknownPiModelError,
  UnavailablePiModelError,
  UnsupportedFastModeError,
  UnsupportedThinkingLevelError,
} from "../../contracts/pi/model-data";
import type { ProviderUsageObservation } from "../../contracts/pi/request-observation";

/** The reusable core has no SDK context. Wait for either an adapter request or
 * its lifecycle cancellation, removing the listener when the request settles. */
export async function abortableMemoryTask<A>(task: Promise<A>, signal: AbortSignal): Promise<A> {
  signal.throwIfAborted();
  const result = Promise.withResolvers<A>();
  const abort = () => result.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  task.then(result.resolve, result.reject);
  try {
    return await result.promise;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export const MemoryFailureReason = Schema.Union([
  CompletionFailureCategory,
  Schema.Literals(["completion-skipped", "missing-original", "degraded-source"]),
]);
export class MemorySummaryError extends Schema.TaggedError<MemorySummaryError>()(
  "MemorySummaryError",
  {
    reason: MemoryFailureReason,
    /** Short excerpt of the raw provider/resolution message, for logs and the stored
     * failure only. Never forwarded to reports or model-facing error text. */
    detail: Schema.optionalKey(Schema.String),
  },
) {}

/** Enough to tell one provider rejection from another without storing a response body. */
const MEMORY_ERROR_CHARS = 500;
/** Single-line, control-free and bounded: safe for a log line and a persisted node. */
const memoryErrorExcerpt = (message: string, limit = MEMORY_ERROR_CHARS) => {
  const line = message.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};
const detail = (error: unknown) => {
  const message = error instanceof Error ? memoryErrorExcerpt(error.message) : "";
  return message ? { detail: message } : {};
};

/** Classify by category and keep only a bounded message excerpt, never bodies or causes.
 * Unknown errors are not evidence of transience. Resolution/auth failures need user action. */
const classify = (error: unknown): MemorySummaryError => {
  if (error instanceof MemorySummaryError) return error;
  if (error instanceof UnauthenticatedPiModelError)
    return new MemorySummaryError({ reason: "authentication", ...detail(error) });
  if (
    error instanceof UnknownPiModelError ||
    error instanceof UnavailablePiModelError ||
    error instanceof UnsupportedFastModeError ||
    error instanceof UnsupportedThinkingLevelError
  )
    return new MemorySummaryError({ reason: "configuration", ...detail(error) });
  return new MemorySummaryError({
    reason:
      error instanceof PiModelCompletionError
        ? (error.category ?? "completion-failed")
        : "completion-failed",
    ...detail(error),
  });
};

/** Failures an identical call can fix. Pi's classifier marks provider transience (429, 5xx,
 * dropped connections, timeouts). Empty and tool-call replies are stochastic model output:
 * adaptive reasoning can spend the output budget before any text, and a model can emit a
 * tool call despite tool_choice none. Everything else is deterministic. */
const stochastic = new Set<MemorySummaryError["reason"]>(["empty-summary", "tool-output"]);
const retryable = (error: MemorySummaryError) =>
  error.reason === "transient" || stochastic.has(error.reason);

/** Idempotent completion only. MEMORY_SUMMARY_ATTEMPTS calls total, lifecycle-cancelled.
 * Transience backs off exponentially from 250ms; stochastic output is not load, so it
 * retries at once. Length correction is a separate bounded conversation in the tree. */
export const retryMemoryCompletion = Effect.fn("Memory.complete")(
  (operation: (signal: AbortSignal) => Promise<string>) =>
    Effect.tryPromise({
      try: (signal) => abortableMemoryTask(operation(signal), signal),
      catch: classify,
    }).pipe(
      Effect.retry(
        Schedule.exponential("250 millis").pipe(
          Schedule.upTo({ times: MEMORY_SUMMARY_ATTEMPTS - 1 }),
          Schedule.setInputType<MemorySummaryError>(),
          Schedule.while(({ input }) => retryable(input)),
          Schedule.modifyDelay(({ input, duration }) =>
            Effect.succeed(stochastic.has(input.reason) ? Duration.zero : duration),
          ),
        ),
      ),
    ),
);

/** Per-provider-call observation for accounting owners such as "Fix all". */
export interface MemoryWorkHooks {
  /** After every provider call, retries included, settled or not. */
  readonly afterCall?: (call: { latencyMs: number }) => void;
  readonly onUsage?: ProviderUsageObservation;
}

/** One serialized indexing/repair pass. A permanent model failure opens a local
 * circuit for the rest of this pass; it never spins across the historical backlog. */
export function memoryWork(signal: AbortSignal, hooks: MemoryWorkHooks = {}) {
  let calls = 0;
  let blocked: MemorySummaryError | undefined;
  const started = Date.now();
  return {
    signal,
    onUsage: hooks.onUsage,
    metrics: () => ({ calls, elapsedMs: Date.now() - started }),
    async complete(operation: (signal: AbortSignal) => Promise<string>) {
      signal.throwIfAborted();
      if (blocked) throw blocked;
      try {
        return await Effect.runPromise(
          retryMemoryCompletion(async (callSignal) => {
            calls += 1;
            const at = Date.now();
            try {
              return await operation(AbortSignal.any([signal, callSignal]));
            } finally {
              hooks.afterCall?.({ latencyMs: Date.now() - at });
            }
          }),
          { signal },
        );
      } catch (error) {
        signal.throwIfAborted();
        const failure = classify(error);
        // An invalid-request failure is Cake's own malformed input, not evidence that
        // the chosen model is unusable, so it never trips the model circuit.
        if (failure.reason === "configuration" || failure.reason === "authentication")
          blocked = failure;
        throw failure;
      }
    },
  };
}
export type MemoryWork = ReturnType<typeof memoryWork>;
