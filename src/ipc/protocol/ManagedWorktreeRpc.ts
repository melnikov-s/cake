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
  Rpc.make("managedWorktrees.startMergeBatch", {
    payload: { projectPath: Schema.NonEmptyString },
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
