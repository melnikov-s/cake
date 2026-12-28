import { Schema } from "effect";

/**
 * What a session does for the merge queue. The queue's lists go by this role, whoever gave it.
 * `rework`: its own work came back. `repair-target`: the target branch fails its check.
 * `repair-batch`: something else stopped a batch.
 */
export const MergeQueueRole = Schema.Literals(["rework", "repair-target", "repair-batch"]);
export type MergeQueueRole = typeof MergeQueueRole.Type;

export const MergeQueueWorker = Schema.Struct({
  sessionId: Schema.String,
  projectPath: Schema.String,
  role: MergeQueueRole,
  /** A few words, only from what the queue found or was told. */
  task: Schema.String,
  since: Schema.Number,
  /** What the user or an agent wrote when they decided this. */
  note: Schema.optionalKey(Schema.String),
  /** The check whose failure this is about. */
  checkId: Schema.optionalKey(Schema.String),
});
export interface MergeQueueWorker extends Schema.Schema.Type<typeof MergeQueueWorker> {}

/** Why finished work went back to its session, kept with the declaration that it ended. */
export const MergeReturn = Schema.Struct({
  at: Schema.Number,
  by: Schema.Literals(["cake", "user", "agent"]),
  task: MergeQueueWorker.fields.task,
  note: MergeQueueWorker.fields.note,
  checkId: MergeQueueWorker.fields.checkId,
});
export interface MergeReturn extends Schema.Schema.Type<typeof MergeReturn> {}

/** One project's sessions around its merge queue that do not wait in it. */
export const MergeQueueWork = Schema.Struct({
  projectPath: Schema.String,
  /** Delegated sessions at work. They join when they finish. */
  unfinished: Schema.Array(Schema.String),
  workers: Schema.Array(MergeQueueWorker),
  /** Work that left the queue and that nobody repairs. */
  abandoned: Schema.Array(Schema.Struct({ sessionId: Schema.String, problem: Schema.String })),
});
export interface MergeQueueWork extends Schema.Schema.Type<typeof MergeQueueWork> {}
