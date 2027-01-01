import { Cause, Context, Effect, Exit, Option, Schedule, Stream } from "effect";
import { authorizedSubject, currentDraftSubjectId } from "./subjectSessions";
import { ProjectTodoReports } from "../../services/projects/ProjectTodoReports";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { catalogHandoffs } from "../../services/storage/sessionHandoffChain";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import type { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import type { ResultDelivery } from "../../contracts/conversations/result-delivery";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import {
  ensureAdmittedSession as ensureSessionTodo,
  existingTaskScope,
  attachExisting,
  detachAdmission,
} from "../projects/projectTodos";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { cleanedInput } from "../../contracts/conversations/internal-input";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import { SESSION_TITLE_MAX_LENGTH } from "../../contracts/conversations/session-contract";
import { setProjectSessionLabels } from "../application/application";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";
import { integrationDefault, requireLaunchIntegration } from "../model-presets/launch-model";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import * as projectSessionLifecycle from "./projectSessionLifecycle";
import {
  TurnId,
  acquire as acquireConversation,
  type ConversationLifecycleUpdate,
  type ConversationUpdate,
  deliverWhenAvailable,
  inactiveLifecycle,
  observe as observeConversationUpdates,
  projectAttachments,
  projectPreviewSnapshot,
  use as useConversation,
} from "../conversations/conversations";
import { openWhenModelAvailable } from "../conversations/openWhenModelAvailable";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { observeRunnable } from "../../services/integrations/history";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { prepareTaskInputs } from "../conversations/taskInputs";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import * as projectSessionLocations from "./projectSessionLocations";
import { resolutionNamespace, resolvedFamilyMessage } from "./projectSessionResolution";
import { acquireOptions } from "./projectSessionRuntime";
import {
  ProjectSessionError,
  type BackgroundJobTarget,
  type ProjectSessionAttachInput,
  type ProjectSessionAttachResult,
  type ProjectSessionCompanionActionInput,
  type ProjectSessionPromptInput,
  type ProjectSessionStartInput,
  type ProjectSessionTarget,
} from "../../contracts/project-sessions/project-session-data";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import { isRestorableWorktree } from "../../contracts/worktrees/managed-worktree-data";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  archiveLocation,
  asError,
  findLocation,
  inspect,
  publishCatalogChange,
  publishTargetCatalogChange,
} from "./projectSessionMetadata";

export const acquireTarget = Effect.fn("ProjectSessions.acquireTarget")(function* (
  location: ProjectSessionLocation,
  sessionId: string,
  newSession: boolean,
  initialConfiguration?: ChatConfiguration,
  extras?: {
    historyHandoff?: ReturnType<
      NonNullable<CakeSessionRuntimes["Service"]["createHistoryHandoff"]>
    >;
    onCreated?: Effect.Effect<void>;
  },
) {
  const sessions = yield* CakeSessionRuntimes;
  // An open session can have no checkout: older implicit restores did not recreate it, or it was
  // deleted without Cake. Preserve the binding and repair only those known states.
  if (!newSession && location.managedWorktree && isRestorableWorktree(location.managedWorktree))
    yield* managedWorktrees.restoreResolved(location.workingDirectory).pipe(asError("acquire"));
  yield* (yield* ManagedWorktrees).awaitSetup(location.workingDirectory).pipe(asError("acquire"));
  const options = yield* acquireOptions({
    location,
    sessionId,
    newSession,
    initialConfiguration,
  }).pipe(asError("acquire"));
  const { historyHandoff, onCreated } = extras ?? {};
  return yield* acquireConversation(sessions, {
    ...options,
    ...(historyHandoff ? { runtime: { ...options.runtime, historyHandoff } } : null),
    ...(onCreated
      ? { onSessionCreated: Effect.andThen(options.onSessionCreated ?? Effect.void, onCreated) }
      : null),
  }).pipe(asError("acquire"));
});

/** Maintenance may load resolved history but must never restore a retired checkout
 * or migrate legacy child resolution as a side effect of acquisition.
 */
export const acquireMaintenanceTarget = Effect.fn("ProjectSessions.acquireMaintenanceTarget")(
  function* (location: ProjectSessionLocation, sessionId: string) {
    yield* (yield* ManagedWorktrees).awaitSetup(location.workingDirectory).pipe(asError("acquire"));
    const options = yield* acquireOptions({
      location,
      sessionId,
      newSession: false,
      preserveResolution: true,
    }).pipe(asError("acquire"));
    return yield* acquireConversation(yield* CakeSessionRuntimes, options).pipe(asError("acquire"));
  },
);

const acquireExistingTarget = Effect.fn("ProjectSessions.acquireExistingTarget")(function* (
  target: ProjectSessionTarget,
) {
  const location = yield* findLocation(target);
  return yield* acquireTarget(location, target.sessionId, false);
});

