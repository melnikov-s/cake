import { Effect, Option, Schema } from "effect";
import { messageReference } from "../../contracts/conversations/message-reference";
import { snapshotPromptFiles } from "../../services/filesystem/prompt-files";
import {
  immediateDelivery,
  SessionMessageDeliveryOptions,
} from "../../contracts/conversations/session-message-delivery";
import { widgetReadsResults } from "../../contracts/widgets/widget-address";
import { acquireBySessionId } from "../discussion-sessions/discussionSessions";
import {
  isCakeChatSessionId,
  isPermanentChatId,
  isProjectChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";
import { permanentChatTitle, registeredProjectChat } from "../cake-chats/cakeChatLocations";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import * as discussionReferences from "../discussion-sessions/discussionSessionReferences";
import type { AgentControlCaller } from "./agentControl";
import type { BackendAgentInvocation } from "../../contracts/application/backend-agent-control";
import {
  crossSessionContextSnapshot,
  parseCrossSessionMessage,
  type CrossSessionMessageMetadata,
} from "../../contracts/conversations/cross-session-message";
import {
  deriveCrossSessionDeliveryStatus,
  type CoordinationThread,
  type CoordinationMessage,
} from "../../contracts/conversations/cross-session-coordination";
import { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type { FamilyTurn } from "../../contracts/session-families/session-family-document";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import * as metadata from "../project-sessions/projectSessionMetadata";
import * as sessionReferences from "../project-sessions/sessionReferences";
import * as projectSessions from "../project-sessions/projectSessionOperations";
import { admitMessage } from "../automations/automationMessages";
import * as sessionChats from "../conversations/sessionChats";
import { toJsonValue } from "../../utils/to-json-value";

const context = Effect.fn("AgentControl.context")(function* (sessionId: string) {
  const sessions = yield* CakeSessionRuntimes;
  return yield* Effect.scoped(
    sessions.acquireSession(sessionId).pipe(
      Effect.flatMap((handle) => handle.snapshot()),
      Effect.map((snapshot) => crossSessionContextSnapshot(snapshot.usage?.context)),
      Effect.catch(() => Effect.succeed({ usedTokens: null, windowTokens: null })),
    ),
  );
});

/** Permanent FYI destinations are verified without opening a runtime. */
const passiveSessionTarget = Effect.fn("AgentControl.passiveSessionTarget")(function* (
  sessionId: string,
) {
  if (isProjectChatSessionId(sessionId))
    return {
      workingDirectory: (yield* registeredProjectChat(sessionId)).path,
      title: yield* permanentChatTitle(sessionId),
    };
  if (isCakeChatSessionId(sessionId)) {
    const configuration = Option.getOrUndefined(yield* Effect.serviceOption(CakeChatConfiguration));
    return {
      workingDirectory: configuration?.location.workingDirectory,
      title: yield* permanentChatTitle(sessionId),
    };
  }
  if (isCakeChatSideChatId(sessionId)) {
    const live = yield* (yield* CakeSessionRuntimes)
      .acquireSession(sessionId)
      .pipe(
        Effect.catch((error) =>
          error.operation === "acquireSession" && error.message.includes("has not been assembled")
            ? Effect.succeed(undefined)
            : Effect.fail(error),
        ),
      );
    if (live?.profile === "DiscussionSession")
      return { workingDirectory: (yield* live.snapshot()).workspacePath, title: "Side chat" };
    const { record } = yield* discussionReferences.lookup(sessionId);
    return { workingDirectory: record.workingDirectory, title: "Side chat" };
  }
  return undefined;
});

const threadView = Effect.fn("AgentControl.threadView")(function* (thread: CoordinationThread) {
  const sessions = yield* CakeSessionRuntimes;
  const coordination = yield* SessionCoordination;
  for (const message of thread.messages) {
    if (message.delivery === "fyi") {
      const notice = (yield* (yield* SessionFamilyStorage).state()).passiveNotices?.find(
        (item) => item.id === message.messageId,
      );
      // The notice marker proves admission, not transcript projection or execution.
      message.status = notice?.delivered ? "accepted" : "deferred";
      continue;
    }
    if (message.status === "failed" || message.status === "canceled") continue;
    const outcome = yield* coordination.outcome(message);
    const current = yield* Effect.scoped(
      sessions.acquireSession(message.targetSessionId).pipe(
        Effect.flatMap((handle) =>
          Effect.gen(function* () {
            return { snapshot: yield* handle.snapshot(), active: yield* handle.currentTurnIds() };
          }),
        ),
        Effect.catch(() => Effect.succeed(undefined)),
      ),
    );
    if (!current) {
      if (outcome)
        message.status = deriveCrossSessionDeliveryStatus(message.delivery, {
          messageState: "missing",
          turnState: outcome,
          assistantResponseProjected: false,
        });
      continue;
    }
    const { snapshot, active } = current;
    const index = snapshot.parts.findIndex(
      (part) => part.kind === "text" && part.crossSession?.messageId === message.messageId,
    );
    const part = snapshot.parts[index];
    message.status = deriveCrossSessionDeliveryStatus(message.delivery, {
      messageState:
        part?.kind === "text" && part.deliveryState ? "queued" : part ? "projected" : "missing",
      turnState: outcome ?? (active.includes(message.turnId) ? "active" : "unknown"),
      assistantResponseProjected:
        index >= 0 &&
        snapshot.parts
          .slice(index + 1)
          .some((part) => part.kind === "text" && part.role === "assistant"),
    });
  }
  const participants = yield* Effect.forEach(thread.participants, (sessionId) =>
    metadata.lookup({ sessionId }).pipe(
      Effect.map((session) => ({
        sessionId,
        title: session.title,
        projectName: session.projectName,
        workingDirectory: session.workingDirectory,
      })),
      Effect.catch(() =>
        Effect.succeed({
          sessionId,
          title: "Session",
          projectName: "Unknown project",
          workingDirectory: "Unknown working directory",
        }),
      ),
    ),
  );
  return {
    threadId: thread.threadId,
    state: thread.state,
    participants,
    messageCount: thread.messages.length,
    maxMessages: thread.maxMessages,
    messages: thread.messages.map((message) => ({ ...message })),
  };
});

/** A session without a runtime executes nothing. */
const executingTurnIds = Effect.fn("AgentControl.executingTurnIds")(function* (sessionId: string) {
  return yield* (yield* CakeSessionRuntimes).acquireSession(sessionId).pipe(
    Effect.flatMap((handle) => handle.currentTurnIds()),
    Effect.catch((error) =>
      error.operation === "acquireSession" ? Effect.succeed([]) : Effect.fail(error),
    ),
  );
});

/** The unanswered request that a message from its recipient answers. */
const owedRequest = Effect.fn("AgentControl.owedRequest")(function* (
  sessionId: string,
  { threadId, replyToMessageId }: { threadId?: string; replyToMessageId?: string },
) {
  const families = yield* SessionFamilyStorage;
  if (!threadId && !replyToMessageId)
    return yield* families.pendingResponseRequest(sessionId, yield* executingTurnIds(sessionId));
  return (yield* families.state()).turns.findLast(
    (turn) =>
      turn.sessionId === sessionId &&
      !turn.reported &&
      (replyToMessageId
        ? turn.requestMessageId === replyToMessageId
        : // A session's first message has one ID for both, so agents also pass message IDs here.
          turn.threadId === threadId || turn.requestMessageId === threadId),
  );
});

/**
 * The thread of a request, with the request in it. Only messages sent from this module are stored
 * in threads. Session creation, delegated sessions and families journal just the owed answer.
 */
const threadOfRequest = Effect.fn("AgentControl.threadOfRequest")(function* (
  request: FamilyTurn,
  maxMessages: number | undefined,
) {
  const coordination = yield* SessionCoordination;
  const { senderSessionId, sessionId: targetSessionId, requestMessageId: messageId } = request;
  const stored = yield* coordination.get(request.threadId);
  const usable =
    stored?.state === "open" &&
    stored.participants.includes(senderSessionId) &&
    stored.participants.includes(targetSessionId);
  // Another owner can have used this thread ID before: a session's first ID outlives its owner.
  const thread = usable
    ? stored
    : yield* coordination.create(
        senderSessionId,
        targetSessionId,
        maxMessages,
        stored ? undefined : request.threadId,
      );
  if (!thread.messages.some((message) => message.messageId === messageId))
    yield* coordination.record(thread, {
      messageId,
      senderSessionId,
      targetSessionId,
      turnId: request.turnId,
      delivery: "prompt",
      status: "accepted",
    });
  return thread;
});

const lostThread =
  "Cake has no such thread for this session. Its message was already answered or withdrawn, or asked for no response. To write anyway, use sessions.send with the recipient's sessionId, without threadId and replyToMessageId; that starts a new thread.";

const closedThread =
  "That session thread is closed. To write anyway, use sessions.send with the recipient's sessionId, without threadId; that starts a new thread.";

export const invoke = Effect.fn("AgentSessionMessaging.invoke")(function* (
  invocation: Extract<
    BackendAgentInvocation,
    { name: "sessions.send" | "sessions.reply" | "sessions.thread" | "sessions.close-thread" }
  >,
  caller: AgentControlCaller,
) {
  if (invocation.name === "sessions.send" || invocation.name === "sessions.reply")
    yield* Schema.decodeUnknownEffect(SessionMessageDeliveryOptions)(invocation.arguments);
  const coordination = yield* SessionCoordination;
  const { name: command, arguments: input } = invocation;
  const text =
    invocation.name === "sessions.send" || invocation.name === "sessions.reply"
      ? invocation.arguments.promptFiles === undefined
        ? invocation.arguments.text
        : yield* snapshotPromptFiles({
            text: invocation.arguments.text,
            promptFiles: invocation.arguments.promptFiles,
            senderSessionId: caller.sessionId,
            workingDirectory: caller.workingDirectory ?? caller.projectPath,
          })
      : "";
  const fail = (error: string) => toJsonValue({ ok: false, command, error });
  const given = input.threadId ? yield* coordination.get(input.threadId) : undefined;
  const participates = given?.participants.includes(caller.sessionId) ?? false;
  if (invocation.name === "sessions.thread" || invocation.name === "sessions.close-thread") {
    const thread = yield* coordination.find(caller.sessionId, input.threadId);
    if (!thread)
      return fail(
        given
          ? "The calling session is not in that thread."
          : "Cake has no such thread for this session. Use sessions.read with the other session's ID to see its messages.",
      );
    if (invocation.name === "sessions.close-thread") yield* coordination.close(thread);
    const view = yield* threadView(thread);
    return toJsonValue({
      ok: true,
      command,
      thread: view,
      ...(invocation.name === "sessions.close-thread" ? { status: "closed" } : null),
    });
  }
  const args = invocation.arguments;
  if (participates && given?.state === "closed") return fail(closedThread);
  const sendTarget =
    invocation.name === "sessions.send"
      ? yield* sessionReferences.messageTarget(invocation.arguments.sessionId, caller.sessionId)
      : undefined;
  const request =
    sendTarget === undefined || args.threadId || args.replyToMessageId
      ? yield* owedRequest(caller.sessionId, args)
      : undefined;
  const owed =
    request &&
    (sendTarget === undefined || sendTarget === request.senderSessionId) &&
    (!participates || given?.threadId === request.threadId)
      ? request
      : undefined;
  if (!owed && given && !participates) return fail("The calling session is not in that thread.");
  if (!owed && args.threadId && !given) return fail(lostThread);
  const existing =
    !owed && sendTarget === undefined
      ? yield* coordination.find(caller.sessionId, args.threadId)
      : given;
  const recipient =
    sendTarget ??
    owed?.senderSessionId ??
    existing?.participants.find((id) => id !== caller.sessionId);
  if (!recipient) return fail(existing ? "The thread has no reply target." : lostThread);
  const send = sendMessage(invocation, caller, text, recipient, existing, owed);
  // A passive delivery never opens a runtime. Reserve the recipient before writing
  // even the thread receipt and keep it through persistence of the notice.
  if (args.delivery === "fyi" && !isPermanentChatId(recipient)) {
    const bindings = yield* Effect.serviceOption(SessionBindingStorage);
    if (Option.isSome(bindings))
      return yield* bindings.value.withAdmission(recipient, "write", send);
  }
  return yield* send;
});

const sendMessage = Effect.fn("AgentSessionMessaging.sendMessage")(function* (
  invocation: Extract<BackendAgentInvocation, { name: "sessions.send" | "sessions.reply" }>,
  caller: AgentControlCaller,
  text: string,
  targetSessionId: string,
  existing: CoordinationThread | undefined,
  request: FamilyTurn | undefined,
) {
  const coordination = yield* SessionCoordination;
  const { name: command, arguments: args } = invocation;
  const fail = (error: string) => toJsonValue({ ok: false, command, error });
  if (caller.kind === "widget" && (args.resultDelivery ?? "ignore") !== "ignore")
    return fail(widgetReadsResults);
  let thread = existing;
  let replyToMessageId = args.replyToMessageId;
  if (request) {
    thread = yield* threadOfRequest(
      request,
      invocation.name === "sessions.send" ? invocation.arguments.maxMessages : undefined,
    );
    if (invocation.name === "sessions.reply") replyToMessageId = request.requestMessageId;
  }
  if (thread?.state === "closed") return fail(closedThread);
  if (invocation.name === "sessions.send") {
    if (
      thread &&
      invocation.arguments.maxMessages !== undefined &&
      invocation.arguments.maxMessages !== thread.maxMessages
    )
      return fail("The existing thread has a different message limit.");
    if (targetSessionId === caller.sessionId)
      return fail("A session thread requires two different sessions.");
    if (!thread)
      thread = yield* coordination.create(
        caller.sessionId,
        targetSessionId,
        invocation.arguments.maxMessages,
      );
  } else {
    if (!thread) return fail(lostThread);
    const inbound = [...thread.messages]
      .reverse()
      .filter(
        (message) =>
          message.senderSessionId === targetSessionId &&
          message.targetSessionId === caller.sessionId,
      );
    if (replyToMessageId && !inbound.some((message) => message.messageId === replyToMessageId))
      return fail("The reply target is not an inbound thread message.");
    replyToMessageId ??= inbound[0]?.messageId;
    if (!replyToMessageId) return fail("There is no matching message to reply to.");
  }
  if (targetSessionId === caller.sessionId)
    return fail("A session thread requires two different sessions.");
  if (!thread.participants.includes(targetSessionId))
    return fail("The target is not in that thread.");
  if (thread.maxMessages !== undefined && thread.messages.length >= thread.maxMessages) {
    yield* coordination.close(thread);
    return fail("That session thread reached its message limit.");
  }
  // A reply answers a chat that was already awake.
  if (invocation.name === "sessions.send" && args.delivery !== "fyi") {
    const admitted = yield* Effect.result(admitMessage(caller.sessionId, targetSessionId));
    if (admitted._tag === "Failure") return fail(admitted.failure.message);
  }
  const sessions = yield* CakeSessionRuntimes;
  const passiveTarget =
    args.delivery === "fyi" ? yield* passiveSessionTarget(targetSessionId) : undefined;
  const nativeSideChat = isCakeChatSideChatId(targetSessionId);
  const sideChat = passiveTarget
    ? undefined
    : nativeSideChat
      ? yield* acquireBySessionId(targetSessionId).pipe(
          Effect.flatMap((handle) => handle.snapshot()),
        )
      : yield* sessions.acquireSession(targetSessionId).pipe(
          Effect.flatMap((handle) =>
            handle.profile === "DiscussionSession" ? handle.snapshot() : Effect.succeed(undefined),
          ),
          Effect.catch((error) =>
            error.operation === "acquireSession" ? Effect.succeed(undefined) : Effect.fail(error),
          ),
        );
  const chatTarget =
    sideChat ??
    (!passiveTarget && isCakeChatSessionId(targetSessionId)
      ? yield* (yield* cakeChatTargets.acquireAvailable(targetSessionId)).snapshot()
      : undefined);
  const target =
    passiveTarget ??
    (chatTarget
      ? {
          workingDirectory: chatTarget.workspacePath,
          title: sideChat ? "Side chat" : yield* permanentChatTitle(targetSessionId),
        }
      : yield* metadata.lookup({ sessionId: targetSessionId }));
  if (!chatTarget && args.delivery !== "fyi")
    yield* projectSessions.prepareAgentCommand({ sessionId: targetSessionId });
  const status =
    args.delivery === "fyi"
      ? undefined
      : (chatTarget ??
        (yield* (yield* CakeSessionRuntimes).currentStatus({
          ...(yield* metadata.findLocation({ sessionId: targetSessionId })),
          sessionId: targetSessionId,
        })));
  const delivery = immediateDelivery(status?.streaming, args.delivery);
  const resultDelivery =
    delivery === "fyi"
      ? "ignore"
      : (args.resultDelivery ?? (caller.kind === "widget" ? "ignore" : "notification"));
  const expectsResponse = resultDelivery !== "ignore";
  const messageId = crypto.randomUUID();
  const sequence = thread.messages.length + 1;
  const metadataValue: CrossSessionMessageMetadata = {
    version: 1,
    messageId,
    threadId: thread.threadId,
    sequence,
    ...(caller.sourceEntryId
      ? { sourceMessageRef: messageReference(caller.sessionId, caller.sourceEntryId) }
      : null),
    expectsResponse,
    resultDelivery,
    ...(replyToMessageId ? { replyToMessageId } : null),
    context: yield* context(caller.sessionId),
    sender: {
      sessionId: caller.sessionId,
      title: caller.title,
      kind: caller.kind,
      ...(caller.projectName ? { projectName: caller.projectName } : null),
      ...(caller.workingDirectory ? { workingDirectory: caller.workingDirectory } : null),
    },
    ...(thread.maxMessages !== undefined ? { maxMessages: thread.maxMessages } : null),
  };
  // Reserve before admission. No renderer acknowledgment or retry may duplicate this mutation.
  const message: CoordinationMessage = {
    messageId,
    senderSessionId: caller.sessionId,
    targetSessionId,
    turnId: messageId,
    delivery,
    status: delivery === "fyi" ? "deferred" : delivery === "queue" ? "queued" : "accepted",
  };
  yield* coordination.record(thread, message);
  // Durable session replies must satisfy the same exact request journal as other session
  // replies. A separate coordination thread alone does not settle that obligation. An answer
  // that also asks for a result is still the answer: the turn's last words must not follow it.
  const answered =
    delivery !== "fyi" && replyToMessageId
      ? yield* owedRequest(caller.sessionId, { replyToMessageId })
      : undefined;
  if (answered)
    yield* (yield* SessionFamilyStorage).prepareResponse(
      caller.sessionId,
      targetSessionId,
      answered.requestMessageId,
      messageId,
      yield* executingTurnIds(caller.sessionId),
    );
  const inputRefs =
    invocation.name === "sessions.send" ? (invocation.arguments.inputRefs ?? []) : [];
  const turnId = yield* sessionChats
    .deliver(
      {
        sessionId: targetSessionId,
        text,
        renderUserMessageAsMarkdown: false,
        attachments: inputRefs.map((reference) => ({
          kind: "forwarded-input" as const,
          name: "Attachment",
          reference,
        })),
        crossSession: metadataValue,
      },
      delivery === "queue" ? "follow-up" : delivery,
    )
    .pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          Object.assign(message, { status: "failed" });
        }),
      ),
    );
  message.turnId = turnId;
  if (answered) yield* (yield* SessionFamilyStorage).confirmResponse(messageId);
  if (thread.maxMessages !== undefined && sequence >= thread.maxMessages)
    yield* coordination.close(thread);
  const queued =
    delivery === "queue"
      ? yield* sessionChats
          .listQueuedMessages({ sessionId: targetSessionId })
          .pipe(Effect.catch(() => Effect.succeed(undefined)))
      : undefined;
  let queue;
  if (queued)
    for (const [lane, items] of [
      ["steering", queued.steering],
      ["follow-up", queued.followUp],
    ] as const) {
      const index = items.findIndex(
        (content) => parseCrossSessionMessage(content)?.metadata.messageId === messageId,
      );
      if (index >= 0) queue = { lane, position: index + 1, length: items.length };
    }
  return toJsonValue({
    ok: true,
    command,
    target: { workspacePath: target.workingDirectory, sessionId: targetSessionId },
    targetTitle: target.title,
    messageId,
    threadId: thread.threadId,
    messageNumber: sequence,
    maxMessages: thread.maxMessages,
    delivery,
    expectsResponse,
    resultDelivery,
    ...(replyToMessageId ? { replyToMessageId } : null),
    recipientContext: yield* context(targetSessionId),
    ...(queue ? { queue } : null),
    status: message.status,
    transcriptDelivery: delivery === "fyi" ? "pending" : "unverified",
    execution: delivery === "fyi" ? "not-requested" : "unverified",
  });
});
