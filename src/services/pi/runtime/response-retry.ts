import {
  createAssistantMessageEventStream,
  isRetryableAssistantError,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

type StreamFunction = AgentSession["agent"]["streamFunction"];

const RESPONSE_RETRY_DELAYS_MS = [
  1_000, 3_000, 10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000,
] as const;
const RESPONSE_RETRY_MAX_ELAPSED_MS = 24 * 60 * 60 * 1_000;

export interface ResponseRetryNotice {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  errorMessage: string;
}

interface ResponseRetryOptions {
  enabled(): boolean;
  onRetry(notice: ResponseRetryNotice): void;
  onFinished(): void;
  /** Hears every answer of a provider before the session does, also one that is tried again. */
  onAnswer?(message: AssistantMessage): void;
  delaysMs?: readonly number[];
  maxElapsedMs?: number;
}

function retryPlan(delaysMs: readonly number[], maxElapsedMs: number) {
  const usableDelays = delaysMs.filter((delay) => Number.isFinite(delay) && delay >= 0);
  if (usableDelays.length === 0 || maxElapsedMs <= 0)
    return { delaysMs: usableDelays, maxAttempts: 0 };

  let elapsedMs = 0;
  let maxAttempts = 0;
  for (const delayMs of usableDelays) {
    if (elapsedMs + delayMs > maxElapsedMs) return { delaysMs: usableDelays, maxAttempts };
    elapsedMs += delayMs;
    maxAttempts += 1;
  }
  const repeatedDelayMs = usableDelays.at(-1)!;
  if (repeatedDelayMs > 0) maxAttempts += Math.floor((maxElapsedMs - elapsedMs) / repeatedDelayMs);
  return { delaysMs: usableDelays, maxAttempts };
}

/** Supply Pi's transient-error vocabulary without claiming an unknown HTTP status. */
function normalizeUpstreamError(message: AssistantMessage): AssistantMessage {
  if (
    message.stopReason !== "error" ||
    message.errorMessage?.trim().toLowerCase() !== "no healthy upstream"
  )
    return message;
  return {
    ...message,
    errorMessage: `Service unavailable: ${message.errorMessage}`,
  };
}

function isRateLimit(message: AssistantMessage) {
  return (
    isRetryableAssistantError(message) &&
    /(?:429|rate.?limit|too many requests)/i.test(message.errorMessage ?? "")
  );
}

function isEmptyRateLimit(message: AssistantMessage, meaningfulOutput: boolean) {
  return !meaningfulOutput && message.content.length === 0 && isRateLimit(message);
}

function isEmptySuccessfulResponse(message: AssistantMessage, meaningfulOutput: boolean) {
  return (
    !meaningfulOutput &&
    message.stopReason === "stop" &&
    !message.errorMessage &&
    message.content.length === 0
  );
}

function nonReplayableRateLimitMessage(message: AssistantMessage): AssistantMessage {
  return {
    ...message,
    stopReason: "error",
    errorMessage:
      "Provider throttling occurred after response output began. Cake stopped to avoid replaying work.",
  };
}

function abortedMessage(message: AssistantMessage): AssistantMessage {
  return {
    ...message,
    content: [],
    stopReason: "aborted",
    errorMessage: "Request aborted",
  };
}

function exhaustedMessage(
  message: AssistantMessage,
  attempts: number,
  reason: "rate-limit" | "empty-response",
): AssistantMessage {
  const label = reason === "rate-limit" ? "provider-throttling" : "empty-response";
  return {
    ...message,
    content: [],
    stopReason: "error",
    errorMessage: `Automatic ${label} retries stopped after the retry window (${attempts} ${attempts === 1 ? "retry" : "retries"}).`,
  };
}

export class ResponseRetryController {
  private readonly waits = new Set<AbortController>();
  private readonly options: ResponseRetryOptions;
  private readonly plan: ReturnType<typeof retryPlan>;
  private readonly maxElapsedMs: number;

  constructor(options: ResponseRetryOptions) {
    this.options = options;
    this.maxElapsedMs = options.maxElapsedMs ?? RESPONSE_RETRY_MAX_ELAPSED_MS;
    this.plan = retryPlan(options.delaysMs ?? RESPONSE_RETRY_DELAYS_MS, this.maxElapsedMs);
  }

  wrap(baseStream: StreamFunction): StreamFunction {
    return (model, context, streamOptions) => {
      const output = createAssistantMessageEventStream();
      void this.forwardWithRetries(baseStream, model, context, streamOptions, output);
      return output;
    };
  }

  cancel() {
    for (const controller of this.waits) controller.abort();
    this.waits.clear();
  }

  private async forwardWithRetries(
    baseStream: StreamFunction,
    model: Parameters<StreamFunction>[0],
    context: Parameters<StreamFunction>[1],
    streamOptions: Parameters<StreamFunction>[2],
    output: ReturnType<typeof createAssistantMessageEventStream>,
  ) {
    const startedAt = Date.now();
    let retries = 0;
    let forwardedStart = false;
    let meaningfulOutput = false;
    const finish = () => {
      if (retries > 0) this.options.onFinished();
    };

    while (true) {
      const source = await baseStream(model, context, streamOptions);
      let shouldRetry = false;

      for await (const sourceEvent of source) {
        // Normalize at the public stream boundary even when Cake's own retries are off.
        // Pi alone owns retries for upstream failures.
        const event =
          sourceEvent.type === "error"
            ? { ...sourceEvent, error: normalizeUpstreamError(sourceEvent.error) }
            : sourceEvent;
        if (event.type === "done") this.options.onAnswer?.(event.message);
        if (event.type === "error") this.options.onAnswer?.(event.error);
        if (event.type === "start") {
          if (!forwardedStart) {
            output.push(event);
            forwardedStart = true;
          }
          continue;
        }
        if (event.type === "done") {
          if (
            !this.options.enabled() ||
            !isEmptySuccessfulResponse(event.message, meaningfulOutput)
          ) {
            output.push(event);
            finish();
            return;
          }

          const nextAttempt = retries + 1;
          const delayMs = this.plan.delaysMs[Math.min(retries, this.plan.delaysMs.length - 1)];
          if (
            delayMs === undefined ||
            nextAttempt > this.plan.maxAttempts ||
            Date.now() + delayMs > startedAt + this.maxElapsedMs
          ) {
            const exhausted = exhaustedMessage(event.message, retries, "empty-response");
            output.push({ type: "error", reason: "error", error: exhausted });
            finish();
            return;
          }

          retries = nextAttempt;
          this.options.onRetry({
            attempt: retries,
            maxAttempts: this.plan.maxAttempts,
            delayMs,
            errorMessage: "The provider returned an empty response.",
          });
          shouldRetry = await this.wait(delayMs, streamOptions?.signal);
          if (!shouldRetry) {
            const stopped = streamOptions?.signal?.aborted
              ? abortedMessage(event.message)
              : event.message;
            output.push(
              stopped.stopReason === "aborted"
                ? { type: "error", reason: "aborted", error: stopped }
                : { type: "done", reason: "stop", message: stopped },
            );
            finish();
            return;
          }
          break;
        }
        if (event.type !== "error") {
          meaningfulOutput = true;
          output.push(event);
          continue;
        }

        if (!this.options.enabled()) {
          output.push(event);
          finish();
          return;
        }
        if (isRateLimit(event.error) && !isEmptyRateLimit(event.error, meaningfulOutput)) {
          output.push({
            type: "error",
            reason: "error",
            error: nonReplayableRateLimitMessage(event.error),
          });
          finish();
          return;
        }
        if (!isEmptyRateLimit(event.error, meaningfulOutput)) {
          output.push(event);
          finish();
          return;
        }

        const nextAttempt = retries + 1;
        const delayMs = this.plan.delaysMs[Math.min(retries, this.plan.delaysMs.length - 1)];
        if (
          delayMs === undefined ||
          nextAttempt > this.plan.maxAttempts ||
          Date.now() + delayMs > startedAt + this.maxElapsedMs
        ) {
          output.push({
            type: "error",
            reason: "error",
            error: exhaustedMessage(event.error, retries, "rate-limit"),
          });
          finish();
          return;
        }

        retries = nextAttempt;
        this.options.onRetry({
          attempt: retries,
          maxAttempts: this.plan.maxAttempts,
          delayMs,
          errorMessage: event.error.errorMessage ?? "Provider rate limit",
        });
        shouldRetry = await this.wait(delayMs, streamOptions?.signal);
        if (!shouldRetry) {
          const stopped = streamOptions?.signal?.aborted
            ? abortedMessage(event.error)
            : event.error;
          output.push({
            type: "error",
            reason: stopped.stopReason === "aborted" ? "aborted" : "error",
            error: stopped,
          });
          finish();
          return;
        }
        break;
      }

      if (!shouldRetry) {
        const final = normalizeUpstreamError(await source.result());
        if (final.stopReason === "error" || final.stopReason === "aborted")
          output.push({ type: "error", reason: final.stopReason, error: final });
        else if (
          final.stopReason === "stop" ||
          final.stopReason === "length" ||
          final.stopReason === "toolUse" ||
          final.stopReason === "deferred"
        )
          output.push({ type: "done", reason: final.stopReason, message: final });
        else
          output.push({
            type: "error",
            reason: "error",
            error: { ...final, stopReason: "error", errorMessage: "Provider stream ended early" },
          });
        finish();
        return;
      }
    }
  }

  private wait(delayMs: number, signal?: AbortSignal) {
    const controller = new AbortController();
    this.waits.add(controller);
    return new Promise<boolean>((resolve) => {
      const finish = (completed: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        controller.signal.removeEventListener("abort", abort);
        this.waits.delete(controller);
        resolve(completed);
      };
      const abort = () => finish(false);
      const timer = setTimeout(() => finish(true), delayMs);
      signal?.addEventListener("abort", abort, { once: true });
      controller.signal.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) finish(false);
    });
  }
}
