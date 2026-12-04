import { Schema } from "effect";

/**
 * "Fix all" in the Context dialog: rebuild summaries that failed because of a Cake bug.
 * Nothing heals automatically. One request type, one result type:
 * - preview: how many summaries are broken and how many rebuilds a fix needs; starts nothing.
 * - start: rebuild newest history first in the background. Live chat turns and normal
 *   summarization pause it, never the reverse. Progress also arrives with the chat's context
 *   status (`CakeChatContextStatus.memoryHeal`). A restart ends the run; start again to resume
 *   (finished rebuilds are kept).
 * - cancel: stop now; finished rebuilds are kept.
 */
export const MEMORY_HEAL_DEFAULT_CONCURRENCY = 4;
export const MEMORY_HEAL_MAX_CONCURRENCY = 16;

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const CakeChatMemoryHealRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("preview") }),
  Schema.Struct({
    action: Schema.Literal("start"),
    /** Requested parallelism (default 4). The backend clamps it to the maximum. */
    concurrency: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
  Schema.Struct({ action: Schema.Literal("cancel") }),
]);
export type CakeChatMemoryHealRequest = Schema.Schema.Type<typeof CakeChatMemoryHealRequest>;

const CakeChatMemoryHealPreview = Schema.Struct({
  /** Summaries whose own call failed for a Cake-caused reason (see `reasons`). */
  broken: count,
  /** Rebuilds a full fix needs: the broken summaries plus every merged summary above them
   * that is degraded only because of them. Each rebuild is at least one model call. */
  estimatedCalls: count,
});

/**
 * Live progress of the latest run in this app session.
 * - idle: not started since Cake opened this chat;
 * - running: rebuilding now; waiting: paused for a chat turn or normal summarization;
 * - done: nothing fixable is left; cancelled: stopped by the user;
 * - stopped: the summary model failed (`stoppedReason`, a failure category); start again later.
 */
export const CakeChatMemoryHealProgress = Schema.Struct({
  state: Schema.Literals(["idle", "running", "waiting", "done", "cancelled", "stopped"]),
  stoppedReason: Schema.optionalKey(Schema.String),
  /** Admission limit. In-flight rebuilds drain naturally if it is lowered. */
  concurrency: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(MEMORY_HEAL_MAX_CONCURRENCY),
  ),
  /** Rebuilds in flight now. */
  running: count,
  /** Rebuilt and valid / rebuilt but failed again (logged; not retried until a later Cake fix). */
  done: count,
  failed: count,
  /** Estimated rebuilds still owed. */
  remaining: count,
  /** Provider calls made by this run, retries included, and their mean wall time. */
  calls: count,
  averageCallMs: Schema.optionalKey(Schema.Number),
  tokens: Schema.Struct({ input: count, output: count, cacheRead: count, cacheWrite: count }),
  /** Provider-reported USD; 0 when the model has no pricing. */
  costUsd: Schema.Number,
  startedAt: Schema.optionalKey(Schema.Number),
  finishedAt: Schema.optionalKey(Schema.Number),
});
export interface CakeChatMemoryHealProgress extends Schema.Schema.Type<
  typeof CakeChatMemoryHealProgress
> {}

export const CakeChatMemoryHealResult = Schema.Struct({
  /** Present for preview. */
  preview: Schema.optionalKey(CakeChatMemoryHealPreview),
  progress: CakeChatMemoryHealProgress,
});
export interface CakeChatMemoryHealResult extends Schema.Schema.Type<
  typeof CakeChatMemoryHealResult
> {}