export interface SessionPurposeActor {
  readonly kind: "user" | "project-session" | "cake-chat" | "widget";
  readonly sessionId?: string;
  readonly title?: string;
}

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The one relationship conversion path for the interface and sessions.set-purpose, either
 * direction: metadata only, never acquire or interrupt Pi. Moving to User retires owed reports,
 * tells each other owner and cancels awaiting auto-merges; moving to Delegated makes the acting
 * session (a human's Project Chat) the owner of results from work running now. */
export const setPurpose = Effect.fn("ProjectSessions.setPurpose")(function* (
  target: ProjectSessionTarget,
  purpose: SessionPurpose,
  actor: SessionPurposeActor,
  resultDelivery: ResultDelivery = "notification",
) {
  const sessionId = target.sessionId;
  const location = yield* findLocation(target);
  // A human delegating from the interface hands the session to its project's Project Chat. So does
  // a widget, which has no conversation for the results.
  const delegator =
    actor.kind === "user" || actor.kind === "widget"
      ? {
          kind: "cake-chat" as const,
          sessionId: projectChatSessionId(location.projectPath),
          title: `${location.projectName} Project Chat`,
        }
      : actor;
  const ownerId = delegator.sessionId;
  if (purpose === "delegated" && (!ownerId || ownerId === sessionId))
    return yield* new ProjectSessionError({
      operation: "setPurpose",
      message: "A session cannot own itself; call from the session that will own it.",
    });
  const storage = yield* SessionFamilyStorage;
  const runtimes = yield* CakeSessionRuntimes;
  const runtime = {
    workingDirectory: location.workingDirectory,
    sessionDirectory: location.sessionDirectory,
    sessionId,
  };
  const running = Boolean((yield* runtimes.currentStatus(runtime))?.streaming);
  const title = (yield* runtimes
    .catalogEntry(
      { workingDirectory: location.workingDirectory, sessionDirectory: location.sessionDirectory },
      sessionId,
    )
    .pipe(Effect.catch(() => Effect.succeed(undefined))))?.title;
  const owner =
    purpose === "delegated" && ownerId
      ? {
          sessionId: ownerId,
          resultDelivery,
          turnIds: yield* runtimes.executingTurnIds(runtime),
          workingDirectory: location.workingDirectory,
          ...(title ? { title } : null),
          ...(delegator.kind === "cake-chat" && isCakeChatSessionId(ownerId)
            ? {
                requester: {
                  sessionId: ownerId,
                  kind: "cake-chat" as const,
                  title: delegator.title ?? ownerId,
                },
              }
            : null),
        }
      : undefined;
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const set = storage.setPurpose({
    sessionId,
    projectPath: location.projectPath,
    purpose,
    ...(owner ? { owner } : null),
  });
  const change = yield* (
    Option.isSome(bindings) ? bindings.value.withAdmission(sessionId, "write", set) : set
  ).pipe(asError("setPurpose"));
  // A turn that settled before its new obligation landed has nothing left to report.
  const executing = change.adoptedTurnIds.length ? yield* runtimes.executingTurnIds(runtime) : [];
  const adoptedTurnIds: string[] = [];
  for (const turnId of change.adoptedTurnIds)
    if (executing.includes(turnId)) adoptedTurnIds.push(turnId);
    else yield* storage.completeNotice(turnId).pipe(asError("setPurpose"));
  const noticed = new Set<string>();
  const who =
    actor.kind === "user" ? "the user" : actor.title?.trim() || `session ${actor.sessionId}`;
  const label = title ? `“${title}” (${sessionId})` : sessionId;
  for (const turn of change.retired) {
    if (turn.senderSessionId === actor.sessionId || noticed.has(turn.senderSessionId)) continue;
    noticed.add(turn.senderSessionId);
    yield* storage
      .deferPassiveNotice({
        id: crypto.randomUUID(),
        recipientSessionId: turn.senderSessionId,
        text: `Session ${label} was moved to a User Session by ${who}. The result it owed you was dropped and will not be sent; its work continues.`,
        crossSession: {
          version: 1,
          messageId: crypto.randomUUID(),
          threadId: uuidV4.test(turn.threadId) ? turn.threadId : crypto.randomUUID(),
          sequence: 1,
          expectsResponse: false,
          resultDelivery: "ignore",
          generatedNotice: true,
          sender: {
            sessionId,
            title: (title ?? `Session ${sessionId}`).slice(0, 500),
            kind: "project-session",
            workingDirectory: location.workingDirectory,
          },
        },
      })
      .pipe(asError("setPurpose"));
  }
  if (change.changed) {
    const resolved =
      (yield* (yield* SessionArchiveStorage)
        .locate(sessionId, archiveLocation(location))
        .pipe(asError("setPurpose"))) === "resolved";
    yield* publishCatalogChange(sessionId, location, resolved).pipe(asError("setPurpose"));
  }
  return {
    ok: true as const,
    command: "sessions.set-purpose" as const,
    sessionId,
    purpose,
    previousPurpose: change.previousPurpose,
    changed: change.changed,
    running,
    retiredReports: change.retired.map((turn) => ({
      turnId: turn.turnId,
      ownerSessionId: turn.senderSessionId,
      ...(turn.resultDelivery ? { resultDelivery: turn.resultDelivery } : null),
      noticed: noticed.has(turn.senderSessionId),
    })),
    ...(owner && change.changed ? { owner: { sessionId: owner.sessionId, resultDelivery } } : null),
    adoptedTurnIds,
    canceledAutoMergeIds: change.canceledAutoMergeIds,
  };
});

/** Check all public creation paths, including observation of a first command. */
const validateCreation = Effect.fn("ProjectSessions.validateCreation")(function* (
  sessionId: string,
  location: ProjectSessionLocation,
  configuration?: ChatConfiguration,
) {
  const integration = configuration?.integration ?? "pi";
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  if (Option.isSome(storage))
    yield* storage.value.withAdmission(sessionId, "write", Effect.void).pipe(asError("start"));
  const bound = Option.isSome(storage)
    ? yield* storage.value.get(sessionId).pipe(asError("start"))
    : undefined;
  if (
    bound &&
    (bound.deleted ||
      bound.integration !== integration ||
      bound.workingDirectory !== location.workingDirectory ||
      bound.sessionDirectory !== location.sessionDirectory)
  )
    return yield* new ProjectSessionError({
      operation: "start",
      message: "A Project Session cannot change integration or working directory",
    });
  if (configuration && integration !== "pi") {
    yield* requireLaunchIntegration(
      configuration,
      cakeModelCatalog((yield* ApplicationState).snapshot()),
    ).pipe(asError("start"));
    if (!bound) {
      // Legacy IDs were not namespaced. A new owner must not mask a native
      // session, including an archived one or one in another checkout.
      const candidates = yield* projectSessionLocations
        .locations({ includeInactive: true })
        .pipe(asError("start"));
      const existing = yield* (yield* SessionArchiveStorage)
        .locateAcross(sessionId, candidates, archiveLocation)
        .pipe(asError("start"));
      if (existing.length || isCakeChatSessionId(sessionId))
        return yield* new ProjectSessionError({
          operation: "start",
          message: "That session ID already belongs to another integration",
        });
    }
  }
  return integration;
});

const isNewObservation = Effect.fn("ProjectSessions.isNewObservation")(function* (
  sessionId: string,
  location: ProjectSessionLocation,
  allowCreate: boolean,
  configuration?: ChatConfiguration,
) {
  if (!allowCreate) return false;
  const persisted = yield* (yield* CakeSessionRuntimes)
    .catalogEntry(
      {
        workingDirectory: location.workingDirectory,
        sessionDirectory: location.sessionDirectory,
      },
      sessionId,
    )
    .pipe(asError("observe"));
  if (persisted) return false;
  yield* validateCreation(sessionId, location, configuration);
  return true;
});

const ensureStartedSessionTodo = Effect.fn("ProjectSessions.ensureStartedSessionTodo")((
  projectPath: string,
  input: Pick<ProjectSessionStartInput, "sessionId" | "name" | "purpose" | "text" | "attachments">,
) => {
  const brief = parseCrossSessionMessage(input.text)?.text ?? input.text;
  const name = input.name?.trim();
  const placeholder =
    input.purpose !== "delegated" && (name === "New session" || name === "New chat");
  const attachment = input.attachments[0];
  const title =
    (placeholder ? undefined : name) ||
    brief.trim().split("\n", 1)[0] ||
    (attachment && "name" in attachment ? attachment.name : "New Project Session");
  return ensureSessionTodo(projectPath, input.sessionId, title, brief);
});

export const start = Effect.fn("ProjectSessions.start")(function* (
  input: ProjectSessionStartInput,
  onAccepted?: () => void,
  /** For work that Cake itself needs done and tracks elsewhere. */
  withoutTodo = false,
) {
  if (!input.subject) return yield* startSession(input, onAccepted, withoutTodo);
  const storage = yield* SessionFamilyStorage;
  return yield* storage.withCreationLock(input.sessionId, startSession(input, onAccepted));
});

const startSession = Effect.fn("ProjectSessions.startSession")(function* (
  input: ProjectSessionStartInput,
  onAccepted?: () => void,
  withoutTodo = false,
) {
  if (input.purpose !== "delegated" && !input.text.trim() && !input.attachments.length)
    return yield* new ProjectSessionError({
      operation: "start",
      message: "Add a message or attachment before starting a session",
    });
  const locations = yield* projectSessionLocations.locations().pipe(asError("start"));
  const location = locations.find(
    (item) =>
      (input.projectPath === undefined || item.projectPath === input.projectPath) &&
      item.workingDirectory === input.workingDirectory,
  );
  if (!location)
    return yield* new ProjectSessionError({
      operation: "start",
      message: "The Working Directory is not associated with that Project",
    });
  // Omission means the configured default. Left to Pi, an integration's default would open on
  // Pi's provider of the same name.
  const configuration =
    input.configuration ??
    integrationDefault(cakeModelCatalog((yield* ApplicationState).snapshot()));
  const integration = yield* validateCreation(input.sessionId, location, configuration);
  // A window sends every message this way until it knows that the session has started. Creating it
  // again would leave two transcripts under one ID.
  const started =
    (yield* (yield* SessionArchiveStorage)
      .locate(input.sessionId, archiveLocation(location))
      .pipe(asError("start"))) !== undefined;
  const storage = yield* SessionFamilyStorage;
  const { sessionId } = input;
  const subject = input.subject
    ? {
        ...input.subject,
        subjectId: yield* currentDraftSubjectId(
          location.projectPath,
          input.subject.chatId,
          input.subject.subjectId,
        ).pipe(asError("start")),
      }
    : undefined;
  let firstSubjectStart = false;
  let canRollback = false;
  if (subject) {
    const relationship = (yield* storage.state().pipe(asError("start"))).sessionPurposes?.find(
      (item) => item.sessionId === sessionId,
    );
    const bindings = yield* Effect.serviceOption(SessionBindingStorage);
    const bound =
      Option.isSome(bindings) && (yield* bindings.value.get(sessionId).pipe(asError("start")));
    if (
      isCakeChatSessionId(sessionId) ||
      location.workingDirectory !== location.projectPath ||
      input.purpose === "delegated" ||
      input.todoId ||
      !input.clientId ||
      (relationship
        ? relationship.projectPath !== location.projectPath ||
          relationship.subject?.chatId !== subject.chatId ||
          relationship.subject.subjectId !== subject.subjectId ||
          (relationship.subjectIntegration && relationship.subjectIntegration !== integration)
        : started || bound)
    )
      return yield* new ProjectSessionError({
        operation: "start",
        message: "This subject cannot be attached to that session.",
      });
    yield* authorizedSubject(location.projectPath, subject).pipe(asError("start"));
    firstSubjectStart = !relationship?.subjectIntegration;
    canRollback = firstSubjectStart && !bound && !started && integration !== "pi";
  }
  if (started) yield* restoreIfResolved({ sessionId: input.sessionId });
  // Validate every selected input before creating/naming a session.
  const attachments = yield* prepareTaskInputs(input.sessionId, false, input.attachments).pipe(
    asError("start"),
  );
  const todoScope = input.todoId
    ? yield* existingTaskScope(location.projectPath, input.todoId).pipe(asError("start"))
    : undefined;
  const association = {
    kind: "session" as const,
    sessionId: input.sessionId,
    title: input.name ?? "Project Session",
  };
  let accepted = false;
  let attached = false;
  const attempt = Effect.gen(function* () {
    if (todoScope && input.todoId)
      attached = yield* attachExisting(todoScope, input.todoId, association).pipe(asError("start"));
    const purpose = input.purpose ?? "user";
    yield* (yield* SessionFamilyStorage)
      .registerPurpose({
        sessionId: input.sessionId,
        projectPath: location.projectPath,
        purpose,
        createdPurpose: purpose,
        ...(subject ? { subject } : null),
      })
      .pipe(asError("start"));
    // Pi can persist the first message after the start RPC disconnects. Share one
    // write between that runtime-owned event and the normal prompt receipt. Neither
    // observation alone nor a failed preparation reaches either success boundary.
    const task =
      subject || withoutTodo ? Effect.void : ensureStartedSessionTodo(location.projectPath, input);
    const shareCreation = !subject && integration === "pi" && purpose === "user" && !input.todoId;
    const ensureTodo = shareCreation ? yield* Effect.cached(task) : task;
    const creation = shareCreation
      ? {
          onCreated: ensureTodo.pipe(
            Effect.provideContext(
              Context.pick(
                ApplicationState,
                ProjectTodoReports,
              )(yield* Effect.context<ApplicationState>()),
            ),
          ),
        }
      : undefined;
    // A bound integration session can exist without a message. Its binding decides how it opens.
    const handle = yield* started && integration === "pi"
      ? acquireTarget(location, input.sessionId, false)
      : acquireTarget(location, input.sessionId, true, configuration, creation);
    const current =
      started || (subject && !firstSubjectStart)
        ? yield* handle.snapshot().pipe(asError("start"))
        : undefined;
    // An earlier start can also have failed before its message was accepted.
    const continued = Boolean(current?.parts.length);
    if (input.labelIds?.length)
      yield* setProjectSessionLabels(location.projectPath, input.sessionId, input.labelIds).pipe(
        asError("start"),
      );
    // Named integrations receive the initial selection at create/open.
    // A later change requires the optional configure capability.
    if (integration === "pi" && configuration && !continued)
      yield* handle.applyConfiguration(configuration).pipe(asError("start"));
    if (input.name?.trim() && !continued)
      yield* handle.rename(input.name.trim()).pipe(asError("start"));
    const internal = cleanedInput(input.text, input.original);
    const turnId = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const acceptedTurn = yield* restore(
          input.clientId === undefined
            ? handle.prompt(
                input.text,
                projectAttachments(attachments),
                input.renderUserMessageAsMarkdown,
                input.presentationMode,
                input.automaticTitle,
              )
            : handle.submit({
                turnId: input.clientId,
                delivery: current?.streaming ? "follow-up" : "prompt",
                text: input.text,
                attachments: projectAttachments(attachments),
                markdown: input.renderUserMessageAsMarkdown,
                human: true,
                ...(internal ? { internal } : null),
                ...(input.presentationMode ? { presentationMode: input.presentationMode } : null),
                ...(subject
                  ? { automaticTitle: false }
                  : input.automaticTitle === undefined
                    ? null
                    : { automaticTitle: input.automaticTitle }),
              }),
        ).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (error.acceptanceUnknown) canRollback = false;
            }),
          ),
          asError("start"),
        );
        accepted = true;
        if (firstSubjectStart)
          yield* storage.transitionSubject(sessionId, { integration }).pipe(asError("start"));
        onAccepted?.();
        yield* ensureTodo;
        return TurnId.make(acceptedTurn);
      }),
    );
    // The runtime publishes its initial catalog change at its first durable
    // message, even if this caller disconnects after the turn was accepted.
    return turnId;
  });
  if (subject) {
    const sessions = yield* CakeSessionRuntimes;
    return yield* Effect.scoped(attempt).pipe(
      Effect.onExit((exit) =>
        canRollback &&
        !accepted &&
        Exit.isFailure(exit) &&
        !Cause.hasInterrupts(exit.cause) &&
        !Cause.hasDies(exit.cause) &&
        sessions.rollbackUnacceptedStart
          ? sessions
              .rollbackUnacceptedStart(sessionId)
              .pipe(
                Effect.catch((error) =>
                  Effect.logError("Could not release unaccepted subject start", error),
                ),
              )
          : Effect.void,
      ),
    );
  }
  return yield* attempt.pipe(
    Effect.onExit((exit) =>
      !accepted && attached && Exit.isFailure(exit) && todoScope && input.todoId
        ? detachAdmission(todoScope, input.todoId, association).pipe(Effect.orDie)
        : Effect.void,
    ),
  );
});

