import type { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { Cause, DateTime, Effect, Exit, Option } from "effect";
import { widgetReadsResults } from "../../contracts/widgets/widget-address";
import { snapshotPromptFiles } from "../../services/filesystem/prompt-files";
import type { ResultDelivery } from "../../contracts/conversations/result-delivery";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { CAKE_CHAT_TODO_SCOPE } from "../../contracts/projects/project-todos";
import {
  ensureAdmittedSession as ensureSessionTodo,
  existingTaskScope,
  attachExisting,
  detachAdmission,
  inheritedTodo,
} from "../projects/projectTodos";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import type {
  LandingHold,
  SessionRequester,
} from "../../contracts/project-sessions/session-reporting";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  SessionLaunchStorage,
  type SessionLaunch,
} from "../../services/storage/SessionLaunchStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  encodeCrossSessionMessage,
  type CrossSessionMessageMetadata,
} from "../../contracts/conversations/cross-session-message";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { inheritTaskInputProtection } from "../conversations/taskInputs";
import {
  SESSION_TITLE_MAX_LENGTH,
  type Attachment,
  type ChatConfiguration,
} from "../../contracts/conversations/session-contract";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import * as projectSessionOperations from "./projectSessionOperations";
import * as projectSessionLocations from "./projectSessionLocations";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import { fastTrackProblem } from "../worktrees/mergeQueuePolicy";
import { remoteWorkspaceIntegration } from "../../services/integrations/remoteWorkspace";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";
import { requireIntegrationModel } from "../model-presets/integration-model-control";

const asCreationError = Effect.mapError(
  (error: { readonly message: string }) =>
    new ProjectSessionError({ operation: "createPrompted", message: error.message }),
);

/** Cake closed during the launch, so the next start finishes it. A stopped launch is over. */
const isCutShort = (storage: SessionLaunchStorage["Service"], exit: Exit.Exit<unknown, unknown>) =>
  storage.isClosing() && Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause);

