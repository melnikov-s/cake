import { Clock, Context, Effect, Layer, Scope } from "effect";
import { isCakeChatSideChatId } from "../contracts/cake-chats/cake-chat-identity";
import * as sessionChats from "../domain/conversations/sessionChats";
import * as projectSessionMetadata from "../domain/project-sessions/projectSessionMetadata";
import * as projectSessionOperations from "../domain/project-sessions/projectSessionOperations";
import * as managedWorktrees from "../domain/worktrees/managedWorktrees";
import { requireMergeQueueModel } from "../domain/worktrees/mergeQueueModel";
import { workIn } from "../domain/worktrees/workingDirectoryWork";
import type { PiModels } from "../services/pi/PiModels";
import { promptCachePrediction } from "../utils/prompt-cache-prediction";
import { CakeSessionRuntimes } from "../services/integrations/CakeSessionRuntimes";
import type { ProjectSessionRuntimeHost } from "../services/pi/ProjectSessionRuntimeHost";
import type { ProjectAccess } from "../services/projects/ProjectAccess";
import type { ProjectSessionConfiguration } from "../services/project-sessions/ProjectSessionConfiguration";
import type { SessionCatalogChanges } from "../services/session-catalogs/SessionCatalogChanges";
import type { ApplicationState } from "../services/storage/ApplicationState";
import type { SessionArchiveStorage } from "../services/storage/SessionArchiveStorage";
import type { SessionFamilyStorage } from "../services/storage/SessionFamilyStorage";
import type { SubagentCoordinator } from "../services/subagents/SubagentCoordinator";
import type { SubagentEnvironment } from "../services/subagents/SubagentEnvironment";
import type { ManagedWorktrees } from "../services/worktrees/ManagedWorktrees";
import type { Terminal } from "../services/terminal/Terminal";
import type { TaskInputStorage } from "../services/storage/TaskInputStorage";
import {
  WorktreeLandingAgent,
  WorktreeLandingAgentError,
} from "../services/worktrees/WorktreeLandingAgent";

const asError = (operation: string) =>
  Effect.mapError(
    (cause: unknown) =>
      new WorktreeLandingAgentError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  );

export const WorktreeLandingAgentLive = Layer.effect(
  WorktreeLandingAgent,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      | Scope.Scope
      | ApplicationState
      | ManagedWorktrees
      | PiModels
      | CakeSessionRuntimes
      | ProjectAccess
      | ProjectSessionConfiguration
      | ProjectSessionRuntimeHost
      | SessionArchiveStorage
      | SessionCatalogChanges
      | SessionFamilyStorage
      | SubagentCoordinator
      | SubagentEnvironment
      | Terminal
      | TaskInputStorage
      | Effect.Services<
          ReturnType<
            | typeof projectSessionOperations.sendAutomatically
            | typeof projectSessionOperations.start
            | typeof managedWorktrees.create
            | typeof requireMergeQueueModel
            | typeof sessionChats.abort
          >
        >
    >();
    const dependencies = Context.omit(Scope.Scope)(context);
    return WorktreeLandingAgent.of({
      promptContext: Effect.fn("WorktreeLandingAgent.promptContext")((sessionId) =>
        Effect.gen(function* () {
          const location = yield* projectSessionMetadata.findLocation({ sessionId });
          const preview = yield* (yield* CakeSessionRuntimes).inspect({ ...location, sessionId });
          const prediction = promptCachePrediction(
            preview.parts,
            preview.currentModel,
            yield* Clock.currentTimeMillis,
            preview.usage?.cache,
          );
          return {
            estimatedTokens: preview.contextMetadata?.estimatedTokens,
            cacheWarm: prediction?.state === "likely-warm",
            ...(prediction?.remainingMs === undefined
              ? null
              : { cacheRemainingMs: prediction.remainingMs }),
            // Only other integrations name themselves in a preview.
            canToolPrune:
              preview.integration === undefined ||
              preview.integration === "pi" ||
              preview.integrationCapabilities?.toolPrune === true,
          };
        }).pipe(Effect.provide(dependencies), asError("promptContext")),
      ),
      toolPrune: Effect.fn("WorktreeLandingAgent.toolPrune")((sessionId) =>
        Effect.gen(function* () {
          const { location } = yield* projectSessionMetadata.lookupWithLocation({ sessionId });
          const handle = yield* projectSessionOperations.acquireMaintenanceTarget(
            location,
            sessionId,
          );
          return yield* handle.toolPruneIfIdle();
        }).pipe(Effect.provide(dependencies), Effect.scoped, asError("toolPrune")),
      ),
      promptAndWait: Effect.fn("WorktreeLandingAgent.promptAndWait")(function* (input) {
        if (isCakeChatSideChatId(input.sessionId))
          return yield* new WorktreeLandingAgentError({
            operation: "prompt",
            message:
              "This Side Chat is read-only. Recover its work in an independent Project Session before requesting commits or conflict resolution; the worktree has been preserved.",
          });
        return yield* Effect.gen(function* () {
          if (
            input.onlyIfOpen &&
            (yield* projectSessionMetadata
              .lookupWithLocation({ sessionId: input.sessionId })
              .pipe(asError("prompt"))).session.resolved
          )
            return undefined;
          const turnId = yield* projectSessionOperations
            .sendAutomatically({
              sessionId: input.sessionId,
              text: input.text,
              attachments: [],
              renderUserMessageAsMarkdown: false,
            })
            .pipe(asError("prompt"));
          return yield* projectSessionOperations
            .awaitTurnSettled({ sessionId: input.sessionId }, turnId)
            .pipe(asError("awaitTurnSettled"));
        }).pipe(Effect.provide(dependencies), Effect.scoped);
      }),
      startSession: Effect.fn("WorktreeLandingAgent.startSession")(
        function* ({ projectPath, title, text, beforeTurn }) {
          // First, so that a model that cannot run leaves no worktree behind.
          const configuration = yield* requireMergeQueueModel(projectPath);
          const sessionId = crypto.randomUUID();
          const { worktreePath: workingDirectory } = yield* managedWorktrees.create({
            projectPath,
            worktreeName: "merge-repair",
            backgroundSetup: true,
          });
          yield* beforeTurn({ sessionId, workingDirectory });
          const turnId = yield* projectSessionOperations.start(
            {
              sessionId,
              purpose: "delegated",
              workingDirectory,
              projectPath,
              text,
              attachments: [],
              renderUserMessageAsMarkdown: true,
              name: title,
              ...(configuration ? { configuration } : null),
            },
            undefined,
            true,
          );
          return {
            sessionId,
            workingDirectory,
            outcome: projectSessionOperations
              .awaitTurnSettled({ sessionId }, turnId)
              .pipe(Effect.provide(dependencies), asError("awaitTurnSettled")),
          };
        },
        Effect.provide(dependencies),
        asError("startSession"),
      ),
      stopSession: Effect.fn("WorktreeLandingAgent.stopSession")(
        function* (sessionId, stop) {
          const { workingDirectory } = yield* projectSessionMetadata.findLocation({ sessionId });
          if ((yield* workIn(workingDirectory)) === undefined) return;
          yield* sessionChats.abort({ sessionId, stop });
        },
        Effect.provide(dependencies),
        Effect.scoped,
        asError("stopSession"),
      ),
    });
  }),
);