/** Restores a resolved standalone session. A resolved Session Family is only restored explicitly. */
export const restoreIfResolved = Effect.fn("ProjectSessions.restoreIfResolved")(function* (
  target: ProjectSessionTarget,
) {
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  if (Option.isSome(bindings))
    yield* bindings.value
      .withAdmission(target.sessionId, "write", Effect.void)
      .pipe(asError("restore"));
  const location = yield* findLocation(target);
  if (
    (yield* resolutionNamespace(target.sessionId, archiveLocation(location)).pipe(
      asError("restore"),
    )) !== "resolved"
  )
    return;
  const family = yield* Effect.flatMap(SessionFamilyStorage, (storage) =>
    storage.familyForMember(target.sessionId),
  ).pipe(asError("restore"));
  if (family)
    return yield* new ProjectSessionError({
      operation: "restore",
      message: resolvedFamilyMessage,
    });
  // Use the same locked checkout-before-transcript transition as explicit Restore.
  yield* projectSessionLifecycle.restore(target).pipe(asError("restore"));
});

const isSessionResolvedAt = Effect.fn("ProjectSessions.isSessionResolvedAt")(function* (
  target: ProjectSessionTarget,
  location: ProjectSessionLocation,
  allowCreate = false,
) {
  const handoff = (yield* catalogHandoffs().pipe(asError("observe"))).get(target.sessionId);
  if (handoff && handoff.currentSessionId !== target.sessionId) return true;
  const namespace = yield* resolutionNamespace(target.sessionId, archiveLocation(location)).pipe(
    asError("observe"),
  );
  if (namespace) return namespace === "resolved";
  const sessions = yield* CakeSessionRuntimes;
  const activeRuntime = yield* sessions.currentStatus({
    workingDirectory: location.workingDirectory,
    sessionDirectory: location.sessionDirectory,
    sessionId: target.sessionId,
  });
  // A new runtime can accept its first turn before its JSONL is discoverable.
  // It accounts for that missing-file case, but never overrides root resolution.
  if (activeRuntime || allowCreate) return false;
  return yield* new ProjectSessionError({
    operation: "observe",
    message: "That session is no longer available",
  });
});

