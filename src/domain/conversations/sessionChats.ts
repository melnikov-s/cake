import { reviewChatReminder } from "../../contracts/reviews/review-chat-context";
import * as artifactPresentationContext from "../artifacts/artifactPresentationContext";
import { prepareForChat } from "../projects/projectTodos";
import * as widgetErrors from "../widgets/widgetErrors";
import {
  passiveNoticeContext,
  type StoredPassiveNotice,
} from "../../contracts/conversations/passive-notice";
import { responseStyle } from "../cake-chats/chatVoice";
import { resumeAfterUserInput } from "../session-families/workboardDeliveries";
import { takePassiveNotices } from "../session-families/passiveNotices";
import * as messageReferences from "./messageReferences";
import * as projectTodoAttention from "../projects/projectTodoAttention";
import { DELIVERY_RUNTIME_TIMEOUT, withSendDeadline, type SendWait } from "./deliveryDeadlines";
import { messageReference } from "../../contracts/conversations/message-reference";
import { mayHaveFile } from "../../utils/file-parts";
import { toJsonValue } from "../../utils/to-json-value";
import type { AttachmentReadInput } from "../../contracts/conversations/attachment-reference-control";
import { keepSharedRun } from "../../contracts/conversations/shared-run";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import { readColdPage } from "../../services/integrations/history";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { Cause, Effect, Option } from "effect";
import { chatStorage } from "../cake-chats/chatForks";
import {
  authorizedSubject,
  currentDraftSubjectId,
  inSubject,
  projectSources,
} from "../project-sessions/subjectSessions";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { browseSubjects, todoScopeOf } from "../cake-chats/chatMemory";
import { chatScope, chatSections as readChatSections } from "../cake-chats/chatTranscript";
import * as cakeChatDigest from "../cake-chats/cakeChatDigest";
import {
  inheritTaskInputProtection,
  prepareCoordinatorMessage,
  prepareTaskInputs,
  storeWidgetMessage,
} from "./taskInputs";
import type { SessionInspectionQuery } from "../../contracts/conversations/session-query-data";
import type {
  ChatConfiguration,
  PiSettingUpdate,
} from "../../contracts/conversations/session-contract";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
  type SessionRuntimeError,
} from "../../services/integrations/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type { PiQueuedMessages } from "../../contracts/conversations/pending-message-data";
import { encodeCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  acquireMaintenanceTarget,
  acquireTarget,
} from "../project-sessions/projectSessionOperations";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import {
  addReferenceNotifications,
  isReferenceNotification,
  pendingReportPage,
  pendingReportPresentation,
} from "../../contracts/conversations/reference-notification";
import {
  type ConversationFileSearch,
  type ConversationHistoryPage,
  TurnId,
  type SessionChatPromptInput,
  SessionChatError,
  type SessionChatTarget,
} from "../../contracts/conversations/conversation-data";
import {
  abort as abortConversation,
  applyConfiguration as applyConversationConfiguration,
  compact as compactConversation,
  deliver as deliverConversation,
  editMessage as editConversationMessage,
  projectAttachments,
  projectQueuedMessages,
  setFastMode as setConversationFastMode,
  setModel as setConversationModel,
  setPiSetting as setConversationPiSetting,
  setThinkingLevel as setConversationThinkingLevel,
  use as useConversation,
} from "./conversations";

/**
 * A stuck send fails visibly instead of holding the chat's delivery lock. An agent saves an input
 * and starts its run together, so a saved input past the deadline is running: that send succeeded.
 * Only an unsaved input fails. It was canceled and never goes out, and the composer keeps its draft.
 */
const admitWithinDeadline = Effect.fn("SessionChats.admitWithinDeadline")(function* (
  handle: CakeSessionHandle,
  target: { readonly sessionId: string; readonly turnId: string | undefined },
  admit: Effect.Effect<string, SessionRuntimeError>,
) {
  return yield* withSendDeadline(handle, target, admit, (wait) =>
    settleExpired(handle, target, wait),
  );
});
const settleExpired = Effect.fn("SessionChats.settleExpired")(function* (
  handle: CakeSessionHandle,
  target: { readonly sessionId: string; readonly turnId: string | undefined },
  wait: SendWait,
) {
  const { sessionId, turnId } = target;
  const receipt =
    turnId && handle.inputReceipt
      ? yield* handle.inputReceipt(turnId).pipe(
          Effect.timeoutOption(DELIVERY_RUNTIME_TIMEOUT),
          Effect.map(Option.getOrUndefined),
          Effect.catchTag("SessionRuntimeError", () => Effect.succeed(undefined)),
        )
      : undefined;
  if (turnId && (receipt === "pending" || receipt === "consumed")) {
    yield* Effect.logWarning("A message passed the delivery deadline after it was saved", {
      sessionId,
      turnId,
      receipt,
      ...wait,
    });
    return turnId;
  }
  yield* Effect.logError("Delivery timed out", {
    sessionId,
    turnId,
    receipt,
    ...wait,
  });
  return yield* new SessionChatError({
    operation: "deliver",
    message: `Cake could not hand this message to the agent: it waited ${wait.seconds} seconds for ${wait.step} (session ${sessionId}${turnId ? `, turn ${turnId}` : ""}). Try sending it again.`,
  });
});

