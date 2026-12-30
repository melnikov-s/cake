import { AutoMergeRequest, MergeQueue, ProjectAutoMerge } from "./auto-merge";
import { Schema } from "effect";
import { WatchedSession } from "../triggers/trigger-data";
import { SessionFastTrack } from "./fast-track";
import { MergeQueueWork } from "./merge-queue-work";
import { WorktreeLandingOperation } from "./worktree-landing-data";

/** Finished work of this session waits until its Project Chat releases it. */
export const SessionLandingHold = Schema.Struct({
  sessionId: Schema.String,
  reason: Schema.String,
});
export interface SessionLandingHold extends Schema.Schema.Type<typeof SessionLandingHold> {}

/** This session goes on once the work of another one merges, or can't merge any more. */
export const SessionMergeWait = Schema.Struct({
  sessionId: Schema.String,
  waitsFor: WatchedSession,
});
export interface SessionMergeWait extends Schema.Schema.Type<typeof SessionMergeWait> {}

/** Current process-lifetime landing and queue operations shared by every renderer. */
export const WorktreeOperationCatalogUpdate = Schema.Struct({
  operations: Schema.Array(WorktreeLandingOperation),
  autoMergeProjects: Schema.optionalKey(Schema.Array(ProjectAutoMerge)),
  autoMergeRequests: Schema.optionalKey(Schema.Array(AutoMergeRequest)),
  landingHolds: Schema.optionalKey(Schema.Array(SessionLandingHold)),
  fastTracks: Schema.optionalKey(Schema.Array(SessionFastTrack)),
  mergeWaits: Schema.optionalKey(Schema.Array(SessionMergeWait)),
  mergeQueues: Schema.optionalKey(Schema.Array(MergeQueue)),
  mergeQueueWork: Schema.optionalKey(Schema.Array(MergeQueueWork)),
});
export type WorktreeOperationCatalogUpdate = Schema.Schema.Type<
  typeof WorktreeOperationCatalogUpdate
>;