const isSessionResolved = Effect.fn("ProjectSessions.isSessionResolved")(function* (
  target: ProjectSessionTarget,
  allowCreate = false,
) {
  return yield* isSessionResolvedAt(target, yield* findLocation(target), allowCreate);
});

const observeResolution = Effect.fn("ProjectSessions.observeResolution")(function* (
  target: ProjectSessionTarget,
  allowCreate: boolean,
) {
  const catalogs = yield* SessionCatalogChanges;
  const family = yield* (yield* SessionFamilyStorage)
    .familyForMember(target.sessionId)
    .pipe(asError("observeConversation"));
  const authoritySessionId = family?.parentSessionId ?? target.sessionId;
  return catalogs
    .initialThenChanges(
      Stream.fromEffect(isSessionResolved(target, allowCreate)).pipe(
        Stream.map((resolved) => ({ _tag: "InitialResolved" as const, resolved })),
      ),
    )
    .pipe(
      Stream.mapEffect((item) =>
        item._tag === "InitialResolved"
          ? Effect.succeed(item.resolved)
          : item._tag === "Resync" ||
              (item._tag === "ProjectSessionStatusChanged" &&
                item.sessionId === authoritySessionId) ||
              (item._tag === "ProjectSessionsTransitioned" &&
                item.sessions.some(({ sessionId }) => sessionId === authoritySessionId))
            ? isSessionResolved(target, allowCreate)
            : Effect.succeed(undefined),
      ),
      Stream.filter((resolved): resolved is boolean => resolved !== undefined),
      Stream.changes,
    );
});