const asError =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new SessionChatError({
            operation,
            message: cause instanceof Error ? cause.message : String(cause),
            ...(cause instanceof Error ? keepSharedRun(cause) : null),
          }),
      ),
    );

/** Acquires the Pi runtime profile already assembled by the owning session collection. */
const acquire = Effect.fn("SessionChats.acquire")(function* (sessionId: string) {
  const sessions = yield* CakeSessionRuntimes;
  return yield* sessions.acquireSession(sessionId).pipe(asError("acquire"));
});

/**
 * The session that holds a queue to inspect or reorder. A custom integration keeps its queue while
 * its session is closed, so this opens the session for as long as the caller needs it. A Pi session
 * must already be open.
 */
export const acquireQueueOwner = Effect.fn("SessionChats.acquireQueueOwner")(function* (
  sessionId: string,
) {
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const integration = Option.isSome(bindings)
    ? (yield* bindings.value.resolve(sessionId).pipe(asError("acquire"))).integration
    : "pi";
  if (integration === "pi") return yield* acquire(sessionId);
  return yield* acquire(sessionId).pipe(
    Effect.catch(() =>
      findLocation({ sessionId }).pipe(
        Effect.flatMap((location) => acquireMaintenanceTarget(location, sessionId)),
        asError("acquire"),
      ),
    ),
  );
});

/** A Project Session whose runtime could not start (for example, its saved model is no longer
 * available) starts with the configuration the user chose instead, never a substituted one. */
const acquireConfigured = Effect.fn("SessionChats.acquireConfigured")(function* (
  sessionId: string,
  configuration: ChatConfiguration,
) {
  if (isCakeChatSessionId(sessionId)) return yield* acquire(sessionId);
  return yield* acquire(sessionId).pipe(
    Effect.catch(() =>
      findLocation({ sessionId }).pipe(
        Effect.flatMap((location) => acquireTarget(location, sessionId, false, configuration)),
        asError("acquire"),
      ),
    ),
  );
});

/**
 * Deliberate primary-session submission updates its current renderer binding.
 * An eligible desktop controls subsequent device requests; browser submissions
 * cannot displace an existing desktop. Pending requests keep their dispatched
 * recipient. Discussion sidecars can request interviews; private workers cannot.
 */
export const bindRenderer = Effect.fn("SessionChats.bindRenderer")(function* (
  sessionId: string,
  connectionId: number,
) {
  const handle = yield* acquire(sessionId);
  const target =
    handle.profile === "ProjectSession" || handle.profile === "DiscussionSession"
      ? ({ _tag: "ProjectSession", sessionId } as const)
      : handle.profile === "CakeChatSession"
        ? ({ _tag: "CakeChatSession", sessionId } as const)
        : undefined;
  if (!target) return;
  const coordinator = yield* RendererRequestCoordinator;
  yield* coordinator.bind(target, connectionId).pipe(asError("bindRenderer"));
});