/** Does what is left of a saved launch. Each step can run again under the same session ID. */
export const launch = Effect.fn("ProjectSessions.launch")(function* (saved: SessionLaunch) {
  const { sessionId, purpose, resultDelivery, todoId } = saved;
  const launches = yield* Effect.serviceOption(SessionLaunchStorage);
  let current = saved;
  const note = (step: Pick<SessionLaunch, "branch" | "worktreePath">) =>
    Effect.suspend(() => {
      current = { ...current, ...step };
      return Option.isSome(launches) ? launches.value.update(current) : Effect.void;
    });
  const cutShort = (exit: Exit.Exit<unknown, unknown>) =>
    Option.isSome(launches) && isCutShort(launches.value, exit);
  const todoScope = todoId
    ? yield* existingTaskScope(
        saved.projectPath,
        todoId,
        saved.source?.sessionId ?? saved.requester?.sessionId,
      ).pipe(asCreationError)
    : undefined;
  const association = { kind: "session" as const, sessionId, title: saved.name };
  let started = false;
  let attached = false;
  return yield* Effect.gen(function* () {
    if (todoScope && todoId)
      attached = yield* attachExisting(todoScope, todoId, association).pipe(asCreationError);
    const record =
      saved.worktreeName && !saved.worktreePath
        ? yield* managedWorktrees.create({
            projectPath: saved.projectPath,
            worktreeName: saved.worktreeName,
            backgroundSetup: true,
            onPlanned: (branch) =>
              note({ branch }).pipe(
                Effect.mapError(
                  ({ operation, message }) => new ManagedWorktreeError({ operation, message }),
                ),
              ),
          })
        : undefined;
    if (record) {
      // Until here, a restart makes the worktree again: its setup commands can have stopped halfway.
      yield* (yield* ManagedWorktrees).awaitSetup(record.worktreePath);
      yield* note({ worktreePath: record.worktreePath }).pipe(asCreationError);
    }
    const workingDirectory = saved.worktreePath ?? record?.worktreePath ?? saved.projectPath;
    if (saved.source)
      yield* inheritTaskInputProtection(saved.source.sessionId, sessionId).pipe(asCreationError);
    const requester =
      saved.requester?.kind === "cake-chat" && isCakeChatSessionId(saved.requester.sessionId)
        ? saved.requester
        : undefined;
    const sender = requester ?? saved.source;
    const expectsResponse = resultDelivery !== "ignore";
    const storage = yield* SessionFamilyStorage;
    const parentSessionId = saved.source?.sessionId ?? requester?.sessionId;
    if (parentSessionId)
      yield* storage.registerParent({ sessionId, parentSessionId, projectPath: saved.projectPath });
    if (requester)
      yield* storage.registerSpawn({
        sessionId,
        projectPath: saved.projectPath,
        workingDirectory,
        requester,
        ...(saved.landingHold ? { landingHold: saved.landingHold } : null),
        ...(saved.fastTrack ? { fastTrack: true as const } : null),
        title: saved.name,
        reportDelivered: false,
        resultDelivery,
        launchedAt: DateTime.formatIso(yield* DateTime.now),
        // Without an initial obligation there is no handoff to wait for or recover.
        handoffSettled: !expectsResponse,
      });
    const text = sender
      ? encodeCrossSessionMessage(saved.prompt, {
          version: 1,
          messageId: sessionId,
          threadId: sessionId,
          sequence: 1,
          expectsResponse,
          resultDelivery,
          sender: { sessionId: sender.sessionId, title: sender.title, kind: sender.kind },
        })
      : saved.prompt;
    yield* projectSessionOperations
      .start(
        {
          sessionId,
          purpose,
          workingDirectory,
          projectPath: saved.projectPath,
          text,
          attachments: [...saved.attachments],
          renderUserMessageAsMarkdown: saved.markdown,
          name: saved.name.slice(0, SESSION_TITLE_MAX_LENGTH),
          configuration: saved.model,
        },
        () => {
          started = true;
        },
      )
      .pipe(
        Effect.onExit((exit) =>
          !sender || !expectsResponse || Exit.isSuccess(exit) || cutShort(exit)
            ? Effect.void
            : Effect.gen(function* () {
                if ((yield* storage.state()).turns.some((turn) => turn.sessionId === sessionId))
                  return;
                yield* storage.recordTurn({
                  sessionId,
                  senderSessionId: sender.sessionId,
                  turnId: sessionId,
                  requestMessageId: sessionId,
                  threadId: sessionId,
                  reported: false,
                  resultDelivery,
                  outcome: Cause.hasInterrupts(exit.cause) ? "aborted" : "failed",
                  ...(!Cause.hasInterrupts(exit.cause)
                    ? {
                        report: {
                          outcome: "failed" as const,
                          text: Cause.pretty(exit.cause).slice(0, 100_000),
                        },
                      }
                    : null),
                });
              }),
        ),
      );
    // Reuse the Project's automatic owner (or an explicit owner that won admission).
    // Global fallback bookkeeping must never create a second owner for the same session.
    if (requester?.sessionId === CAKE_CHAT_SESSION_ID)
      yield* ensureSessionTodo(CAKE_CHAT_TODO_SCOPE, sessionId, saved.name, saved.prompt);
    return {
      ok: true as const,
      command: "sessions.create" as const,
      workspacePath: workingDirectory,
      sessionId,
      deepLink: sessionLink(sessionId),
      title: saved.name,
      status: "started" as const,
      ...(record ? { managedWorktree: record } : null),
      ...(saved.landingHold ? { landingHold: saved.landingHold } : null),
      ...(saved.fastTrack ? { fastTrack: true as const } : null),
      ...(todoId ? { todoId } : null),
    };
  }).pipe(
    Effect.onExit((exit) =>
      !started && attached && Exit.isFailure(exit) && !cutShort(exit) && todoScope && todoId
        ? detachAdmission(todoScope, todoId, association).pipe(Effect.orDie)
        : Effect.void,
    ),
  );
});

