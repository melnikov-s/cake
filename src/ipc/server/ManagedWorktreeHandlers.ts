import * as semanticReview from "../../domain/worktrees/semanticReview";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { Effect, Stream } from "effect";
import * as managedWorktrees from "../../domain/worktrees/managedWorktrees";
import * as worktreeChanges from "../../domain/worktrees/worktreeChanges";
import * as worktreeCatalog from "../../domain/worktrees/worktreeCatalog";
import * as autoMergeReadiness from "../../domain/worktrees/autoMergeReadiness";
import * as fastTrack from "../../domain/worktrees/fastTrack";
import * as mergeBatchHistory from "../../domain/worktrees/mergeBatchHistory";
import * as mergeManager from "../../domain/worktrees/mergeManager";
import * as mergeQueue from "../../domain/worktrees/mergeQueue";
import * as mergeQueueEntry from "../../domain/worktrees/mergeQueueEntry";
import * as projectSessionMetadata from "../../domain/project-sessions/projectSessionMetadata";
import * as mergeQueueDecisions from "../../domain/worktrees/mergeQueueDecisions";
import * as worktreeLandings from "../../domain/worktrees/worktreeLandings";
import { ManagedWorktreeRpc } from "../protocol/ManagedWorktreeRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";

const asMergeQueueError = Effect.mapError(
  (error: { readonly message: string }) =>
    new WorktreeLandingError({ operation: "mergeQueue", message: error.message }),
);