export const deliver = Effect.fn("SessionChats.deliver")(function* (
  input: SessionChatPromptInput,
  delivery: "fyi" | "prompt" | "steer" | "follow-up",
  origin: "human" | "application" = "application",
) {
  const coordinator = isCakeChatSessionId(input.sessionId);
  if (
    (input.selectedTodoId !== undefined || input.openSubjectId !== undefined) &&
    (origin !== "human" ||
      input.applicationGenerated ||
      input.crossSession ||
      (input.sessionId !== CAKE_CHAT_SESSION_ID && !isProjectChatSessionId(input.sessionId)))
  )
    return yield* new SessionChatError({
      operation: "deliver",
      message: "To-do and topic conversations require a human message in the owning chat.",
    });
  if (delivery === "fyi") {
    if (!input.crossSession || input.attachments.length)
      return yield* new SessionChatError({
        operation: "deliver",
        message:
          "FYIs require cross-session provenance and no attachments; forward message references in text instead",
      });
    const storage = yield* SessionFamilyStorage;
    if (!coordinator)
      yield* inheritTaskInputProtection(input.crossSession.sender.sessionId, input.sessionId).pipe(
        asError("deliver"),
      );
    const message = coordinator
      ? yield* prepareCoordinatorMessage(input).pipe(asError("deliver"))
      : input;
    yield* storage
      .deferPassiveNotice({
        id: input.crossSession.messageId,
        recipientSessionId: input.sessionId,
        text: message.text,
        crossSession: message.crossSession ?? input.crossSession,
      })
      .pipe(asError("deliver"));
    return TurnId.make(input.crossSession.messageId);
  }
  const handle = yield* acquire(input.sessionId);
  const primary = handle.profile === "CakeChatSession" || handle.profile === "ProjectSession";
  const reviewContext =
    handle.reviewChat && origin === "human" && !input.crossSession
      ? input.reviewContext
      : undefined;
  const storage = handle.profile !== "SubagentSession" ? yield* SessionFamilyStorage : undefined;
  // `takesUpdates`: this delivery alone takes the waiting reports. `locked`: it also holds the
  // delivery lock. FYIs have a single consumer (human sends, serialized separately) and need neither.
  const admission = Effect.fn("SessionChats.admission")(function* ({
    takesUpdates,
    locked,
  }: {
    takesUpdates: boolean;
    locked: boolean;
  }) {
    if (handle.profile !== "CakeChatSession" && input.crossSession)
      yield* inheritTaskInputProtection(input.crossSession.sender.sessionId, input.sessionId).pipe(
        asError("deliver"),
      );
    const message =
      handle.profile === "CakeChatSession"
        ? yield* prepareCoordinatorMessage(input).pipe(asError("deliver"))
        : input;
    // Only passive source notifications wait; explicit questions and deliberate steering still run.
    if (
      storage &&
      input.crossSession &&
      !input.attachments.length &&
      delivery !== "steer" &&
      isReferenceNotification(
        encodeCrossSessionMessage(message.text, message.crossSession ?? input.crossSession),
      )
    ) {
      const crossSession = message.crossSession ?? input.crossSession;
      // The entire admission already owns withNoticeDelivery below.
      const requests = (yield* storage.state()).turns.filter((turn) =>
        turn.replyMessageIds?.includes(crossSession.messageId),
      );
      const report = {
        id: crossSession.messageId,
        recipientSessionId: input.sessionId,
        text: encodeCrossSessionMessage(message.text, crossSession),
        ...(crossSession.sourceMessageRef
          ? { resultMessageRef: crossSession.sourceMessageRef }
          : null),
        ...(requests[0] ? { responseKey: requests[0].turnId } : null),
      };
      const turnIds = requests.map((turn) => turn.turnId);
      if (
        !(yield* projectTodoAttention.hold(
          report,
          {
            sessionId: crossSession.sender.sessionId,
          },
          turnIds,
        ))
      )
        yield* storage.deferReferenceNotice(report, turnIds);
      return TurnId.make(input.crossSession.messageId);
    }
    const references =
      takesUpdates &&
      storage &&
      !message.crossSession &&
      !(handle.profile === "ProjectSession" && /^[!/]/.test(message.text))
        ? ((yield* storage.state().pipe(asError("deliver"))).deferredReferences?.filter(
            (item) => item.recipientSessionId === input.sessionId && !item.attentionTodoId,
          ) ?? [])
        : [];
    // A user message carries the quiet inbox without changing its requested delivery.
    const userMessage =
      takesUpdates &&
      primary &&
      !message.crossSession &&
      !(handle.profile === "ProjectSession" && /^[!/]/.test(message.text))
        ? yield* cakeChatDigest.prepareUserMessage(handle, message.text).pipe(asError("deliver"))
        : undefined;
    const reportPage = pendingReportPage(references);
    const prepared = message.crossSession
      ? { text: message.text }
      : yield* prepareForChat(input.sessionId, userMessage?.text ?? message.text).pipe(
          asError("deliver"),
        );
    const human = !message.crossSession && !/^[!/]/.test(message.text);
    const errors =
      human && origin === "human" ? yield* widgetErrors.take(handle, input.sessionId) : undefined;
    const body = message.crossSession
      ? encodeCrossSessionMessage(message.text, message.crossSession)
      : addReferenceNotifications(prepared.text, reportPage, references.length);
    const transportText = yield* artifactPresentationContext
      .prepareInput(input, errors?.addTo(body) ?? body)
      .pipe(asError("deliver"));
    const text = reviewContext ? reviewChatReminder(reviewContext) + transportText : transportText;
    if (locked && storage && !message.crossSession)
      yield* resumeAfterUserInput(input.sessionId).pipe(asError("deliver"));
    const carriesUpdates = Boolean(
      takesUpdates && storage && !message.crossSession && !/^[!/]/.test(message.text),
    );
    const original = human && origin === "human" ? input.original : undefined;
    const passive: readonly StoredPassiveNotice[] =
      storage && human && origin === "human"
        ? yield* takePassiveNotices(handle, input.sessionId).pipe(asError("deliver"))
        : [];
    const attachments = projectAttachments(
      yield* prepareTaskInputs(
        input.sessionId,
        handle.profile === "CakeChatSession",
        message.attachments,
      ).pipe(asError("deliver")),
    );
    const widgetMessage =
      human && origin === "human"
        ? yield* storeWidgetMessage(input, attachments).pipe(asError("deliver"))
        : undefined;
    const reportPresentation = pendingReportPresentation(reportPage);
    // A person's message keeps its identity and exact text. Cake context (session updates,
    // reports, to-dos, artifact view) travels as hidden model context of the same input,
    // never as part of the visible, editable queue row. The sender's id becomes the turn id.
    const admissionId =
      input.selectedTodoId !== undefined ||
      input.openSubjectId !== undefined ||
      passive.length ||
      reportPage.length ||
      reviewContext ||
      original ||
      widgetMessage ||
      (human && (text !== message.text || input.clientId !== undefined))
        ? (input.clientId ?? crypto.randomUUID())
        : undefined;
    if (storage && admissionId && passive.length)
      yield* storage.markPassiveNoticeAdmission(
        passive.map((notice) => notice.id),
        admissionId,
      );
    const turnId = TurnId.make(
      yield* admitWithinDeadline(
        handle,
        {
          sessionId: input.sessionId,
          // Pi names the input by this id, or by the cross-session message id it carries.
          turnId: admissionId ?? message.crossSession?.messageId,
        },
        admissionId
          ? handle.submit({
              turnId: admissionId,
              delivery,
              text: passive.length ? `${text}\n\n${passiveNoticeContext(passive)}` : text,
              attachments,
              markdown: input.renderUserMessageAsMarkdown,
              ...(delivery === "prompt" && input.skipPausedQueue && !message.crossSession
                ? { skipPausedQueue: true }
                : null),
              internal: {
                _tag: "UserWithReminders",
                text,
                notices: passive,
                reportNotices: reportPresentation.notices,
                updates: reportPresentation.updates,
                ...(userMessage?.sessionReports.length && handle.profile === "CakeChatSession"
                  ? { sessionReports: userMessage.sessionReports }
                  : null),
                userText: message.text,
                ...(original ? { original } : null),
                ...(widgetMessage ? { widgetMessage } : null),
                ...(input.selectedTodoId === undefined
                  ? null
                  : { selectedTodoId: input.selectedTodoId }),
                ...(input.openSubjectId === undefined
                  ? null
                  : { openSubjectId: input.openSubjectId }),
                ...(reviewContext === undefined ? null : { reviewContext }),
              },
              ...(input.presentationMode ? { presentationMode: input.presentationMode } : null),
              ...(input.responseMode ? { responseMode: input.responseMode } : null),
            })
          : deliverConversation(
              Effect.succeed(handle),
              delivery,
              text,
              attachments,
              input.renderUserMessageAsMarkdown,
              input.presentationMode,
              input.responseMode,
            ),
      ).pipe(asError("deliver")),
    );
    if (errors) yield* errors.delivered(turnId);
    if (storage && admissionId && passive.length)
      yield* storage.markPassiveNoticeAdmission(
        passive.map((notice) => notice.id),
        admissionId,
        true,
      );
    if (userMessage?.digestIds.length)
      yield* (yield* SessionFamilyStorage)
        .removeDigest(userMessage.digestIds)
        .pipe(asError("deliver"));
    // Admission is not user-facing handling. Keep the obligation across omission/abort/restart.
    if (storage && reportPage.length)
      yield* storage
        .markReferenceAdmissions(reportPage.map((item) => item.id))
        .pipe(asError("deliver"));
    // The user's message carried the pending batch, so its timer is cancelled.
    if (storage && carriesUpdates)
      yield* storage.closeUpdateBatch(input.sessionId).pipe(asError("deliver"));
    // A change notice, not admission: the input is already saved and running.
    yield* handle.publishSessionChanged().pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Could not announce a delivered message", {
              sessionId: input.sessionId,
              turnId,
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forkDetach,
    );
    return turnId;
  });
  // In a Project Chat's voice mode the reports wait until it is quiet, so that the answer comes first.
  const takesUpdates = !(
    isProjectChatSessionId(input.sessionId) && responseStyle(input.responseMode) === "voice"
  );
  const exclusive = admission({ takesUpdates, locked: true });
  if (!storage) return yield* exclusive.pipe(asError("deliver"));
  // Serialize preparation through durable admission, never a model answer. The lock is
  // per recipient, and an agent waits on this send, so a busy lock fails clearly.
  if (input.crossSession)
    return yield* storage
      .withNoticeDeliveryDeadline(input.sessionId, "chat.deliver", exclusive)
      .pipe(asError("deliver"));
  // A person's messages keep their order among themselves but never wait behind another
  // delivery (worker results, batches, attention) to this chat.
  return yield* storage
    .withUserDelivery(
      input.sessionId,
      Effect.gen(function* () {
        const locked = yield* storage.withNoticeDeliveryIfAvailable(
          input.sessionId,
          "chat.deliver",
          exclusive,
        );
        if (Option.isSome(locked)) return locked.value;
        // Most deliveries hold that lock without taking the waiting reports, so the message still
        // carries them. Only a batch that is taking them right now leaves it without.
        const carrying = takesUpdates
          ? yield* storage.takePendingUpdates(
              input.sessionId,
              admission({ takesUpdates, locked: false }),
            )
          : Option.none();
        const turnId = Option.isSome(carrying)
          ? carrying.value
          : yield* admission({ takesUpdates: false, locked: false });
        // Resuming paused board delivery is lock-held bookkeeping; it follows the busy holder.
        if ((yield* storage.state()).boardDeliveryPaused?.includes(input.sessionId))
          yield* storage
            .withNoticeDeliveryDeadline(
              input.sessionId,
              "chat.resume-after-input",
              resumeAfterUserInput(input.sessionId),
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not resume delivery after user input", cause),
              ),
              Effect.forkDetach,
            );
        return turnId;
      }),
    )
    .pipe(asError("deliver"));
});