/** A resolved session, or one whose integration is off, is shown but cannot run. */
const observeReadOnly = Effect.fn("ProjectSessions.observeReadOnly")(function* (
  target: ProjectSessionTarget,
  allowCreate: boolean,
) {
  const resolution = yield* observeResolution(target, allowCreate);
  const runnable = yield* observeRunnable(target.sessionId).pipe(asError("observe"));
  return runnable
    ? Stream.zipLatestWith(resolution, runnable, (resolved, runs) => resolved || !runs).pipe(
        Stream.changes,
      )
    : resolution;
});

export const observeLifecycle = Effect.fn("ProjectSessions.observeLifecycle")(function* (
  target: ProjectSessionTarget,
  allowCreate = false,
  configuration?: ChatConfiguration,
) {
  return (yield* observeReadOnly(target, allowCreate)).pipe(
    Stream.switchMap((readOnly) =>
      readOnly
        ? Stream.succeed(inactiveLifecycle(target.sessionId))
        : openWhenModelAvailable(
            target.sessionId,
            Stream.unwrap(
              Effect.gen(function* () {
                const location = yield* findLocation(target);
                const newSession = yield* isNewObservation(
                  target.sessionId,
                  location,
                  allowCreate,
                  configuration,
                );
                return (yield* acquireTarget(
                  location,
                  target.sessionId,
                  newSession,
                  newSession ? configuration : undefined,
                )).lifecycle;
              }),
            ),
            (message): ConversationLifecycleUpdate => ({
              _tag: "ModelUnavailable",
              sessionId: target.sessionId,
              message,
            }),
          ),
    ),
  );
});

