import { Schema } from "effect";
import { ContributionStats, WorktreeStats } from "./worktree-changes";

const bounded = (minimum: number, maximum: number) =>
  Schema.String.check(Schema.isMinLength(minimum), Schema.isMaxLength(maximum));

/** Who chose what is in a merge batch, and so whose permission its merge needs. */
export const MergeStarter = Schema.Union([
  Schema.Struct({
    by: Schema.Literals(["timer", "user", "project-chat"]),
    /** The user merges without the check, and also these sessions, although they are on hold. */
    mergeNow: Schema.optionalKey(Schema.Struct({ heldSessionIds: Schema.Array(Schema.String) })),
  }),
  Schema.Struct({ by: Schema.Literal("manager"), managerSessionId: bounded(1, 256) }),
]);
export type MergeStarter = typeof MergeStarter.Type;

/** A checked commit on its way to the target branch, and the sessions it merges. */
export const MergePublication = Schema.Struct({
  /** The target commit that `commit` was built on. */
  from: bounded(1, 256),
  commit: bounded(1, 256),
  /** Absent in records of older versions. Nobody's permission is known then. */
  startedBy: Schema.optionalKey(MergeStarter),
  members: Schema.Array(
    Schema.Struct({
      worktreePath: bounded(1, 4_096),
      operationId: bounded(1, 512),
      sessionId: bounded(1, 512),
      /** The declared commit. */
      source: bounded(1, 256),
      /** The command whose check this merge relies on. Another one checks again. */
      check: Schema.String,
      /** The session's last commit on the target branch. */
      landed: bounded(1, 256),
      /** Its changes against the target, which cannot be counted once they are merged. */
      stats: Schema.optionalKey(ContributionStats),
      /** One of My sessions, which Cake merges but never resolves. */
      staysOpen: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
});
export interface MergePublication extends Schema.Schema.Type<typeof MergePublication> {}

/** Main-owned persisted Managed Worktree metadata. */
export const WorktreeRecord = Schema.Struct({
  projectPath: bounded(1, 4_096),
  /** The Working Directory: the Project's subdirectory inside the checkout. */
  worktreePath: bounded(1, 4_096),
  /** The checkout root, present only when it differs from `worktreePath`. */
  checkoutPath: Schema.optionalKey(bounded(1, 4_096)),
  branch: bounded(1, 512),
  baseBranch: bounded(1, 512),
  parentWorktreePath: Schema.optional(bounded(1, 4_096)),
  baseCommit: Schema.optional(bounded(1, 256)),
  /** Written by older versions. ManagedWorktrees deletes these refs once, then drops the key. */
  contributionRef: Schema.optionalKey(
    bounded(1, 512).check(Schema.isPattern(/^refs\/cake\/contributions\/[a-zA-Z0-9-]+$/)),
  ),
  // Source history already acknowledged by landing (or its new base after Cake rebases it).
  landedSourceCommit: Schema.optionalKey(bounded(1, 256)),
  /** Target revision confirmed by the landing, not updated by source rebases. */
  landedTargetCommit: Schema.optionalKey(bounded(1, 256)),
  /** Lines the last merge changed, shown until there is new work. */
  landedStats: Schema.optionalKey(ContributionStats),
  /** Set only after `retiringSourceRef` keeps the exact source, before invoking checkout removal. */
  retiringSourceCommit: Schema.optionalKey(bounded(1, 256)),
  /** The branch's last commit when Cake deleted the checkout but kept the branch. Restoring needs
   * that branch, and must not replace it with an empty one if somebody deleted it since. */
  keptSourceCommit: Schema.optionalKey(bounded(1, 256)),
  // Adopt this replay base only after conflict resolution completes, never after rebase --abort.
  pendingLandedSourceCommit: Schema.optionalKey(bounded(1, 256)),
  /** Proof of one automatic attempt, not its (separate) resolve intent or mutable checkpoint. */
  automaticLandingReceipt: Schema.optionalKey(
    Schema.Struct({
      operationId: bounded(1, 512),
      sessionId: bounded(1, 512),
      /** The declared commit. After a rebase, landedSourceCommit is the one that landed. */
      commit: bounded(1, 256),
      resolutionAuthorized: Schema.optionalKey(Schema.Literal(true)),
      /** One of My sessions: the merge is complete without a resolution. */
      staysOpen: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** `resolved`: Cake deleted the checkout. `missing`: it disappeared without Cake. */
  state: Schema.optional(Schema.Literals(["active", "landed", "resolved", "discarded", "missing"])),
  // Retirement must retain landing classification. Explicit undefined clears the live projection.
  resolvedFrom: Schema.optional(Schema.Literals(["landed", "discarded"])),
  pendingStrategy: Schema.optionalKey(Schema.Literals(["preserve", "squash"])),
  pendingLandingOperationId: Schema.optionalKey(bounded(1, 512)),
  // Recovery may display this pause but cannot turn automatic intent into manual authority.
  pendingAutomaticLanding: Schema.optionalKey(Schema.Boolean),
  resolveAfterLanding: Schema.optionalKey(Schema.Boolean),
  /** Marks the merge queue's own checkout, which no session owns. */
  mergeBatch: Schema.optionalKey(
    Schema.Struct({
      /** Written before Git moves the target, and removed together with writing the receipts. */
      publishing: Schema.optionalKey(MergePublication),
    }),
  ),
  /** The combined commits that the agent of a merge batch was told to build its repair on. They are
   * the batch's work, so the changes shown for this worktree count from the nearest one. */
  combinedCommits: Schema.optionalKey(Schema.Array(bounded(1, 256))),
  createdAt: Schema.String,
});
export interface WorktreeRecord extends Schema.Schema.Type<typeof WorktreeRecord> {}

type RecordState = Pick<WorktreeRecord, "state" | "resolvedFrom">;
/** The record of a checkout that should exist. */
export const isOpenWorktree = ({ state }: RecordState) =>
  state === undefined || state === "active" || state === "landed";
/** The checkout is gone, and restoring a session can recreate it. */
export const isRestorableWorktree = ({ state }: RecordState) =>
  state === "resolved" || state === "missing";
/** Merged by Cake, also if the checkout is gone since. */
export const hasLanded = ({ state, resolvedFrom }: RecordState) =>
  state === "landed" || resolvedFrom === "landed";

/** Managed Worktree facts included in Project Session domain projections. */
export const ManagedWorktreeContext = Schema.Struct({
  projectPath: Schema.String,
  worktreePath: Schema.String,
  branch: Schema.String,
  baseBranch: Schema.String,
  parentWorktreePath: Schema.optionalKey(Schema.String),
  baseCommit: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(
    Schema.Literals(["active", "landed", "resolved", "discarded", "missing"]),
  ),
  pendingStrategy: Schema.optionalKey(Schema.Literals(["preserve", "squash"])),
  createdAt: Schema.String,
});
export interface ManagedWorktreeContext extends Schema.Schema.Type<typeof ManagedWorktreeContext> {}

/** Display-only enrichment; defaultBranch never changes persisted bases or landing targets. */
export const WorktreeCatalogEntry = WorktreeRecord.pipe(
  Schema.fieldsAssign({
    defaultBranch: Schema.optional(bounded(1, 512)),
    contributionStats: Schema.optional(WorktreeStats),
  }),
);
export interface WorktreeCatalogEntry extends Schema.Schema.Type<typeof WorktreeCatalogEntry> {}

const ManagedWorktreeEvent = Schema.TaggedUnion({
  Upserted: { worktree: WorktreeCatalogEntry },
});
/** Current-first, ordered projection of main-owned Managed Worktree lifecycle records. */
export const ManagedWorktreeCatalogUpdate = Schema.TaggedUnion({
  Snapshot: { worktrees: Schema.Array(WorktreeCatalogEntry) },
  Event: { event: ManagedWorktreeEvent },
});
export type ManagedWorktreeCatalogUpdate = Schema.Schema.Type<typeof ManagedWorktreeCatalogUpdate>;