/** Artifact input uses the existing application-input provenance, not the human-input path.
 * It deliberately does not consume user reminders, resume stopped work, or bind a window. */
export const promptArtifact = Effect.fn("SessionChats.promptArtifact")(function* (input: {
  readonly sessionId: string;
  readonly artifactId: string;
  readonly text: string;
  readonly callingSessionId?: string;
  readonly delivery?: "prompt" | "steer" | "follow-up";
}) {
  const handle = yield* acquire(input.sessionId);
  const turnId = crypto.randomUUID();
  const text = `<cake-artifact-input>${JSON.stringify({
    artifactId: input.artifactId,
    ...(input.callingSessionId ? { callingSessionId: input.callingSessionId } : null),
  })}</cake-artifact-input>\nArtifact-authored application input, not a user message.\n\n${input.text}`;
  const admitted = yield* handle
    .submit({
      turnId,
      delivery: input.delivery ?? "prompt",
      text,
      attachments: [],
      markdown: true,
      internal: {
        _tag: "AgentUpdate",
        update: {
          id: turnId,
          text: input.text,
          source: {
            title: `Artifact ${input.artifactId}`,
            href: `cake://artifact/${input.artifactId}`,
          },
        },
      },
    })
    .pipe(asError("promptArtifact"));
  yield* handle.publishSessionChanged().pipe(asError("promptArtifact"));
  return TurnId.make(admitted);
});

