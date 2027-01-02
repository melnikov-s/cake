import {
  BranchReviewComparison,
  BranchReviewRange,
  SemanticReviewSnapshot,
} from "../../contracts/reviews/semantic-review";
import { Rpc, RpcGroup } from "effect/rpc";
import { Schema } from "effect";
import { WorktreeChanges } from "../../contracts/worktrees/worktree-changes";
import {
  ResolvedManagedWorktreeCleanupPlan,
  ResolvedManagedWorktreeCleanupResult,
} from "../../contracts/worktrees/managed-worktree-cleanup-data";
import {
  WorktreePromptDecision,
  WorktreeLandingError,
} from "../../contracts/worktrees/worktree-landing-data";
import { FastTrackResult, SetFastTrackInput } from "../../contracts/worktrees/fast-track";
import {
  AddToMergeBatchInput,
  AddToMergeBatchResult,
  HoldMergeWorkInput,
  MergeNowInput,
  MergeNowResult,
  ReturnMergeWorkInput,
  StartMergeBatchInput,
} from "../../contracts/worktrees/merge-manager";
import {
  MergeCheckLogTarget,
  MergeCheckOutput,
  MergeHistory,
} from "../../contracts/worktrees/merge-queue-history";
import { ManagedWorktreeCatalogUpdate } from "../../contracts/worktrees/managed-worktree-data";
import { WorktreeOperationCatalogUpdate } from "../../contracts/worktrees/worktree-operation-data";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import {
  cakeRpcPayloadSchemas,
  cakeRpcSuccessSchemas,
} from "../../contracts/application/cake-rpc-contract";

type ManagedWorktreeOperation = "create-worktree" | "discard-worktree";
type LandingOperation =
  | "get-worktree-landing"
  | "start-worktree-landing"
  | "retry-worktree-landing"
  | "cancel-worktree-landing"
  | "start-worktree-rebase";

const managedWorktreeRpc = <Type extends ManagedWorktreeOperation>(type: Type) =>
  Rpc.make(`managedWorktrees.${type}` as const, {
    payload: cakeRpcPayloadSchemas[type],
    success: cakeRpcSuccessSchemas[type],
    error: ManagedWorktreeError,
  });

const landingRpc = <Type extends LandingOperation>(type: Type) =>
  Rpc.make(`managedWorktrees.${type}` as const, {
    payload: cakeRpcPayloadSchemas[type],
    success: cakeRpcSuccessSchemas[type],
    error: WorktreeLandingError,
  });

export const ManagedWorktreeRpc = RpcGroup.make(
  Rpc.make("managedWorktrees.confirmAgentPrompt", {
    payload: {
      workspacePath: Schema.NonEmptyString,
      operationId: Schema.NonEmptyString,
      confirmationId: Schema.NonEmptyString,
      decision: WorktreePromptDecision,
    },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.setAutoMerge", {
    payload: { projectPath: Schema.NonEmptyString, enabled: Schema.Boolean },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.addToMergeBatch", {
    payload: { projectPath: Schema.NonEmptyString, ...AddToMergeBatchInput.fields },
    success: AddToMergeBatchResult,
    error: WorktreeLandingError,
  }),
  /** Also one of My sessions, and without Auto-merge. */
  Rpc.make("managedWorktrees.addToMergeQueue", {
    payload: { workspacePath: Schema.NonEmptyString, sessionId: Schema.NonEmptyString },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.takeOutOfMergeQueue", {
    payload: { workspacePath: Schema.NonEmptyString, sessionId: Schema.NonEmptyString },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.stopMergeBatch", {
    payload: { projectPath: Schema.NonEmptyString },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  /** Whether a session skips the merge queue. */
  Rpc.make("managedWorktrees.setFastTrack", {
    payload: SetFastTrackInput,
    success: FastTrackResult,
    error: WorktreeLandingError,
  }),
  /** Without the complete check. */
  Rpc.make("managedWorktrees.mergeNow", {
    payload: { projectPath: Schema.NonEmptyString, ...MergeNowInput.fields },
    success: MergeNowResult,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.holdMergeWork", {
    payload: { projectPath: Schema.NonEmptyString, ...HoldMergeWorkInput.fields },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.returnMergeWork", {
    payload: { projectPath: Schema.NonEmptyString, ...ReturnMergeWorkInput.fields },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  /** What the project's repository merged through its queue and past it, newest first. */
  Rpc.make("managedWorktrees.observeMergeBatches", {
    payload: { projectPath: Schema.NonEmptyString },
    success: MergeHistory,
    stream: true,
  }),
  /** The end of a step's output, then what the step adds until it ends. */
  Rpc.make("managedWorktrees.observeMergeCheckOutput", {
    payload: MergeCheckLogTarget,
    success: MergeCheckOutput,
    stream: true,
  }),
  /** What comes right before the byte `before` of a step's output. */
  Rpc.make("managedWorktrees.readMergeCheckOutput", {
    payload: { ...MergeCheckLogTarget.fields, before: Schema.Int },
    success: MergeCheckOutput,
  }),
  Rpc.make("managedWorktrees.startMergeBatch", {
    payload: {
      projectPath: Schema.NonEmptyString,
      /** Absent for everything that waits. */
      sessions: Schema.optionalKey(StartMergeBatchInput.fields.sessions),
    },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.setMergeManager", {
    payload: {
      projectPath: Schema.NonEmptyString,
      sessionId: Schema.NullOr(Schema.NonEmptyString),
    },
    success: Schema.Void,
    error: WorktreeLandingError,
  }),
  Rpc.make("managedWorktrees.resolveBranchReview", {
    payload: {
      workspacePath: BranchReviewRange.fields.workspacePath,
      base: Schema.optional(Schema.NonEmptyString),
    },
    success: BranchReviewComparison,
    error: ManagedWorktreeError,
  }),
  Rpc.make("managedWorktrees.semanticReview", {
    payload: BranchReviewRange,
    success: SemanticReviewSnapshot,
    error: ManagedWorktreeError,
  }),
  Rpc.make("managedWorktrees.inspectChanges", {
    payload: {
      workspacePath: Schema.NonEmptyString,
      base: Schema.optional(Schema.NonEmptyString),
    },
    success: WorktreeChanges,
    error: ManagedWorktreeError,
  }),
  Rpc.make("managedWorktrees.observeCatalog", {
    success: ManagedWorktreeCatalogUpdate,
    error: ManagedWorktreeError,
    stream: true,
  }),
  Rpc.make("managedWorktrees.observeOperations", {
    success: WorktreeOperationCatalogUpdate,
    stream: true,
  }),
  managedWorktreeRpc("create-worktree"),
  landingRpc("get-worktree-landing"),
  landingRpc("start-worktree-landing"),
  landingRpc("retry-worktree-landing"),
  landingRpc("cancel-worktree-landing"),
  landingRpc("start-worktree-rebase"),
  managedWorktreeRpc("discard-worktree"),
  Rpc.make("managedWorktrees.inspectResolvedForProject", {
    payload: { projectPath: ResolvedManagedWorktreeCleanupPlan.fields.projectPath },
    success: ResolvedManagedWorktreeCleanupPlan,
    error: ManagedWorktreeError,
  }),
  Rpc.make("managedWorktrees.discardResolvedForProject", {
    payload: { projectPath: ResolvedManagedWorktreeCleanupPlan.fields.projectPath },
    success: ResolvedManagedWorktreeCleanupResult,
    error: ManagedWorktreeError,
  }),
);