export const observeConversation = Effect.fn("ProjectSessions.observeConversation")(function* (
  target: ProjectSessionTarget,
  allowCreate = false,
  /** A new identity (for example, a command-only first turn) starts with this configuration. */
  configuration?: ChatConfiguration,
) {
  return (yield* observeReadOnly(target, allowCreate)).pipe(
    Stream.switchMap((readOnly) =>
      readOnly
        ? Stream.fromEffect(
            inspect(target).pipe(Effect.map((preview) => projectPreviewSnapshot(preview))),
          ).pipe(Stream.map((snapshot) => ({ _tag: "Preview" as const, revision: 0, snapshot })))
        : openWhenModelAvailable(
            target.sessionId,
            Stream.unwrap(
              Effect.gen(function* () {
                const location = yield* findLocation(target);
                // Observation owns the lease before a command-only first turn can settle.
                const newSession = yield* isNewObservation(
                  target.sessionId,
                  location,
                  allowCreate,
                  configuration,
                );
                const live = (
                  historyHandoff?: ReturnType<
                    NonNullable<CakeSessionRuntimes["Service"]["createHistoryHandoff"]>
                  >,
                ) =>
                  Stream.unwrap(
                    acquireTarget(
                      location,
                      target.sessionId,
                      newSession,
                      newSession ? configuration : undefined,
                      historyHandoff ? { historyHandoff } : undefined,
                    ).pipe(
                      // An already-pending acquisition can win; it never needs this handoff.
                      Effect.ensuring(Effect.sync(() => historyHandoff?.clear())),
                      Effect.map(observeConversationUpdates),
                    ),
                  );
                const sessions = yield* CakeSessionRuntimes;
                // New identities have no history. Already-live sessions must retain
                // their current streaming/queue state rather than replaying disk history.
                if (
                  newSession ||
                  (yield* sessions.hasCurrent({
                    workingDirectory: location.workingDirectory,
                    sessionDirectory: location.sessionDirectory,
                    sessionId: target.sessionId,
                  }))
                )
                  return live();
                // History is optional. A named integration restores its authoritative
                // snapshot at open; avoid a second fetch through a cold preview.
                const bindings = yield* Effect.serviceOption(SessionBindingStorage);
                if (
                  Option.isSome(bindings) &&
                  ((yield* bindings.value.resolve(target.sessionId).pipe(asError("observe")))
                    .integration !== "pi" ||
                    (yield* bindings.value.get(target.sessionId).pipe(asError("observe")))
                      ?.handoffFrom)
                )
                  return live();
                const historyHandoff = sessions.createHistoryHandoff?.();
                // The stream can be cancelled after Preview but before acquiring a runtime.
                yield* Effect.addFinalizer(() => Effect.sync(() => historyHandoff?.clear()));
                const preview = yield* sessions
                  .inspect(
                    {
                      workingDirectory: location.workingDirectory,
                      sessionDirectory: location.sessionDirectory,
                      sessionId: target.sessionId,
                    },
                    { historyHandoff },
                  )
                  .pipe(asError("observe"));
                return Stream.succeed({
                  _tag: "Preview" as const,
                  revision: 0,
                  snapshot: projectPreviewSnapshot(preview),
                }).pipe(Stream.concat(live(historyHandoff)));
              }),
            ),
            (message): ConversationUpdate => ({ _tag: "ModelUnavailable", revision: 0, message }),
          ),
    ),
    Stream.mapError((error) =>
      error instanceof ProjectSessionError
        ? error
        : new ProjectSessionError({
            operation: "observeConversation",
            message: error instanceof Error ? error.message : String(error),
          }),
    ),
    Stream.mapAccum(
      () => 0,
      (revision, update) => {
        const nextRevision = revision + 1;
        return [nextRevision, [{ ...update, revision: nextRevision }]] as const;
      },
    ),
  );
});

