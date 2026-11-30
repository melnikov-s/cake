import { Schema } from "effect";
import { CompletionFailureCategory } from "../pi/model-data";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const positive = Schema.Int.check(Schema.isGreaterThan(0));

/** Why a summary is missing or excerpt-only. `completion-skipped`: history from before tool
 * indexing kept as excerpts without a model call. `unrecorded`: an old excerpt written before
 * Cake recorded failure details. */
export const MemoryStatusReason = Schema.Union([
  CompletionFailureCategory,
  Schema.Literals(["completion-skipped", "missing-original", "degraded-source", "unrecorded"]),
]);
export type MemoryStatusReason = Schema.Schema.Type<typeof MemoryStatusReason>;

/**
 * When Cake will try a summary again:
 * - fix-all: never retried automatically; the user's Fix all rebuilds it (a Cake-caused failure);
 * - with-sources: a merged excerpt only because a summary below it is; rebuilt with them;
 * - never: not retried automatically and outside Fix all's causes;
 * - impossible: the original is gone;
 * - manual: the chat is paused until the user chooses Retry;
 * - next-pass: the next memory pass, which runs after the next completed reply;
 * - running: the memory pass running now.
 */
export const MemoryRetry = Schema.Literals([
  "fix-all",
  "with-sources",
  "never",
  "impossible",
  "manual",
  "next-pass",
  "running",
]);
export type MemoryRetry = Schema.Schema.Type<typeof MemoryRetry>;

export const MemoryNodeState = Schema.Literals(["healthy", "pending", "failed", "degraded"]);
export type MemoryNodeState = Schema.Schema.Type<typeof MemoryNodeState>;

/** One summary's persisted outcome. `error` is the provider's raw message, shown only to the user. */
export const MemoryNodeStatus = Schema.Struct({
  state: MemoryNodeState,
  reason: Schema.optionalKey(MemoryStatusReason),
  error: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  attempts: Schema.optionalKey(count),
  /** Epoch milliseconds of the last attempt, when recorded. */
  at: Schema.optionalKey(Schema.Number),
  retry: Schema.optionalKey(MemoryRetry),
});
export interface MemoryNodeStatus extends Schema.Schema.Type<typeof MemoryNodeStatus> {}

/** Adjacent problem summaries with the same outcome, in history order. Leaf ranges `id`/`n`
 * address the first node; original entry ids bound the whole run. */
export const MemoryStatusRun = Schema.Struct({
  ...MemoryNodeStatus.fields,
  state: Schema.Literals(["pending", "failed", "degraded", "uncovered"]),
  /** First summary in the run, for jumping to it; absent for never-indexed originals. */
  id: Schema.optionalKey(count),
  n: Schema.optionalKey(positive),
  /** Summaries in the run (0 for never-indexed originals). */
  nodes: count,
  /** Originals the run covers. */
  originals: count,
  fromEntryId: Schema.optionalKey(count),
  throughEntryId: Schema.optionalKey(count),
});
export interface MemoryStatusRun extends Schema.Schema.Type<typeof MemoryStatusRun> {}

const levels = Schema.Struct({ firstLevel: count, merged: count });

export const CakeChatMemoryStatus = Schema.Struct({
  /** Every original message is in exactly one of these. */
  originals: Schema.Struct({
    healthy: count,
    degraded: count,
    pending: count,
    failed: count,
    uncovered: count,
    /** The scan for never-indexed originals stopped early; `uncovered` is a lower bound. */
    uncoveredCapped: Schema.optionalKey(Schema.Boolean),
  }),
  nodes: Schema.Struct({
    healthy: levels,
    /** `dependent`: merged summaries degraded only because a source below them is.
     * `fixable`: excerpts whose own failure Fix all covers (its preview's `broken`). */
    degraded: Schema.Struct({ ...levels.fields, dependent: count, fixable: count }),
    pending: levels,
    failed: levels,
  }),
  /** Root-cause failures by category; dependents are excluded. */
  failures: Schema.Array(Schema.Struct({ reason: MemoryStatusReason, count: positive })),
  runs: Schema.Array(MemoryStatusRun),
  omittedRuns: count,
  /** Status of each line in the active memory head, keyed by `id+n`. */
  head: Schema.Record(Schema.String, MemoryNodeStatus),
  /** True while the chat is paused on a failed summary. */
  paused: Schema.Boolean,
  checkedAt: Schema.Number,
});
export interface CakeChatMemoryStatus extends Schema.Schema.Type<typeof CakeChatMemoryStatus> {}
export const decodeCakeChatMemoryStatus = Schema.decodeUnknownSync(CakeChatMemoryStatus);

/** Live, in-memory progress of the running memory pass; never persisted. */
export const CakeChatMemoryProgress = Schema.Struct({
  active: Schema.Array(
    Schema.Struct({
      id: count,
      n: positive,
      fromEntryId: Schema.optionalKey(count),
      throughEntryId: Schema.optionalKey(count),
      model: Schema.optionalKey(Schema.String),
      startedAt: Schema.Number,
    }),
  ),
  queued: Schema.Array(Schema.Struct({ id: count, n: positive })),
  /** Summaries in this pass not yet built, including active and queued ones. */
  remaining: count,
});
export interface CakeChatMemoryProgress extends Schema.Schema.Type<typeof CakeChatMemoryProgress> {}

/** When a summary in this state is tried again, given whether the chat is paused, a memory
 * pass is running now and (for excerpts) whether Fix all covers its own failure. */
export function memoryRetry(
  state: MemoryNodeState | "uncovered",
  reason: MemoryStatusReason | undefined,
  live: { readonly paused: boolean; readonly running: boolean },
  fixable = false,
): MemoryRetry | undefined {
  if (state === "healthy") return undefined;
  if (state === "degraded") {
    if (reason === "missing-original") return "impossible";
    if (reason === "degraded-source") return "with-sources";
    return fixable ? "fix-all" : "never";
  }
  if (live.paused) return "manual";
  return state === "pending" && live.running ? "running" : "next-pass";
}

/** A persisted excerpt's status. Old excerpts carry no recorded reason. */
export function degradedNodeStatus(
  degraded: Omit<MemoryNodeStatus, "state" | "retry" | "reason"> & {
    readonly reason: MemoryStatusReason;
  } = { reason: "unrecorded" },
  n = 1,
  fixable = false,
): MemoryNodeStatus {
  const reason =
    degraded.reason === "unrecorded" && n > 1 ? ("degraded-source" as const) : degraded.reason;
  return {
    ...degraded,
    state: "degraded",
    reason,
    retry: memoryRetry("degraded", reason, { paused: false, running: false }, fixable)!,
  };
}
