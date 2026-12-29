import { AutoMergeRequest, MergeQueue, ProjectAutoMerge } from "./auto-merge";
import { Schema } from "effect";
import { MergeQueueWork } from "./merge-queue-work";
import { WorktreeLandingOperation } from "./worktree-landing-data";

/** Finished work of this session waits until its Project Chat releases it. */
export const SessionLandingHold = Schema.Struct({
  sessionId: Schema.String,
  reason: Schema.String,
});
export interface SessionLandingHold extends Schema.Schema.Type<typeof SessionLandingHold> {}

/** Current process-lifetime landing and queue operations shared by every renderer. */
export const WorktreeOperationCatalogUpdate = Schema.Struct({
  operations: Schema.Array(WorktreeLandingOperation),
  autoMergeProjects: Schema.optionalKey(Schema.Array(ProjectAutoMerge)),
  autoMergeRequests: Schema.optionalKey(Schema.Array(AutoMergeRequest)),
  landingHolds: Schema.optionalKey(Schema.Array(SessionLandingHold)),
  mergeQueues: Schema.optionalKey(Schema.Array(MergeQueue)),
  mergeQueueWork: Schema.optionalKey(Schema.Array(MergeQueueWork)),
});
export type WorktreeOperationCatalogUpdate = Schema.Schema.Type<
  typeof WorktreeOperationCatalogUpdate
>;