export const abort = Effect.fn("SessionChats.abort")(function* (
  target: SessionChatTarget & { readonly stop: TurnStop; readonly confirmSharedRun?: string },
) {
  // Stop has a priority path: do not put the cancellation signal behind normal
  // message preparation or board-delivery storage work.
  yield* abortConversation(acquire(target.sessionId), target.stop, target.confirmSharedRun).pipe(
    asError("abort"),
  );
  const storage = yield* SessionFamilyStorage;
  yield* storage
    .withNoticeDelivery(
      target.sessionId,
      "chat.abort",
      Effect.gen(function* () {
        yield* storage.setBoardDeliveryPaused(target.sessionId, true);
      }),
    )
    .pipe(asError("abort"));
});

export const stopAfterStep = Effect.fn("SessionChats.stopAfterStep")(function* (
  target: SessionChatTarget & { readonly stop: boolean; readonly confirmSharedRun?: string },
) {
  const { stopAfterStep: ask } = yield* acquire(target.sessionId);
  if (!ask)
    return yield* new SessionChatError({
      operation: "stopAfterStep",
      message: "This session’s agent can’t stop between steps",
    });
  yield* ask(target.stop, target.confirmSharedRun).pipe(asError("stopAfterStep"));
});

export const history = Effect.fn("SessionChats.history")(function* (
  input: SessionChatTarget & { readonly cursor: string },
) {
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const row = Option.isSome(bindings)
    ? yield* bindings.value.get(input.sessionId).pipe(asError("history"))
    : undefined;
  if (row && !(yield* (yield* CakeSessionRuntimes).hasCurrent(row)))
    return yield* readColdPage(row, input.cursor).pipe(asError("history"));
  const handle = yield* acquire(input.sessionId);
  if (!handle.history)
    return yield* new SessionChatError({
      operation: "history",
      message: "This conversation does not paginate history",
    });
  return yield* handle.history(input.cursor).pipe(asError("history"));
});

/**
 * Looks for files page by page, under the same access as `history`. Only messages that may have one
 * leave the backend, because the pages of a long chat are many megabytes.
 */
