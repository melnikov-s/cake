import { Schema } from "effect";
import { SafeError } from "../../utils/safe-error";

/** Why a trace was saved. */
export const TraceReason = Schema.Literals(["failed", "slow", "stuck", "logged-error", "resource"]);
export type TraceReason = typeof TraceReason.Type;

export const OperationOutcome = Schema.Literals(["ok", "failed", "interrupted", "running"]);
export type OperationOutcome = typeof OperationOutcome.Type;

export const SafeFields = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
);
export interface SafeFields extends Schema.Schema.Type<typeof SafeFields> {}

/** One operation of a trace. Times are milliseconds after the trace's first operation. */
export const TraceOperation = Schema.Struct({
  id: Schema.Number,
  parent: Schema.optionalKey(Schema.Number),
  name: Schema.String,
  startMs: Schema.Number,
  ms: Schema.Number,
  outcome: OperationOutcome,
  fields: Schema.optionalKey(SafeFields),
  error: Schema.optionalKey(SafeError),
});
export interface TraceOperation extends Schema.Schema.Type<typeof TraceOperation> {}

/** What the operations of one name took themselves, without the operations inside them. */
export const OwnTime = Schema.Struct({
  name: Schema.String,
  count: Schema.Number,
  ownMs: Schema.Number,
  longestMs: Schema.Number,
});
export interface OwnTime extends Schema.Schema.Type<typeof OwnTime> {}

/** Another entry point that ran during the traced one. */
export const TraceNeighbour = Schema.Struct({
  trace: Schema.String,
  name: Schema.String,
  startMs: Schema.Number,
  ms: Schema.Number,
  outcome: OperationOutcome,
});
export interface TraceNeighbour extends Schema.Schema.Type<typeof TraceNeighbour> {}

export const SavedTrace = Schema.Struct({
  version: Schema.Literal(1),
  /** Names the file, and is what the diagnostics command calls a trace. */
  id: Schema.String,
  at: Schema.String,
  reason: TraceReason,
  /** Shared with the window's action, its requests and the log. */
  trace: Schema.String,
  /** The operation that failed or was slow. */
  operation: Schema.String,
  ms: Schema.Number,
  /** What this operation usually takes, when it was slow. */
  usualMs: Schema.optionalKey(Schema.Number),
  error: Schema.optionalKey(SafeError),
  /** The innermost operation the failure came from. */
  origin: Schema.optionalKey(Schema.String),
  fields: Schema.optionalKey(SafeFields),
  /** The same problem again since the last saved trace, and not saved. */
  repeats: Schema.optionalKey(Schema.Number),
  operations: Schema.Array(TraceOperation),
  /** Operations of this trace that were left out for size. */
  omitted: Schema.optionalKey(Schema.Number),
  /** Over every operation of the trace, also those left out. */
  ownTime: Schema.Array(OwnTime),
  alongside: Schema.Array(TraceNeighbour),
});
export interface SavedTrace extends Schema.Schema.Type<typeof SavedTrace> {}