/** One backend admission for independent sessions; presentation is never part of creation. */
export const createPrompted = Effect.fn("ProjectSessions.createPrompted")(function* (input: {
  readonly projectPath: string;
  readonly purpose?: SessionPurpose;
  /** Without one, the session joins the open to-do that `source` works for. */
  readonly todoId?: string;
  /** The session gets its own to-do instead. */
  readonly newTodo?: boolean;
  readonly source?: CrossSessionMessageMetadata["sender"];
  readonly attachments?: readonly Attachment[];
  readonly name: string;
  readonly initialPrompt: string;
  readonly promptFiles?: readonly string[];
  readonly senderWorkingDirectory?: string;
  readonly model: ChatConfiguration;
  readonly worktreeName?: string;
  readonly requester?: SessionRequester;
  readonly landingHold?: LandingHold;
  /** Its finished work skips the merge queue. */
  readonly fastTrack?: boolean;
  /**
   * How the initial result reaches its creator; defaults to notification.
   * Ignore creates no obligation. Local user/UI creation without a source owes nothing.
   */
  readonly resultDelivery?: ResultDelivery;
  readonly markdown?: boolean;
}) {
  const locations = yield* projectSessionLocations.locations();
  if (
    !locations.some(
      (item) =>
        item.projectPath === input.projectPath && item.workingDirectory === input.projectPath,
    )
  )
    return yield* new ProjectSessionError({
      operation: "createPrompted",
      message: "The Project is not registered",
    });
  const initialPrompt =
    input.promptFiles === undefined
      ? input.initialPrompt
      : yield* snapshotPromptFiles({
          text: input.initialPrompt,
          promptFiles: input.promptFiles,
          senderSessionId: input.source?.sessionId ?? "user",
          workingDirectory: input.senderWorkingDirectory,
        }).pipe(
          Effect.mapError(
            (error) =>
              new ProjectSessionError({ operation: "createPrompted", message: error.message }),
          ),
        );
  const fromWidget = input.source?.kind === "widget";
  if (fromWidget && (input.resultDelivery ?? "ignore") !== "ignore")
    return yield* new ProjectSessionError({
      operation: "createPrompted",
      message: widgetReadsResults,
    });
  const sessionId = crypto.randomUUID();
  const purpose = input.purpose ?? (input.source || input.requester ? "delegated" : "user");
  const review = input.landingHold === "agent-review";
  const decidesLanding =
    purpose === "delegated" &&
    input.worktreeName !== undefined &&
    input.requester?.sessionId === projectChatSessionId(input.projectPath) &&
    input.source?.sessionId === input.requester.sessionId;
  if (input.fastTrack) {
    const problem = decidesLanding
      ? fastTrackProblem(
          (yield* ApplicationState)
            .snapshot()
            .projects.find((item) => item.path === input.projectPath),
        )
      : "It requires the owning Project Chat and a delegated worktree.";
    if (problem)
      return yield* new ProjectSessionError({
        operation: "createPrompted",
        message: `Nothing was started, because the fast track is not possible here. ${problem}`,
      });
  }
  if (
    input.landingHold &&
    (!decidesLanding ||
      // Project Chat has the next step, so the result must wake it.
      (review && (input.resultDelivery ?? "reply") !== "reply"))
  )
    return yield* new ProjectSessionError({
      operation: "createPrompted",
      message: `${review ? "An agent review hold" : "A landing hold"} requires the owning Project Chat${review ? ', a delegated worktree and resultDelivery: "reply"' : " and a delegated worktree"}.`,
    });
  // Remote sessions stay under the Project for organization but never get a local checkout.
  if (input.worktreeName && (yield* remoteWorkspaceIntegration(input.model.integration)))
    return yield* new ProjectSessionError({
      operation: "createPrompted",
      message: `${input.model.integration} runs in a cloud workspace; omit worktreeName.`,
    });
  // Fail before reserving a worktree, task or report for a session that cannot start.
  yield* requireIntegrationModel(
    input.model,
    cakeModelCatalog((yield* ApplicationState).snapshot()),
  ).pipe(
    Effect.mapError(
      (error) => new ProjectSessionError({ operation: "createPrompted", message: error.message }),
    ),
  );
  const todoId =
    input.todoId ??
    (input.source && !input.newTodo
      ? yield* inheritedTodo(input.projectPath, input.source.sessionId).pipe(asCreationError)
      : undefined);
  const saved: SessionLaunch = {
    sessionId,
    projectPath: input.projectPath,
    purpose,
    name: input.name,
    prompt: initialPrompt,
    attachments: input.attachments ?? [],
    markdown: input.markdown !== false,
    model: input.model,
    resultDelivery:
      input.resultDelivery ??
      (purpose === "user" || fromWidget ? "ignore" : review ? "reply" : "notification"),
    ...(todoId ? { todoId } : null),
    ...(input.source ? { source: input.source } : null),
    ...(input.requester ? { requester: input.requester } : null),
    ...(input.landingHold ? { landingHold: input.landingHold } : null),
    ...(input.fastTrack ? { fastTrack: true as const } : null),
    ...(input.worktreeName ? { worktreeName: input.worktreeName } : null),
  };
  const launches = yield* Effect.serviceOption(SessionLaunchStorage);
  if (Option.isNone(launches)) return yield* launch(saved);
  const storage = launches.value;
  // The caller lost the result of its call, so it can make the same call again.
  const twin = (yield* storage.interrupted().pipe(asCreationError)).find(
    (item) =>
      item.failure === undefined &&
      item.source?.sessionId === saved.source?.sessionId &&
      item.name === saved.name &&
      item.prompt === saved.prompt,
  );
  if (twin)
    return yield* new ProjectSessionError({
      operation: "createPrompted",
      message: `Nothing was started: Cake restarted during your earlier call for this session, and is finishing that one as session ${twin.sessionId}. A message tells you how it ended.`,
    });
  return yield* Effect.uninterruptibleMask((restore) =>
    storage
      .begin(saved)
      .pipe(
        asCreationError,
        Effect.andThen(
          restore(launch(saved)).pipe(
            Effect.onExit((exit) =>
              isCutShort(storage, exit)
                ? Effect.void
                : storage
                    .remove(sessionId)
                    .pipe(
                      Effect.catch((error) =>
                        Effect.logError("Could not remove a finished session launch", error),
                      ),
                    ),
            ),
          ),
        ),
      ),
  );
});