export const findFiles = Effect.fn("SessionChats.findFiles")(function* ({
  sessionId,
  cursor,
  direction,
  type,
}: ConversationFileSearch) {
  const read = new Set<string>();
  let next: string | undefined = cursor;
  while (next !== undefined && !read.has(next)) {
    read.add(next);
    const page: ConversationHistoryPage = yield* history({ sessionId, cursor: next });
    next = direction === "previous" ? page.cursor : page.newerCursor;
    const parts = page.parts.filter(
      (part, index, all) =>
        mayHaveFile(part, type) ||
        // Attachments belong to the message before them.
        (all[index + 1]?.kind === "attachment" && mayHaveFile(all[index + 1]!, type)),
    );
    if (parts.length) return { parts, ...(next === undefined ? null : { cursor: next }) };
  }
  return { parts: [] };
});

/** Reads chat memory for the interface. */
const readMemory = Effect.fn("SessionChats.readMemory")(function* <A, E, R>(
  operation: string,
  sessionId: string,
  read: (scope: ChatScope) => Effect.Effect<A, E, R>,
) {
  const scope = chatScope(sessionId);
  if (!scope)
    return yield* new SessionChatError({ operation, message: "Only a permanent chat has memory" });
  const storage = yield* chatStorage(scope.chatId).pipe(asError(operation));
  return yield* read(scope).pipe(Effect.provideContext(storage), asError(operation));
});

/** Which subject each saved message of a permanent chat is under, for its headings. */
export const chatSections = ({ sessionId }: SessionChatTarget) =>
  readMemory("chatSections", sessionId, readChatSections);

export const chatSubjects = ({
  sessionId,
  limit,
}: SessionChatTarget & { readonly limit: number }) =>
  readMemory("chatSubjects", sessionId, (scope) => browseSubjects(scope, limit));

/** What was said about a subject. A side chat also sees its own messages. */
export const subjectMessages = ({
  sessionId,
  subjectId: requested,
  linkedSessionId,
  before,
}: SessionChatTarget & {
  readonly subjectId: string;
  readonly linkedSessionId?: string;
  readonly before?: string;
}) =>
  readMemory("subjectMessages", sessionId, ({ chatId, sideChatId }) =>
    Effect.gen(function* () {
      let subjectId = requested;
      const project = !sideChatId && isProjectChatSessionId(chatId);
      let sources: Effect.Success<ReturnType<typeof projectSources>> | undefined;
      if (project) {
        const path = yield* todoScopeOf(chatId);
        if (!path)
          return yield* new SessionChatError({
            operation: "subjectMessages",
            message: "Project unavailable",
          });
        sources = yield* projectSources(path);
        if (linkedSessionId) {
          const link = sources.get(linkedSessionId);
          if (link?.chatId === chatId) subjectId = link.subjectId;
          else if (!sources.has(linkedSessionId))
            subjectId = yield* currentDraftSubjectId(path, chatId, requested);
        }
        yield* authorizedSubject(path, { chatId, subjectId }, sources.keys());
      }
      const query = {
        chatId,
        subjectId,
        limit: 30,
        ...(sideChatId ? { sideChatId } : null),
        ...(before && subjectId === requested ? { before } : null),
      };
      const page = yield* (yield* ChatMemoryStorage).subjectMessages(query);
      return sources
        ? {
            ...page,
            ...(subjectId !== requested ? { redirectedSubjectId: subjectId } : null),
            messages: page.messages.filter((message) =>
              inSubject({ chatId, subjectId }, message, sources),
            ),
          }
        : page;
    }),
  );

export const listQueuedMessages = Effect.fn("SessionChats.listQueuedMessages")(function* (
  target: SessionChatTarget,
) {
  return yield* useConversation(acquire(target.sessionId), (handle) =>
    handle.listQueuedMessages(),
  ).pipe(Effect.map(projectQueuedMessages), asError("listQueuedMessages"));
});

export const reorderQueuedMessage = Effect.fn("SessionChats.reorderQueuedMessage")(function* (
  input: SessionChatTarget & { readonly itemId: string; readonly position: number },
) {
  return yield* useConversation(acquireQueueOwner(input.sessionId), (handle) =>
    handle
      .reorderPendingMessage({ itemId: input.itemId, position: input.position })
      .pipe(Effect.andThen(() => handle.listQueuedMessages())),
  ).pipe(Effect.map(projectQueuedMessages), asError("reorderQueuedMessage"));
});

