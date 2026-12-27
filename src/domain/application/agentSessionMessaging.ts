import { Effect, Option, Schema } from "effect";
import { messageReference } from "../../contracts/conversations/message-reference";
import { snapshotPromptFiles } from "../../services/filesystem/prompt-files";
import {
  immediateDelivery,
  SessionMessageDeliveryOptions,
} from "../../contracts/conversations/session-message-delivery";
import { acquireBySessionId } from "../discussion-sessions/discussionSessions";
import {
  isCakeChatSessionId,
  isProjectChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";
import { registeredProjectChat } from "../cake-chats/cakeChatLocations";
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
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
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
      title: "Project Chat",
    };
  if (isCakeChatSessionId(sessionId)) {
    const configuration = Option.getOrUndefined(yield* Effect.serviceOption(CakeChatConfiguration));
    return { workingDirectory: configuration?.location.workingDirectory, title: "Cake Chat" };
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
  let thread =
    invocation.name === "sessions.send"
      ? input.threadId
        ? yield* coordination.get(input.threadId)
        : undefined
      : yield* coordination.find(caller.sessionId, input.threadId);
  if (thread && !thread.participants.includes(caller.sessionId))
    return fail("The calling session is not in that thread.");
  if (input.threadId && !thread) return fail("Cake could not find that session thread.");
  if (invocation.name === "sessions.thread" || invocation.name === "sessions.close-thread") {
    if (!thread) return fail("There is no matching session thread.");
    if (invocation.name === "sessions.close-thread") yield* coordination.close(thread);
    const view = yield* threadView(thread);
    return toJsonValue({
      ok: true,
      command,
      thread: view,
      ...(invocation.name === "sessions.close-thread" ? { status: "closed" } : null),
    });
  }
  if (thread?.state === "closed") return fail("That session thread is closed.");
  const args = invocation.arguments;
  let targetSessionId: string;
  let replyToMessageId = args.replyToMessageId;
  if (invocation.name === "sessions.send") {
    targetSessionId = yield* sessionReferences.messageTarget(
      invocation.arguments.sessionId,
      caller.sessionId,
    );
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
    if (!thread) return fail("There is no matching session thread.");
    const target = thread.participants.find((id) => id !== caller.sessionId);
    if (!target) return fail("The thread has no reply target.");
    targetSessionId = target;
    const inbound = [...thread.messages]
      .reverse()
      .filter(
        (message) =>
          message.senderSessionId === target && message.targetSessionId === caller.sessionId,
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
          title: sideChat ? "Side chat" : "Project Chat",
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
  const resultDelivery = delivery === "fyi" ? "ignore" : (args.resultDelivery ?? "notification");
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
  // replies. A separate coordination thread alone does not settle that obligation.
  if (delivery !== "fyi" && replyToMessageId && !expectsResponse) {
    const families = yield* SessionFamilyStorage;
    const sender = yield* sessions.acquireSession(caller.sessionId);
    const executing = yield* sender.currentTurnIds();
    yield* families.prepareResponse(
      caller.sessionId,
      targetSessionId,
      replyToMessageId,
      messageId,
      executing,
    );
  }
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
  if (delivery !== "fyi" && replyToMessageId && !expectsResponse)
    yield* (yield* SessionFamilyStorage).confirmResponse(messageId);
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
