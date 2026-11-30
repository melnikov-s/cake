import { Schema } from "effect";
import { CompletionFailureCategory } from "../pi/model-data";

/** Calls one summary gets before a retryable failure (transient, empty or tool call) is
 * reported. Shared so the banner and notice can state how many attempts were made. */
export const MEMORY_SUMMARY_ATTEMPTS = 3;

/** Only structured, safe failure information crosses into the chat projection. */
export const CakeChatMemoryBlocker = Schema.Struct({
  reason: CompletionFailureCategory,
  model: Schema.optionalKey(Schema.String),
  id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  n: Schema.Int.check(Schema.isGreaterThan(0)),
  /** Short excerpt of the provider's raw message, for the user and the log. Never sent to
   * a model or into reports. */
  error: Schema.optionalKey(Schema.String),
});
export interface CakeChatMemoryBlocker extends Schema.Schema.Type<typeof CakeChatMemoryBlocker> {}

const tokens = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * What can still make the next turn fit once summaries have failed at the limit:
 * - prune: stripping tool calls/results alone fits;
 * - prune-drop: prune, then drop the oldest dialogue from the active context;
 * - system-too-large / message-too-large: nothing Cake can trim helps.
 */
export const CakeChatContextRecovery = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("prune"), afterTokens: tokens }),
  Schema.Struct({ kind: Schema.Literal("prune-drop"), afterTokens: tokens }),
  Schema.Struct({ kind: Schema.Literal("system-too-large"), systemTokens: tokens }),
  Schema.Struct({ kind: Schema.Literal("message-too-large"), messageTokens: tokens }),
]);
export type CakeChatContextRecovery = Schema.Schema.Type<typeof CakeChatContextRecovery>;

/** The chat pauses only when the next turn cannot fit and summaries failed to make room. */
export const CakeChatMemoryPause = Schema.Struct({
  failure: CakeChatMemoryBlocker,
  /** Absent when the chat's model is unavailable, so the limit cannot be measured. */
  fit: Schema.optionalKey(
    Schema.Struct({
      totalTokens: tokens,
      limitTokens: Schema.Int.check(Schema.isGreaterThan(0)),
      recovery: CakeChatContextRecovery,
    }),
  ),
});
export interface CakeChatMemoryPause extends Schema.Schema.Type<typeof CakeChatMemoryPause> {}

export const cakeChatMemoryBlockedMessage =
  "Chat is paused: the context is full and memory summaries are failing. Retry summarization or trim the context before sending another message.";

const tokenCount = (tokens: number) => `about ${tokens.toLocaleString("en-US")} tokens`;
const limitText = (limit: number) =>
  `this chat’s ${limit.toLocaleString("en-US")}-token context limit`;
/** A true dead end: summaries and trimming cannot shrink the system prompt. */
export const systemTooLargeMessage = (systemTokens: number, limit: number) =>
  `The system prompt (instructions and tools) alone is ${tokenCount(systemTokens)}, over ${limitText(limit)}. Raise the Cake Chat context limit or choose a model with a larger context window.`;
/** A true dead end: summaries and trimming never shorten the newest message. */
export const messageTooLargeMessage = (messageTokens: number, limit: number) =>
  `Your latest message alone is ${tokenCount(messageTokens)}; with the system prompt it exceeds ${limitText(limit)}. Shorten it, or raise the Cake Chat context limit.`;
