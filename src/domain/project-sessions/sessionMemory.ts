import { Effect, Option } from "effect";
import {
  isProjectChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  describeCrossSessionMessage,
  type CrossSessionMessageMetadata,
} from "../../contracts/conversations/cross-session-message";
import { familyBootstrapContext } from "../../contracts/conversations/family-bootstrap";
import { messageReference, sessionLink } from "../../contracts/conversations/message-reference";
import { withoutPassiveNotices } from "../../contracts/conversations/internal-input";
import { originalText } from "../../contracts/conversations/original-input";
import type { SessionFamilyDocument } from "../../contracts/session-families/session-family-document";
import { linkedSubjectTarget } from "../../contracts/project-sessions/session-subject";
import { ChatMemoryError } from "../../contracts/cake-chats/chat-memory";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import type { DialogueEntry, SessionDialogue } from "../../services/integrations/dialogue";
import {
  parseContextAttachmentBlocks,
  parseUserMessageEnvelope,
} from "../../services/pi/runtime/user-message-transport";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage, type SessionCapture } from "../../services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { receivedMessages } from "../cake-chats/chatAgentMessages";
import { todoTarget } from "../cake-chats/chatMemory";
import { ofSession, ofSubagent } from "../projects/projectTodos";

type Agent = NonNullable<SessionCapture["agents"]>[number];

/** Keep bootstrap instructions and automatic outcomes out of memory and handoff history. */
export function deliveredAgentText(
  sessionId: string,
  body: string,
  crossSession: CrossSessionMessageMetadata,
) {
  if (crossSession.generatedNotice || familyBootstrapContext(body, crossSession)) return undefined;
  const description = describeCrossSessionMessage(body, crossSession);
  // Automatic handoffs point to the worker's own assistant entry. The permanent chat
  // already records its own receipt, and a project parent needs no second copy.
  if (description.outcome) return undefined;
  if (crossSession.messageId === sessionId && body.startsWith("Assignment #")) {
    const assignment = /\n\nDescription: [^\n]*\n\n([\s\S]+)$/.exec(body);
    if (!assignment?.[1]) return undefined;
    body = assignment[1];
  }
  return body;
}

/** Shared by the native append path and recovery. Internal inputs are transport, not speech. */
export function sessionDialogue(
  sessionId: string,
  title: string,
  entries: readonly DialogueEntry[],
) {
  const messages: SessionCapture["messages"][number][] = [];
  const agents: Agent[] = [];
  for (const entry of entries) {
    const { id: messageId, timestamp: createdAt, role, internal, turnId, interim } = entry;
    const timing = { createdAt, ...(turnId ? { turnId } : null) };
    if (role === "assistant") {
      if (entry.text.trim())
        messages.push({
          ...timing,
          role,
          messageId,
          text: entry.text,
          ...(interim ? { interim } : null),
        });
      continue;
    }
    if (internal) {
      for (const message of receivedMessages(sessionId, {
        ...entry,
        turnId: turnId ?? messageId,
      })) {
        agents.push({ ...message, ...timing, direction: "received" });
      }
      if (internal._tag !== "UserWithReminders") continue;
    }
    const { text, crossSession } = parseUserMessageEnvelope(
      internal?.userText ?? withoutPassiveNotices(entry.text, internal),
      internal?.userText !== undefined,
    );
    const body = parseContextAttachmentBlocks(text).text;
    if (!body) continue;
    if (!crossSession) {
      const original = internal?.original ?? entry.original;
      messages.push({
        ...timing,
        role,
        messageId,
        text: body,
        ...(original ? { original: originalText(original) } : null),
      });
      continue;
    }
    const delivered = deliveredAgentText(sessionId, body, crossSession);
    if (!delivered) continue;
    agents.push({
      ...timing,
      key: `sent:${crossSession.messageId}`,
      direction: "sent",
      agent: sessionLink(sessionId),
      agentTitle: title || `Session ${sessionId}`,
      ref: messageReference(sessionId, messageId),
      text: delivered,
    });
  }
  return { messages, agents };
}

export function subagentDialogue(
  parentSessionId: string,
  handleId: string,
  title: string,
  entries: readonly DialogueEntry[],
  assignment?: { task: string; turnId?: string },
) {
  const agent = subagentLink(parentSessionId, handleId);
  const agents: Agent[] = [];
  let first = assignment;
  for (const { id, role, text, timestamp: createdAt, internal, turnId } of entries) {
    if (internal || !text.trim()) continue;
    const ref = subagentLink(parentSessionId, handleId, id);
    const source = {
      agent,
      agentTitle: title || "Subagent",
      ref,
      createdAt,
      ...(turnId ? { turnId } : null),
    };
    if (role === "assistant") {
      agents.push({ ...source, key: ref, direction: "received", text });
      continue;
    }
    const envelope = parseUserMessageEnvelope(text);
    if (envelope.crossSession?.generatedNotice) continue;
    const initial = first && (!first.turnId || first.turnId === turnId) ? first : undefined;
    first = undefined;
    agents.push({
      ...source,
      key: `sent:${initial ? handleId : (envelope.crossSession?.messageId ?? id)}`,
      direction: "sent",
      text: initial?.task ?? parseContextAttachmentBlocks(envelope.text).text,
    });
  }
  return { messages: [], agents };
}