export const managedWorktreeHandlers = ManagedWorktreeRpc.of({
  "managedWorktrees.setAutoMerge": ({ projectPath, enabled }) =>
    Effect.flatMap(RendererConnection, () =>
      autoMergeReadiness.setEnabled(projectPath, enabled),
    ).pipe(
      Effect.mapError(
        (error) => new WorktreeLandingError({ operation: "setAutoMerge", message: error.message }),
      ),
    ),
  "managedWorktrees.startMergeBatch": ({ projectPath, sessions }) =>
    Effect.flatMap(RendererConnection, () =>
      sessions
        ? mergeQueueDecisions.startBatch({ by: "user", projectPath }, { sessions })
        : mergeQueue.startNow(projectPath),
    ).pipe(asMergeQueueError),
  "managedWorktrees.addToMergeBatch": ({ projectPath, ...input }) =>
    Effect.flatMap(RendererConnection, () =>
      mergeQueueDecisions.addToBatch({ by: "user", projectPath }, input),
    ).pipe(asMergeQueueError),
  "managedWorktrees.addToMergeQueue": (work) =>
    Effect.flatMap(RendererConnection, () =>
      projectSessionMetadata
        .lookup({ sessionId: work.sessionId, workingDirectory: work.workspacePath })
        .pipe(
          asMergeQueueError,
          Effect.flatMap(({ title }) => mergeQueueEntry.add({ ...work, title })),
        ),
    ),
  "managedWorktrees.takeOutOfMergeQueue": (work) =>
    Effect.flatMap(RendererConnection, () => mergeQueueEntry.takeOut(work)),
  "managedWorktrees.stopMergeBatch": ({ projectPath }) =>
    Effect.flatMap(RendererConnection, () =>
      mergeQueueDecisions.stopBatch({ by: "user", projectPath }),
    ).pipe(asMergeQueueError),
  "managedWorktrees.setFastTrack": (input) =>
    Effect.flatMap(RendererConnection, () => fastTrack.chooseAsUser(input)),
  "managedWorktrees.mergeNow": ({ projectPath, ...input }) =>
    Effect.flatMap(RendererConnection, () =>
      mergeQueueDecisions.mergeNow({ by: "user", projectPath }, input),
    ).pipe(asMergeQueueError),
  "managedWorktrees.holdMergeWork": ({ projectPath, ...input }) =>
    Effect.flatMap(RendererConnection, () =>
      mergeQueueDecisions.holdWork({ by: "user", projectPath }, input),
    ).pipe(asMergeQueueError),
  "managedWorktrees.returnMergeWork": ({ projectPath, ...input }) =>
    Effect.flatMap(RendererConnection, () =>
      mergeQueueDecisions.returnWork({ by: "user", projectPath }, input),
    ).pipe(asMergeQueueError),
  "managedWorktrees.observeMergeBatches": ({ projectPath }) =>
    Stream.unwrap(
      Effect.flatMap(RendererConnection, () => mergeBatchHistory.observeBatches(projectPath)),
    ),
  "managedWorktrees.observeMergeCheckOutput": (target) =>
    Stream.unwrap(Effect.map(RendererConnection, () => mergeBatchHistory.observeOutput(target))),
  "managedWorktrees.readMergeCheckOutput": ({ before, ...target }) =>
    Effect.flatMap(RendererConnection, () => mergeBatchHistory.readOutput(target, before)),
  "managedWorktrees.setMergeManager": ({ projectPath, sessionId }) =>
    Effect.flatMap(RendererConnection, () => mergeManager.assign(projectPath, sessionId)),
  "managedWorktrees.confirmAgentPrompt": (request) =>
    Effect.flatMap(RendererConnection, () => worktreeLandings.confirmAgentPrompt(request)),
  "managedWorktrees.resolveBranchReview": (input) =>
    Effect.flatMap(RendererConnection, () => semanticReview.resolveBranchComparison(input)),
  "managedWorktrees.semanticReview": (input) =>
    Effect.flatMap(RendererConnection, () => semanticReview.inspect(input)),
  "managedWorktrees.inspectChanges": ({ workspacePath, base }) =>
    Effect.flatMap(RendererConnection, () => worktreeChanges.inspect(workspacePath, { base })),
  "managedWorktrees.observeCatalog": () => worktreeCatalog.observe(),
  "managedWorktrees.observeOperations": () => Stream.unwrap(worktreeLandings.observeOperations()),
  "managedWorktrees.create-worktree": (request) =>
    Effect.flatMap(RendererConnection, () =>
      managedWorktrees.create({
        projectPath: request.path,
        baseWorktreePath: request.baseWorktreePath,
        worktreeName: request.worktreeName,
        firstUserMessage: request.firstUserMessage,
        backgroundSetup: request.backgroundSetup,
      }),
    ).pipe(Effect.map((record) => ({ requestId: request.requestId, record }))),
  "managedWorktrees.get-worktree-landing": (request) =>
    Effect.flatMap(RendererConnection, () => worktreeLandings.inspect(request)),
  "managedWorktrees.start-worktree-landing": (request) =>
    Effect.flatMap(RendererConnection, () => mergeQueueEntry.takeOutForDirectMerge(request)).pipe(
      Effect.andThen(
        worktreeLandings.start({
          startedByUser: true,
          operationId: request.requestId,
          workspacePath: request.workspacePath,
          sessionId: request.sessionId,
          strategy: request.strategy,
          allowDirtyTarget: request.allowDirtyTarget,
          commitBeforeLanding: request.commitBeforeLanding,
          confirmAgentPrompts: request.confirmAgentPrompts === true,
          resolveAfterLanding: request.resolveAfterLanding,
        }),
      ),
      Effect.map((operation) => ({ requestId: request.requestId, operation })),
    ),
  "managedWorktrees.retry-worktree-landing": (request) =>
    Effect.flatMap(RendererConnection, () =>
      worktreeLandings.retry({
        startedByUser: true,
        confirmAgentPrompts: request.confirmAgentPrompts === true,
        workspacePath: request.workspacePath,
        sessionId: request.sessionId,
      }),
    ).pipe(Effect.map((operation) => ({ requestId: request.requestId, operation }))),
  "managedWorktrees.cancel-worktree-landing": (request) =>
    Effect.flatMap(RendererConnection, () =>
      request.intent === "cancel"
        ? worktreeLandings.cancel(request.workspacePath, request.operationId)
        : worktreeLandings.acknowledge(request.workspacePath, request.operationId),
    ).pipe(Effect.as({ requestId: request.requestId })),
  "managedWorktrees.start-worktree-rebase": (request) =>
    Effect.flatMap(RendererConnection, () =>
      worktreeLandings.startRebase({
        confirmAgentPrompts: request.confirmAgentPrompts === true,
        operationId: request.requestId,
        workspacePath: request.workspacePath,
        sessionId: request.sessionId,
      }),
    ).pipe(Effect.map((operation) => ({ requestId: request.requestId, operation }))),
  "managedWorktrees.discard-worktree": (request) =>
    Effect.flatMap(RendererConnection, () =>
      managedWorktrees.discard(request.workspacePath, request.keepBranch),
    ).pipe(Effect.as({ requestId: request.requestId })),
  "managedWorktrees.inspectResolvedForProject": ({ projectPath }) =>
    Effect.flatMap(RendererConnection, () =>
      managedWorktrees.inspectResolvedForProject(projectPath),
    ),
  "managedWorktrees.discardResolvedForProject": ({ projectPath }) =>
    Effect.flatMap(RendererConnection, () =>
      managedWorktrees.discardResolvedForProject(projectPath),
    ),
});