/** Backend equivalent of preparing an existing Project Session for an agent command.
 * Restores standalone resolution, but never implicitly restores a Session Family.
 * No renderer observation, selection, or device binding is acquired.
 */
export const prepareAgentCommand = Effect.fn("ProjectSessions.prepareAgentCommand")(function* (
  target: ProjectSessionTarget,
) {
  yield* restoreIfResolved(target);
  return yield* acquireExistingTarget(target);
});

/** Delivers an unattended message now, queueing it as a follow-up when the target is busy. */
export const sendAutomatically = Effect.fn("ProjectSessions.sendAutomatically")(function* (
  input: ProjectSessionPromptInput,
) {
  yield* restoreIfResolved(promptTarget(input));
  const turnId = TurnId.make(
    yield* deliverWhenAvailable(
      acquireExistingTarget(promptTarget(input)),
      input.text,
      projectAttachments(
        yield* prepareTaskInputs(input.sessionId, false, input.attachments).pipe(
          asError("sendAutomatically"),
        ),
      ),
      input.renderUserMessageAsMarkdown,
    ).pipe(asError("sendAutomatically")),
  );
  yield* publishTargetCatalogChange(promptTarget(input));
  return turnId;
});

const promptTarget = (input: ProjectSessionPromptInput): ProjectSessionTarget => {
  const target: ProjectSessionTarget = { sessionId: input.sessionId };
  if (input.workingDirectory !== undefined)
    Object.assign(target, { workingDirectory: input.workingDirectory });
  return target;
};

export const awaitTurnSettled = Effect.fn("ProjectSessions.awaitTurnSettled")(function* (
  target: ProjectSessionTarget,
  turnId: TurnId,
) {
  const location = yield* findLocation(target);
  const settlement = yield* (yield* CakeSessionRuntimes)
    .turnSettlement(
      {
        workingDirectory: location.workingDirectory,
        sessionDirectory: location.sessionDirectory,
        sessionId: target.sessionId,
      },
      turnId,
    )
    .pipe(
      Effect.repeat({
        while: (state) => state === "running",
        schedule: Schedule.spaced("250 millis"),
      }),
    );
  return settlement === "running" || settlement === "unknown" ? undefined : settlement;
});

export const getChangelog = Effect.fn("ProjectSessions.getChangelog")(function* (
  target: ProjectSessionTarget,
) {
  return yield* useConversation(acquireExistingTarget(target), (handle) =>
    handle.executeCommand("changelog", ""),
  ).pipe(
    asError("getChangelog"),
    Effect.map((markdown) => markdown ?? ""),
  );
});

const jobEnded = (operation: string) =>
  new ProjectSessionError({ operation, message: "This job isn’t running any more" });

/** Only the session that left a job running can tell about it. It is never opened for that. */
const sessionWithJob = Effect.fn("ProjectSessions.sessionWithJob")(function* (
  target: ProjectSessionTarget,
  operation: string,
) {
  const sessions = yield* CakeSessionRuntimes;
  const runtime = { ...(yield* findLocation(target)), sessionId: target.sessionId };
  if (!(yield* sessions.hasCurrent(runtime))) return yield* jobEnded(operation);
  return yield* sessions.acquireCurrent(runtime).pipe(asError(operation));
});

