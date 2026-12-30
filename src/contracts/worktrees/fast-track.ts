import { Schema } from "effect";

/** A session whose finished work either goes through the merge queue or skips it. */
export const SessionFastTrack = Schema.Struct({
  sessionId: Schema.String,
  /** It merges as soon as it is ready, without the full check. */
  enabled: Schema.Boolean,
  /** It merges right now, so nobody can change that any more. */
  landing: Schema.optionalKey(Schema.Literal(true)),
});
export interface SessionFastTrack extends Schema.Schema.Type<typeof SessionFastTrack> {}

export const SetFastTrackInput = Schema.Struct({
  sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  enabled: Schema.Boolean,
  /** The user knows that finished work merges at once. */
  confirmed: Schema.optionalKey(Schema.Boolean),
});
export interface SetFastTrackInput extends Schema.Schema.Type<typeof SetFastTrackInput> {}

export const FastTrackResult = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("saved") }),
  /** Nothing changed yet: the work is finished, so it would merge at once. */
  Schema.Struct({ outcome: Schema.Literal("confirm"), inBatch: Schema.Boolean }),
]);
export type FastTrackResult = typeof FastTrackResult.Type;

/** Work that reached the target branch without the merge queue and its full check. */
export const UncheckedMerge = Schema.Struct({
  operationId: Schema.String,
  sessionId: Schema.String,
  title: Schema.String,
  /** The identity of its repository. */
  repository: Schema.String,
  projectPath: Schema.String,
  targetBranch: Schema.String,
  commit: Schema.optionalKey(Schema.String),
  mergedAt: Schema.Number,
  /** `manual`: somebody merged its worktree outside the queue. */
  how: Schema.Literals(["fast-track", "manual"]),
});
export interface UncheckedMerge extends Schema.Schema.Type<typeof UncheckedMerge> {}