/** Children of private conversations inherit that visibility even several generations down. */
function ancestry(state: SessionFamilyDocument, sessionId: string) {
  const parents = new Map(state.sessionParents?.map((item) => [item.sessionId, item]));
  const children = new Map(
    state.families.flatMap((family) =>
      family.children.map((child) => [child.sessionId, child] as const),
    ),
  );
  const parent = (id: string) =>
    children.get(id)?.parentSessionId ?? parents.get(id)?.parentSessionId;
  const ancestors = new Set<string>();
  let sideChatId: string | undefined;
  for (let id: string | undefined = sessionId; id && !ancestors.has(id); id = parent(id)) {
    if (cakeChatSideChatParentId(id) || parents.get(id)?.kind === "side-chat") {
      sideChatId = id;
      break;
    }
    ancestors.add(id);
  }
  return { child: children.has(sessionId), parentSessionId: parent(sessionId), sideChatId };
}

export const sessionFiling = Effect.fn("SessionMemory.filing")(function* (
  sessionId: string,
  chatId: string,
  handoffRoot?: string,
) {
  const state = yield* (yield* SessionFamilyStorage).state();
  const { child, parentSessionId, sideChatId } = ancestry(state, sessionId);
  const visibility = sideChatId ? { sideChatId } : {};
  // A continued subject is bound before their first input, including handoff successors.
  // Never reinterpret an invalid binding as an ordinary standalone session.
  const relationship = state.sessionPurposes?.find((row) => row.sessionId === sessionId);
  if (relationship?.subject) {
    const target = linkedSubjectTarget(state, sessionId, chatId);
    if (
      !target ||
      projectChatSessionId(relationship.projectPath) !== chatId ||
      (target._tag === "Todo" && !(yield* todoTarget(chatId, target.id)))
    )
      return yield* new ChatMemoryError({
        operation: "filing",
        message: "Session subject unavailable in this project",
      });
    return { ...visibility, subject: target };
  }
  const todo =
    (yield* ofSession(sessionId)) ??
    (child && parentSessionId && sessionPurpose(state, parentSessionId) === "delegated"
      ? yield* ofSession(parentSessionId)
      : undefined);
  const subject = todo && (yield* todoTarget(chatId, todo.id));
  // Empty intermediate handoffs have no memory rows. Anchor the successor to
  // the original session without changing its native identity or visibility.
  const user = !child && sessionPurpose(state, sessionId) === "user";
  const parent =
    handoffRoot ??
    (!user && parentSessionId
      ? sideChatId === parentSessionId
        ? chatId
        : parentSessionId
      : undefined);
  return {
    ...visibility,
    ...(parent ? { parentSessionId: parent } : null),
    ...(subject && todo ? (user ? { todoIds: [todo.id] } : { subject }) : null),
  };
});

const failed = (error: { readonly message: string }) =>
  Effect.logWarning("Could not save project dialogue", error.message);

export const sessionCapture = Effect.fn("SessionMemory.sessionCapture")(function* (
  sessionId: string,
  projectChatId: string,
  handoffRoot?: string,
) {
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  if (Option.isNone(memory)) return;
  const state = yield* ApplicationState;
  const families = yield* SessionFamilyStorage;
  let title = "";
  const capture = Effect.fn("SessionMemory.capture")(function* ({
    integration,
    entries,
    title: name,
  }: SessionDialogue) {
    const dialogue = sessionDialogue(sessionId, name || title, entries);
    if (!dialogue.messages.length && !dialogue.agents.length) return;
    title =
      name ||
      title ||
      dialogue.messages.find((item) => item.role === "user")?.text.slice(0, 120) ||
      dialogue.agents[0]?.agentTitle ||
      "Session";
    const filing = yield* sessionFiling(sessionId, projectChatId, handoffRoot).pipe(
      Effect.provideService(ApplicationState, state),
      Effect.provideService(SessionFamilyStorage, families),
    );
    yield* memory.value.capture({
      sessionId,
      chatId: projectChatId,
      integration,
      title,
      ...filing,
      ...dialogue,
    });
  }, Effect.catch(failed));
  return { projectChatId, capture };
});

export const workerCapture = Effect.fn("SessionMemory.workerCapture")(function* (
  parentSessionId: string,
  parentChatId: string | undefined,
  handleId: string,
  title: string,
  assignment?: { task: string; turnId: string },
) {
  const projectChatId =
    parentChatId ?? (isProjectChatSessionId(parentSessionId) ? parentSessionId : undefined);
  if (!projectChatId) return;
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  if (Option.isNone(memory)) return;
  const state = yield* ApplicationState;
  const families = yield* Effect.serviceOption(SessionFamilyStorage);
  const capture = Effect.fn("SessionMemory.captureWorker")(function* ({
    integration,
    entries,
  }: SessionDialogue) {
    const dialogue = subagentDialogue(parentSessionId, handleId, title, entries, assignment);
    if (!dialogue.agents.length) return;
    const todo = yield* ofSubagent(parentSessionId, handleId).pipe(
      Effect.provideService(ApplicationState, state),
    );
    const subject =
      todo &&
      (yield* todoTarget(projectChatId, todo.id).pipe(
        Effect.provideService(ApplicationState, state),
      ));
    const sideChatId = Option.isSome(families)
      ? ancestry(yield* families.value.state(), parentSessionId).sideChatId
      : undefined;
    yield* memory.value.capture({
      chatId: projectChatId,
      sessionId: subagentLink(parentSessionId, handleId),
      parentSessionId,
      integration,
      title,
      ...(sideChatId ? { sideChatId } : null),
      ...(subject ? { subject } : null),
      ...dialogue,
    });
  }, Effect.catch(failed));
  return { projectChatId, capture };
});
