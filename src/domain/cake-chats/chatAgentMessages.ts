import { Clock, Effect, Option, Schema } from "effect";
import { isProjectChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { AgentMessageSave } from "../../contracts/cake-chats/chat-memory";
import {
  MemoryRecallResult,
  type SentWork,
} from "../../contracts/cake-chats/chat-memory-operations";
import { memoryAnswerText } from "../../contracts/cake-chats/memory-result-text";
import {
  describeCrossSessionMessage,
  parseCrossSessionMessage,
  type CrossSessionMessageMetadata,
} from "../../contracts/conversations/cross-session-message";
import type { InternalInput } from "../../contracts/conversations/internal-input";
import {
  messageReference,
  parseSessionLink,
  sessionLink,
} from "../../contracts/conversations/message-reference";
import {
  appendMessageReferences,
  messageReferencesInText,
} from "../../contracts/conversations/message-reference-forwarding";
import { protectedResponseNotice } from "../../contracts/conversations/reference-notification";
import { SubagentResult } from "../../contracts/subagents/subagent-data";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import { parseSubagentLink, subagentLink } from "../../contracts/subagents/subagent-reference";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { isEmptySubagentReport, subagentReport } from "../../contracts/subagents/subagent-report";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import * as projectTodos from "../projects/projectTodos";
import { currentTarget, todoTarget } from "./chatMemory";
import { answeredTurn, executing, type FilingContext } from "./chatMemoryFiling";

type Communication = Pick<
  AgentMessageSave,
  "key" | "agent" | "agentTitle" | "text" | "missing" | "ref"
>;

/** Undefined for a lifecycle notice, which Cake wrote and not an agent. */
function fromSession(
  text: string,
  metadata: CrossSessionMessageMetadata,
): Communication | undefined {
  if (metadata.generatedNotice) return undefined;
  const { messageId, sender, sourceMessageRef } = metadata;
  const { body } = describeCrossSessionMessage(text, metadata);
  // Only a report that was already waiting when Cake still withheld such texts.
  const withheld = body.startsWith(protectedResponseNotice);
  const source = sourceMessageRef ?? (withheld ? messageReferencesInText(body)[0] : undefined);
  const ownLink = source ? appendMessageReferences("", [source]) : "";
  const said = ownLink && body.endsWith(ownLink) ? body.slice(0, -ownLink.length) : body;
  const agent = sessionLink(sender.sessionId);
  return {
    key: messageId,
    agent,
    agentTitle: sender.title,
    text: withheld ? "" : said,
    ...(withheld ? { missing: "withheld" } : null),
    ref: source ?? agent,
  };
}

const decodeCompletion = Schema.decodeUnknownOption(
  Schema.Struct({
    ...SubagentResult.fields,
    completionId: Schema.optionalKey(Schema.String),
  }),
);
/** Each answer is a message of its own. The last one has the key that a run's only answer has. */
function fromSubagent(
  address: string,
  turnId: string,
  details: JsonValue,
): readonly Communication[] {
  const result = Option.getOrUndefined(decodeCompletion(details));
  if (!result) return [];
  const agent = subagentLink(address, result.handleId);
  const agentTitle = subagentTaskTitle(result.task);
  const key = result.completionId ?? turnId;
  const report = subagentReport(result);
  return [
    ...(result.earlierAnswers ?? []).map(({ id, text, reportRef }) => ({
      key: `${key}:${id}`,
      agent,
      agentTitle,
      text: text.trim(),
      ref: reportRef ?? agent,
    })),
    ...(report.text
      ? [{ key, agent, agentTitle, text: report.text, ref: report.ref ?? agent }]
      : []),
  ];
}

/** Everything that other agents said to a chat in one input, however Cake delivered it. */
export function receivedMessages(
  address: string,
  input: { readonly turnId: string; readonly text: string; readonly internal?: InternalInput },
): readonly Communication[] {
  const { internal } = input;
  const envelope = internal ? undefined : parseCrossSessionMessage(input.text);
  const batch =
    internal?._tag === "UserWithReminders" ||
    internal?._tag === "UpdateBatch" ||
    internal?._tag === "AttentionItem"
      ? internal
      : undefined;
  const updates = internal?._tag === "AgentUpdate" ? [internal.update] : (batch?.updates ?? []);
  const notices = [
    ...(batch && "notices" in batch ? batch.notices : []),
    ...(batch?.reportNotices ?? []),
  ];
  const reports = batch && "sessionReports" in batch ? (batch.sessionReports ?? []) : [];
  const own = sessionLink(address);
  const found: readonly (Communication | undefined)[] = [
    envelope && fromSession(envelope.text, envelope.metadata),
    ...(internal?._tag === "SubagentCompletion"
      ? fromSubagent(address, input.turnId, internal.details)
      : []),
    ...updates.map(({ id, text, source }): Communication | undefined => {
      const worker = parseSubagentLink(source.href);
      const session = parseSessionLink(source.href);
      const agent = worker
        ? subagentLink(worker.parentSessionId, worker.handleId)
        : session && sessionLink(session.sessionId);
      // An artifact or widget can also prompt the chat, and speaks for no agent.
      return agent && !isEmptySubagentReport(text)
        ? { key: id, agent, agentTitle: source.title, text, ref: source.href }
        : undefined;
    }),
    ...notices.map(({ text, crossSession }) => crossSession && fromSession(text, crossSession)),
    ...reports.map(({ id, sessionId, title, ref, text, missing }): Communication => {
      const agent = sessionLink(sessionId);
      return {
        key: id,
        agent,
        agentTitle: title,
        text,
        ...(missing ? { missing } : null),
        ref: ref ?? agent,
      };
    }),
  ];
  return found.flatMap((message) => (message && message.agent !== own ? [message] : []));
}

const Receipt = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  sessionId: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  handleId: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(Schema.Struct({ sessionId: Schema.String })),
  targetTitle: Schema.optionalKey(Schema.String),
  messageId: Schema.optionalKey(Schema.String),
  outcomes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        sessionId: Schema.String,
        ok: Schema.Boolean,
        messageId: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
const decodeReceipt = Schema.decodeUnknownOption(Receipt);
const isText = Schema.is(Schema.NonEmptyString);

/** What an operation sent to other agents. Empty if Cake did not accept it. */
const sentMessages = (address: string, work: SentWork): readonly Communication[] =>
  delivered(address, work).filter(({ agent }) => agent !== sessionLink(address));

/** A project worker supplies the native input ID and a deep link to the assignment. */
const workerSaves = (address: string, { command }: SentWork) =>
  isProjectChatSessionId(address) &&
  (command === "subagents.start" ||
    command === "subagents.follow-up" ||
    command === "sessions.fork");

function delivered(address: string, work: SentWork): readonly Communication[] {
  const { command, input, toolCallId, assistantEntryId } = work;
  const receipt = Option.getOrUndefined(decodeReceipt(work.result));
  const text = input[sentTextField(command) ?? ""];
  if (!receipt || receipt.ok === false || !isText(text)) return [];
  const message = (key: string, agent: string, title?: string): Communication => ({
    key: `sent:${key}`,
    agent,
    agentTitle: title ?? "",
    text,
    // Only Pi names the message that made the call. Otherwise the recipient has the original.
    ref: assistantEntryId ? messageReference(address, assistantEntryId) : agent,
  });
  if (receipt.outcomes)
    return receipt.outcomes.flatMap(({ ok, sessionId, messageId }) =>
      ok && messageId ? [message(messageId, sessionLink(sessionId))] : [],
    );
  const handleId = receipt.handleId ?? input.handleId;
  if (isText(handleId))
    return [
      message(
        command === "subagents.start" || command === "sessions.fork" || command === "memory.recall"
          ? handleId
          : toolCallId,
        subagentLink(address, handleId),
        command === "subagents.start" || command === "memory.recall"
          ? subagentTaskTitle(text)
          : isText(input.name)
            ? input.name
            : undefined,
      ),
    ];
  const sessionId = receipt.target?.sessionId ?? receipt.sessionId;
  return sessionId
    ? [
        message(
          receipt.messageId ?? sessionId,
          sessionLink(sessionId),
          receipt.targetTitle ?? receipt.title,
        ),
      ]
    : [];
}

const decodeAnswer = Schema.decodeUnknownOption(MemoryRecallResult);
/** The question and the answer of a lookup the chat waited for. Its agent had no session, so both
 * link to the chat that has the call. */
function waitedLookup(address: string, work: SentWork) {
  const { command, input, toolCallId, assistantEntryId } = work;
  const answer =
    command === "memory.recall" ? Option.getOrUndefined(decodeAnswer(work.result)) : undefined;
  if (!answer || !isText(input.question)) return undefined;
  const source = {
    agent: sessionLink(address),
    agentTitle: subagentTaskTitle(input.question),
    ref: assistantEntryId ? messageReference(address, assistantEntryId) : sessionLink(address),
  };
  return {
    question: { ...source, key: `sent:${toolCallId}`, text: input.question },
    answer: { ...source, key: `answer:${toolCallId}`, text: memoryAnswerText(answer) },
  };
}

/** The operations that speak to another agent, with the input that holds the words. */
const sentText = new Map([
  ["sessions.create", "initialPrompt"],
  ["sessions.fork", "initialPrompt"],
  ["sessions.send", "text"],
  ["sessions.reply", "text"],
  ["sessions.send-batch", "text"],
  ["subagents.start", "task"],
  ["subagents.follow-up", "text"],
  ["memory.recall", "question"],
]);
export const sentTextField = (command: string) => sentText.get(command);

/** Some reports name their session only by ID. Rows from before December 2026 can have "Task session". */
const isGenericTitle = (title: string) =>
  !title || title === "Task session" || /^Session \S+$/.test(title);

/** The to-do that another session or subagent works for, open or done. */
export const todoOf = Effect.fnUntraced(function* (agent: string) {
  const worker = parseSubagentLink(agent);
  if (worker) return yield* projectTodos.ofSubagent(worker.parentSessionId, worker.handleId);
  const sessionId = parseSessionLink(agent)?.sessionId;
  return sessionId ? yield* projectTodos.ofSession(sessionId) : undefined;
});

const save = Effect.fn("ChatMemory.saveAgentMessages")(function* (
  scope: ChatScope,
  direction: AgentMessageSave["direction"],
  carried: Pick<AgentMessageSave, "turnId" | "sourceSessionId">,
  messages: readonly Communication[],
  createdAt: number,
) {
  if (!messages.length) return;
  const memory = yield* ChatMemoryStorage;
  const otherwise = yield* currentTarget(scope);
  const saved = yield* Effect.forEach(
    messages,
    Effect.fnUntraced(function* (message) {
      const worker = parseSubagentLink(message.agent);
      const sessionId = parseSessionLink(message.agent)?.sessionId;
      const todo = yield* todoOf(message.agent);
      const target = todo && (yield* todoTarget(scope.chatId, todo.id));
      const linked = todo?.associations.find((link) =>
        link.kind === "session"
          ? link.sessionId === sessionId
          : link.kind === "subagent" && link.handleId === worker?.handleId,
      )?.title;
      const known = isGenericTitle(message.agentTitle)
        ? yield* memory.agentTitle(scope.chatId, message.agent)
        : message.agentTitle;
      const agentTitle =
        known && !isGenericTitle(known)
          ? known
          : (linked ?? (message.agentTitle || (worker ? "Subagent" : `Session ${sessionId}`)));
      return {
        ...scope,
        ...carried,
        ...message,
        agentTitle,
        direction,
        createdAt,
        ...(target ? { todo: target } : null),
        otherwise,
      } satisfies AgentMessageSave;
    }),
  );
  yield* memory.saveAgentMessages(saved);
});

/** Notes which work the turn brought news of, so that it can show a result on the current subject. */
const saveReporters = Effect.fn("ChatMemory.saveReporters")(function* (
  { chatId, sideChatId }: ChatScope,
  turnId: string,
  agents: readonly string[],
) {
  if (sideChatId || !agents.length) return;
  const reports = yield* Effect.forEach(
    new Set(agents),
    Effect.fnUntraced(function* (agent) {
      const todo = yield* todoOf(agent);
      return { agent, ...(todo ? { todoId: todo.id } : null) };
    }),
  );
  yield* (yield* ChatMemoryStorage).saveCurrentReports(chatId, turnId, reports);
});

/** Memory is not what the chat waits for, so a message that cannot be saved stops nothing. */
const logged = <E extends { readonly message: string }, R>(effect: Effect.Effect<void, E, R>) =>
  effect.pipe(
    Effect.catch((error) =>
      Effect.logWarning("Messages between agents were not saved to memory", {
        error: error.message,
      }),
    ),
  );

export const rememberReceived = Effect.fn("ChatMemory.rememberReceived")(function* (
  scope: ChatScope,
  sourceSessionId: string,
  input: Parameters<typeof receivedMessages>[1],
  arrivedAt: number,
) {
  const { turnId, internal } = input;
  const messages = receivedMessages(scope.sideChatId ?? scope.chatId, input);
  yield* save(scope, "received", { turnId, sourceSessionId }, messages, arrivedAt);
  // Cake wrote the merge outcome, so it is no message, but it is news of that session's work.
  const batch = internal?._tag === "UpdateBatch" ? internal : undefined;
  const landed = batch?.autoMergeSessionIds ?? [];
  const unseen = batch?.unseenAgents ?? [];
  if (unseen.length)
    yield* (yield* ChatMemoryStorage).saveCapturedReports(scope.chatId, turnId, unseen, arrivedAt);
  yield* saveReporters(scope, turnId, [
    ...messages.map(({ agent }) => agent),
    ...landed.map((id) => sessionLink(id)),
    ...unseen,
  ]);
}, logged);

export const rememberSent = Effect.fn("ChatMemory.rememberSent")(function* (
  context: FilingContext,
  work: SentWork,
) {
  const { scope } = context;
  const address = scope.sideChatId ?? scope.chatId;
  const lookup = waitedLookup(address, work);
  const messages = lookup ? [lookup.question] : sentMessages(address, work);
  if (!messages.length) return;
  const memory = yield* ChatMemoryStorage;
  if (!lookup && !scope.sideChatId)
    yield* memory.saveStartedWork(
      scope.chatId,
      yield* executing(context),
      messages.map(({ agent }) => agent),
    );
  if (!lookup && workerSaves(address, work)) return;
  const source = (yield* memory.sources(scope)).at(-1);
  if (!source) return;
  const turnId = yield* answeredTurn(context);
  const carried = { ...(turnId ? { turnId } : null), sourceSessionId: source.sessionId };
  const now = yield* Clock.currentTimeMillis;
  yield* save(scope, "sent", carried, messages, now);
  if (lookup) yield* save(scope, "received", carried, [lookup.answer], now);
}, logged);