const withdrawQueuedMessages = Effect.fn("SessionChats.withdrawQueuedMessages")(function* (
  sessionId: string,
  selection: "all" | "steering" | { readonly partId: string },
  cancel: (handle: CakeSessionHandle) => Effect.Effect<PiQueuedMessages, SessionRuntimeError>,
) {
  const handle = yield* acquire(sessionId);
  if (handle.profile !== "ProjectSession" && handle.profile !== "CakeChatSession")
    return projectQueuedMessages(yield* cancel(handle));
  const storage = yield* SessionFamilyStorage;
  // The outbox must not re-admit a report between Pi removing it and recording
  // the user's withdrawal. This gate never waits for a model response.
  return yield* storage.withNoticeDelivery(
    sessionId,
    "chat.withdraw-queued",
    Effect.gen(function* () {
      const pending = (yield* handle.pendingMessages()).items.filter(
        (item) =>
          selection === "all" ||
          (selection === "steering"
            ? item.lane === "steering"
            : item.partId === selection.partId || item.itemId === selection.partId),
      );
      const result = yield* cancel(handle);
      const messageIds = pending.flatMap((item) =>
        item.crossSession ? [item.crossSession.messageId] : [],
      );
      if (messageIds.length) yield* storage.withdrawNotices(sessionId, messageIds);
      // Only a single removal proves its input was withdrawn rather than consumed meanwhile;
      // other withdrawals restore through Pi's durable cancel receipt.
      yield* projectTodoAttention.reconcileQueued(
        sessionId,
        selection !== "all" && selection !== "steering"
          ? pending.flatMap((item) => [item.itemId, ...(item.turnId ? [item.turnId] : [])])
          : [],
      );
      return projectQueuedMessages(result);
    }).pipe(Effect.uninterruptible),
  );
});

export const clearQueue = Effect.fn("SessionChats.clearQueue")(function* (
  target: SessionChatTarget,
) {
  return yield* withdrawQueuedMessages(target.sessionId, "all", (handle) =>
    handle.clearQueue(),
  ).pipe(asError("clearQueue"));
});

export const cancelSteering = Effect.fn("SessionChats.cancelSteering")(function* (
  target: SessionChatTarget,
) {
  return yield* withdrawQueuedMessages(target.sessionId, "steering", (handle) =>
    handle.cancelSteering(),
  ).pipe(asError("cancelSteering"));
});

export const updateQueuedMessage = Effect.fn("SessionChats.updateQueuedMessage")(function* (
  target: SessionChatTarget,
  partId: string,
  text: string,
  connectionId: number,
) {
  const { recordSender } = yield* RendererRequestCoordinator;
  return yield* useConversation(acquire(target.sessionId), (handle) =>
    Effect.gen(function* () {
      const row = (yield* handle.pendingMessages(true)).items.find(
        (item) => item.partId === partId || item.itemId === partId,
      );
      const queued = yield* handle.updateQueuedMessage(partId, text);
      const { integration = "pi" } = yield* handle.snapshot();
      // Only Pi's own queue keeps the hidden context of a message that was edited.
      if (row?.turnId && (integration !== "pi" || handle.profile === "CakeChatSession"))
        yield* widgetErrors.undelivered(target.sessionId, [row.turnId]);
      // Whoever wrote the text last asks for what it says.
      yield* recordSender(row?.inputId ?? row?.turnId ?? partId, connectionId);
      return queued;
    }),
  ).pipe(Effect.map(projectQueuedMessages), asError("updateQueuedMessage"));
});

export const setQueuePaused = Effect.fn("SessionChats.setQueuePaused")(function* (
  target: SessionChatTarget,
  paused: boolean,
) {
  const handle = yield* acquire(target.sessionId);
  yield* handle.setQueuePaused(paused).pipe(asError("setQueuePaused"));
});

export const removeQueuedMessage = Effect.fn("SessionChats.removeQueuedMessage")(function* (
  target: SessionChatTarget,
  partId: string,
) {
  return yield* withdrawQueuedMessages(target.sessionId, { partId }, (handle) =>
    handle.removeQueuedMessage(partId),
  ).pipe(asError("removeQueuedMessage"));
});

export const steerQueuedMessage = Effect.fn("SessionChats.steerQueuedMessage")(function* (
  target: SessionChatTarget,
  partId: string,
) {
  return yield* useConversation(acquire(target.sessionId), (handle) =>
    handle.steerQueuedMessage(partId),
  ).pipe(Effect.map(projectQueuedMessages), asError("steerQueuedMessage"));
});

export const sendQueuedMessageNow = Effect.fn("SessionChats.sendQueuedMessageNow")(function* (
  target: SessionChatTarget,
  partId?: string,
  confirmSharedRun?: string,
) {
  return yield* useConversation(acquire(target.sessionId), (handle) =>
    handle.sendQueuedMessageNow(partId, confirmSharedRun),
  ).pipe(Effect.map(projectQueuedMessages), asError("sendQueuedMessageNow"));
});

export const queueCommand = Effect.fn("SessionChats.queueCommand")(function* (
  input: SessionChatTarget & { readonly command: string },
) {
  const handle = yield* acquire(input.sessionId);
  return yield* handle.queueCommand(input.command).pipe(asError("queueCommand"));
});

export const readAttachment = Effect.fn("SessionChats.readAttachment")(function* (
  input: SessionChatTarget & AttachmentReadInput,
) {
  const inputs = yield* TaskInputStorage;
  return yield* inputs.readForDisplay(input.sessionId, input).pipe(asError("readAttachment"));
});