export const readBackgroundJob = Effect.fn("ProjectSessions.readBackgroundJob")(function* ({
  jobId,
  ...target
}: BackgroundJobTarget) {
  const operation = "readBackgroundJob";
  const handle = yield* sessionWithJob(target, operation);
  if (!handle.backgroundJobOutput) return yield* jobEnded(operation);
  return yield* handle.backgroundJobOutput(jobId).pipe(asError(operation));
});

export const readBackgroundJobCommand = Effect.fn("ProjectSessions.readBackgroundJobCommand")(
  function* ({ jobId, ...target }: BackgroundJobTarget) {
    const operation = "readBackgroundJobCommand";
    const handle = yield* sessionWithJob(target, operation);
    return handle.backgroundJobCommand?.(jobId) ?? (yield* jobEnded(operation));
  },
);

export const navigate = Effect.fn("ProjectSessions.navigate")(function* (
  target: ProjectSessionTarget,
  entryId: string,
  options: { readonly summarize: boolean; readonly customInstructions?: string },
) {
  yield* useConversation(acquireExistingTarget(target), (handle) =>
    handle.navigate(entryId, options),
  ).pipe(asError("navigate"));
});

export const callCakeOperation = Effect.fn("ProjectSessions.callCakeOperation")(function* (
  target: ProjectSessionTarget,
  command: string,
  input: JsonObject,
) {
  const handle = yield* acquireExistingTarget(target);
  return yield* handle.callCakeOperation(command, input).pipe(asError("callCakeOperation"));
});

export const dispatchExtensionCompanionAction = Effect.fn(
  "ProjectSessions.dispatchExtensionCompanionAction",
)(function* (input: ProjectSessionCompanionActionInput) {
  const { companionId, action, value, ...target } = input;
  yield* useConversation(acquireExistingTarget(target), (handle) =>
    handle.dispatchExtensionCompanionAction(companionId, action, value),
  ).pipe(asError("dispatchExtensionCompanionAction"));
});

export const rename = Effect.fn("ProjectSessions.rename")(function* (
  target: ProjectSessionTarget,
  name: string,
  onlyIfUnnamed = false,
) {
  const normalized = name.trim().slice(0, SESSION_TITLE_MAX_LENGTH);
  if (!normalized)
    return yield* new ProjectSessionError({ operation: "rename", message: "Name is required" });
  const location = yield* findLocation(target);
  const namespace = yield* resolutionNamespace(target.sessionId, archiveLocation(location)).pipe(
    asError("rename"),
  );
  const handle = yield* acquireTarget(location, target.sessionId, false);
  yield* handle.rename(normalized, onlyIfUnnamed).pipe(asError("rename"));
  if (namespace === "resolved") {
    // Re-capture the derived archive title before publishing a refreshed page.
    // Resolution is idempotent; this never restores the session or its checkout.
    const archive = yield* SessionArchiveStorage;
    const context = { projectPath: location.projectPath, projectName: location.projectName };
    if (location.worktreeName) Object.assign(context, { worktreeName: location.worktreeName });
    yield* archive
      .resolveProject(target.sessionId, archiveLocation(location), context)
      .pipe(asError("rename"));
  }
  yield* publishCatalogChange(target.sessionId, location, namespace === "resolved").pipe(
    asError("rename"),
  );
});

/** Attach an existing external session by its native reference to a registered Project's
 * root. The integration validates the reference with a cold inspect; nothing is submitted.
 * Attaching the same reference again returns the Cake session it already has. */
export const attach = Effect.fn("ProjectSessions.attach")(function* (
  input: ProjectSessionAttachInput,
) {
  const location = (yield* projectSessionLocations.locations().pipe(asError("attach"))).find(
    (item) => item.projectPath === input.projectPath && item.workingDirectory === input.projectPath,
  );
  if (!location)
    return yield* new ProjectSessionError({
      operation: "attach",
      message: "Cake could not find that registered project",
    });
  const runtimes = yield* CakeSessionRuntimes;
  if (!runtimes.attach)
    return yield* new ProjectSessionError({
      operation: "attach",
      message: "Attaching existing sessions is unavailable",
    });
  const { sessionId, attached } = yield* runtimes
    .attach({
      integration: input.integration,
      nativeRef: input.nativeRef,
      workingDirectory: location.workingDirectory,
      sessionDirectory: location.sessionDirectory,
    })
    .pipe(asError("attach"));
  if (attached) {
    yield* (yield* SessionFamilyStorage)
      .registerPurpose({
        sessionId,
        projectPath: location.projectPath,
        purpose: "user",
        createdPurpose: "user",
      })
      .pipe(asError("attach"));
    yield* publishCatalogChange(sessionId, location, false).pipe(asError("attach"));
  }
  return {
    sessionId,
    projectPath: location.projectPath,
    workingDirectory: location.workingDirectory,
    attached,
  } satisfies ProjectSessionAttachResult;
});
