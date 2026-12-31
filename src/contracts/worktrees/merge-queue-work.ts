import { Schema } from "effect";

/**
 * What a session does for the merge queue. The queue's lists go by this role, whoever gave it.
 * `rework`: its own work was sent back with a correction. `rebase`: its own work came back because
 * Git could not replay it, which is no work for the queue. `repair-target`: the target branch
 * fails its check. `repair-batch`: something else stopped a batch.
 */
const MergeQueueRole = Schema.Literals(["rework", "rebase", "repair-target", "repair-batch"]);

/** A command that Cake runs for the agent of a batch, which gets the result as its next message. */
export const MergeAgentRun = Schema.Struct({
  /** The ID that `worktrees.runMergeCommand` returned. */
  id: Schema.String,
  command: Schema.String,
  targetBranch: Schema.String,
  /** The sessions of the batch that it runs with. Empty: the target alone. */
  sessionIds: Schema.Array(Schema.String),
  /** What of the failed check it runs again, if Cake can tell. */
  repeats: Schema.optionalKey(Schema.Literals(["failed-tests", "failed-step"])),
  startedAt: Schema.Number,
});
export interface MergeAgentRun extends Schema.Schema.Type<typeof MergeAgentRun> {}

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
  /** Only for the agent of the running batch: what it waits for now. */
  run: Schema.optionalKey(MergeAgentRun),
  /** Only for that agent: since when nothing runs in its session or for it, and nothing is due that
   * would wake it, although the batch waits for it. */
  idleSince: Schema.optionalKey(Schema.Number),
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