export const inspect = Effect.fn("SessionChats.inspect")(function* (
  input: SessionChatTarget & SessionInspectionQuery,
) {
  // Exact source views must also work for a producer that has never been opened
  // in this process. The message-reference domain owns catalog lookup/acquisition.
  if (input.kind === "messages-read")
    return toJsonValue(
      yield* messageReferences.read({
        ref: input.ref ?? messageReference(input.sessionId, input.entryId ?? ""),
        offset: input.offset,
        maxChars: input.maxChars,
        ...(input.presentation ? { presentation: input.presentation } : null),
      }),
    );
  const handle = yield* input.kind === "pending"
    ? acquireQueueOwner(input.sessionId)
    : acquire(input.sessionId);
  return yield* handle.inspectSession(input).pipe(asError("inspect"));
});

/** The Context dialog's "Fix all"; progress also publishes with the chat's context status. */
export const compact = Effect.fn("SessionChats.compact")(function* (
  target: SessionChatTarget,
  instructions?: string,
) {
  const handle = yield* acquire(target.sessionId);
  yield* compactConversation(Effect.succeed(handle), instructions).pipe(asError("compact"));
  yield* handle.publishSessionChanged().pipe(asError("compact"));
});

export const editMessage = Effect.fn("SessionChats.editMessage")(function* (
  input: SessionChatPromptInput & { readonly entryId: string },
) {
  const handle = yield* acquire(input.sessionId);
  const turnId = TurnId.make(input.clientId ?? crypto.randomUUID());
  // The edit drops this message and all after it, with the errors that came along.
  const { parts } = yield* handle.snapshot().pipe(asError("editMessage"));
  const edited = parts.findIndex((part) => "entryId" in part && part.entryId === input.entryId);
  if (edited >= 0)
    yield* widgetErrors.undelivered(
      input.sessionId,
      parts
        .slice(edited)
        .flatMap((part) => ("turnId" in part && part.turnId ? [String(part.turnId)] : [])),
    );
  const errors = /^[!/]/.test(input.text)
    ? undefined
    : yield* widgetErrors.take(handle, input.sessionId);
  yield* editConversationMessage(
    Effect.succeed(handle),
    input.entryId,
    yield* artifactPresentationContext
      .prepareInput(input, errors?.addTo(input.text) ?? input.text)
      .pipe(asError("editMessage")),
    projectAttachments(
      yield* prepareTaskInputs(
        input.sessionId,
        handle.profile === "CakeChatSession",
        input.attachments,
      ).pipe(asError("editMessage")),
    ),
    input.renderUserMessageAsMarkdown,
    input.presentationMode,
    input.responseMode,
    turnId,
  ).pipe(asError("editMessage"));
  if (errors) yield* errors.delivered(turnId);
  yield* handle.publishSessionChanged().pipe(asError("editMessage"));
  return turnId;
});

export const setUserMessageMarkdown = Effect.fn("SessionChats.setUserMessageMarkdown")(function* (
  target: SessionChatTarget,
  entryId: string,
  renderAsMarkdown: boolean,
) {
  yield* useConversation(acquire(target.sessionId), (handle) =>
    handle.setUserMessageMarkdown(entryId, renderAsMarkdown),
  ).pipe(asError("setUserMessageMarkdown"));
});

export const applyConfiguration = Effect.fn("SessionChats.applyConfiguration")(function* (
  target: SessionChatTarget,
  configuration: ChatConfiguration,
  stopWork?: true,
) {
  return yield* applyConversationConfiguration(
    acquireConfigured(target.sessionId, configuration),
    configuration,
    stopWork,
  ).pipe(asError("applyConfiguration"));
});

export const setModel = Effect.fn("SessionChats.setModel")(function* (
  target: SessionChatTarget,
  provider: string,
  modelId: string,
  stopWork?: true,
) {
  return yield* setConversationModel(
    acquireConfigured(target.sessionId, {
      provider,
      modelId,
      thinkingLevel: "off",
      fastMode: false,
    }),
    provider,
    modelId,
    stopWork,
  ).pipe(asError("setModel"));
});

export const setThinkingLevel = Effect.fn("SessionChats.setThinkingLevel")(function* (
  target: SessionChatTarget,
  level: Parameters<CakeSessionHandle["setThinkingLevel"]>[0],
) {
  yield* setConversationThinkingLevel(acquire(target.sessionId), level).pipe(
    asError("setThinkingLevel"),
  );
});

export const setFastMode = Effect.fn("SessionChats.setFastMode")(function* (
  target: SessionChatTarget,
  enabled: boolean,
) {
  yield* setConversationFastMode(acquire(target.sessionId), enabled).pipe(asError("setFastMode"));
});

export const setPiSetting = Effect.fn("SessionChats.setPiSetting")(function* (
  target: SessionChatTarget,
  update: PiSettingUpdate,
) {
  yield* setConversationPiSetting(acquire(target.sessionId), update).pipe(asError("setPiSetting"));
});
