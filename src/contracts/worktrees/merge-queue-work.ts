import { Schema } from "effect";

/**
 * What a session does for the merge queue. The queue's lists go by this role, whoever gave it.
 * `rework`: its own work was sent back with a correction. `rebase`: its own work came back because
 * Git could not replay it, which is no work for the queue. `repair-target`: the target branch
 * fails its check. `repair-batch`: something else stopped a batch.
 */
const MergeQueueRole = Schema.Literals(["rework", "rebase", "repair-target", "repair-batch"]);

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
  /** `cake` only if Git could not replay the work. A failed check goes to an agent, who decides. */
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
