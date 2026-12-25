import { Clock, Effect } from "effect";
import {
  CAKE_CHAT_REFERENCE,
  CAKE_CHAT_SESSION_ID,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  ChatMemoryError,
  type AgentMessage,
  type ChatMessage,
  type ChatRecordPage,
  type ChatSubjectView,
} from "../../contracts/cake-chats/chat-memory";
import type {
  MemoryAgentMessage,
  MemoryDiscussed,
  MemoryDiscussedResult,
  MemoryMessage,
  MemoryRead,
  MemoryReadResult,
  MemorySearch,
  MemorySearchResult,
  MemorySubject,
} from "../../contracts/cake-chats/chat-memory-operations";
import { chatDate, type ChatClock } from "../../contracts/cake-chats/chat-memory-prompt";
import { messageReference } from "../../contracts/conversations/message-reference";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { projectChatSessionId } from "./cakeChatLocations";
import { describeSubjects } from "./chatMemory";
import type { FilingContext } from "./chatMemoryFiling";
import { resolvePeriod } from "./chatMemoryPeriod";

export interface RecallContext extends FilingContext {
  /** The user's own. */
  readonly timeZone: string;
}

const MATCHES = 10;
/** Includes what the agent said on the way to its replies, so one long turn can fill a page. */
const MESSAGES = 40;
const SUBJECTS = 100;
/** Text on one page, so that reading a long subject cannot fill the context at once. */
const PAGE_CHARS = 20_000;
const MESSAGE_CHARS = 6_000;
/** Enough to follow the conversation. Reading one by its ID has the rest. */
const AGENT_CHARS = 1_500;
const EXACT_CHARS = 20_000;
const ANSWER_CHARS = 600;
const AGENT_MATCHES = 5;
const CAKE_CHAT_NAME = "Cake Chat";

const fail = (operation: string, message: string) => new ChatMemoryError({ operation, message });

const clockOf = Effect.fnUntraced(function* ({ timeZone }: RecallContext) {
  return { now: yield* Clock.currentTimeMillis, timeZone } satisfies ChatClock;
});

/** The memory of every permanent chat, by the names a user gives it. */
const memories = Effect.fnUntraced(function* () {
  const { projects } = (yield* ApplicationState).snapshot();
  return [
    ...projects.map(({ name, path }) => ({ chatId: projectChatSessionId(path), name, path })),
    { chatId: CAKE_CHAT_SESSION_ID, name: CAKE_CHAT_NAME, path: CAKE_CHAT_REFERENCE },
  ];
});

/** Leaving out the project means a Project Chat's own. Cake Chat belongs to none, so it must say. */
const resolveMemory = Effect.fn("ChatMemory.resolveMemory")(function* (
  scope: ChatScope,
  project: string | undefined,
) {
  const known = yield* memories();
  const choices = () => known.map(({ name, path }) => `${JSON.stringify(name)} (${path})`);
  if (project === undefined) {
    if (scope.chatId === CAKE_CHAT_SESSION_ID)
      return yield* fail(
        "project",
        `Which project? Pass project as one of these names or paths: ${choices().join(", ")}. ${CAKE_CHAT_REFERENCE} is Cake Chat's own history.`,
      );
    const own = known.find(({ chatId }) => chatId === scope.chatId);
    return { scope, name: own?.name ?? "this project" };
  }
  const exact = known.filter(({ path, chatId }) => project === path || project === chatId);
  const matches = exact.length
    ? exact
    : known.filter(({ name }) => name.toLowerCase() === project.toLowerCase());
  const [match] = matches;
  if (!match || matches.length > 1)
    return yield* fail(
      "project",
      `${match ? "Several projects are" : "No project is"} called ${JSON.stringify(project)}. Choose one of: ${choices().join(", ")}`,
    );
  return {
    // Only its own memory shows a side chat what it said itself.
    scope: match.chatId === scope.chatId ? scope : { chatId: match.chatId },
    name: match.name,
  };
});

export const presentSubject = (
  view: ChatSubjectView,
  clock: Pick<ChatClock, "timeZone">,
): MemorySubject => ({
  id: view.id,
  kind: view.kind,
  title: view.title,
  ...(view.state ? { state: view.state } : null),
  ...(view.needsAttention ? { needsAttention: true } : null),
  created: chatDate(view.createdAt, clock),
  ...(view.lastDiscussedAt === undefined
    ? null
    : { lastDiscussed: chatDate(view.lastDiscussedAt, clock) }),
});

const messageRow = Effect.fnUntraced(function* (
  scope: ChatScope,
  clock: ChatClock,
  shown: readonly ChatMessage[],
) {
  const asked = new Set(shown.flatMap(({ role, turnId }) => (role === "user" ? [turnId] : [])));
  const names = new Map((yield* memories()).map(({ chatId, name }) => [chatId, name]));
  return ({ role, createdAt, turnId, chatId, messageId, sourceSessionId }: ChatMessage) => ({
    role,
    at: chatDate(createdAt, clock),
    // The answer to an automatic input has no user message that could name the turn.
    ...(turnId && (role === "user" || !asked.has(turnId)) ? { turnId } : null),
    ...(messageId ? { ref: messageReference(chatId, messageId) } : { sessionId: sourceSessionId }),
    ...(chatId === scope.chatId ? null : { chat: names.get(chatId) ?? "a removed project" }),
  });
});

const agentRow = Effect.fnUntraced(function* (scope: ChatScope, clock: ChatClock) {
  const names = new Map((yield* memories()).map(({ chatId, name }) => [chatId, name]));
  return (message: AgentMessage) => {
    const { id, direction, agent, agentTitle, createdAt, turnId, ref, chatId, missing } = message;
    const other = { title: agentTitle, link: agent };
    return {
      role: "agent" as const,
      ...(direction === "sent" ? { to: other } : { from: other }),
      at: chatDate(createdAt, clock),
      ...(turnId && direction === "received" ? { turnId } : null),
      ref,
      ...(chatId === scope.chatId ? null : { chat: names.get(chatId) ?? "a removed project" }),
      agentMessageId: id,
      ...(missing ? { missing } : null),
    };
  };
});

/** Also those that only messages between agents are filed under. */
const recalledSubjects = Effect.fnUntraced(function* (ids: readonly string[], scope: ChatScope) {
  const memory = yield* ChatMemoryStorage;
  return [
    ...(yield* memory.subjects(ids, scope.sideChatId)),
    ...(yield* memory.undiscussedSubjects(ids, scope.sideChatId)),
  ];
});

/** Views of these subjects with the dates of all their messages, by ID. */
const subjectViews = Effect.fnUntraced(function* (ids: readonly string[], scope: ChatScope) {
  const views = yield* describeSubjects(yield* recalledSubjects(ids, scope));
  return new Map<string, ChatSubjectView>(views.map((view) => [view.id, view]));
});

/** A subject belongs to one project, so naming it says which. */
const memoryOfSubject = Effect.fnUntraced(function* (scope: ChatScope, subjectId: string) {
  const [subject] = yield* recalledSubjects([subjectId], scope);
  if (!subject) return yield* fail("search", `No messages are filed under ${subjectId}`);
  const [view] = yield* describeSubjects([subject]);
  return {
    scope: subject.chatId === scope.chatId ? scope : { chatId: subject.chatId },
    name: view?.title ?? subjectId,
  };
});

export const search = Effect.fn("ChatMemory.search")(function* (
  context: RecallContext,
  { query, subjectId, project, agentsOnly = false, limit = MATCHES, ...days }: MemorySearch,
): Effect.fn.Return<MemorySearchResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
  const memory = yield* ChatMemoryStorage;
  const clock = yield* clockOf(context);
  const { scope, name } =
    // Cake Chat belongs to no project, so it always has to name one.
    subjectId && project === undefined && context.scope.chatId !== CAKE_CHAT_SESSION_ID
      ? yield* memoryOfSubject(context.scope, subjectId)
      : yield* resolveMemory(context.scope, project);
  const period = yield* resolvePeriod(days, clock);
  // The question itself is saved already, and would otherwise be its own best match.
  const executing = new Set(
    yield* context
      .executingTurnIds()
      .pipe(Effect.catch(() => Effect.succeed<readonly string[]>([]))),
  );
  const wanted = {
    scope,
    query,
    ...(subjectId ? { subjectId } : null),
    ...(period ? { period } : null),
  };
  const answered = ({ message }: { readonly message: { readonly turnId?: string } }) =>
    !message.turnId || !executing.has(message.turnId);
  const matches = agentsOnly
    ? []
    : (yield* memory.search({ ...wanted, limit: limit + 10 })).filter(answered).slice(0, limit);
  const agentLimit = agentsOnly ? limit : Math.min(limit, AGENT_MATCHES);
  const agentMatches = (yield* memory.searchAgentMessages({ ...wanted, limit: agentLimit + 10 }))
    .filter(answered)
    .slice(0, agentLimit);
  const fromAgent = yield* agentRow(context.scope, clock);
  const row = yield* messageRow(
    context.scope,
    clock,
    matches.map(({ message }) => message),
  );
  const views = yield* subjectViews(
    [...new Set([...matches, ...agentMatches].map(({ message }) => message.subjectId))],
    scope,
  );
  return {
    searched: name,
    timeZone: clock.timeZone,
    matches: matches.map(({ message, excerpt }) => ({
      ...row(message),
      subjectId: message.subjectId,
      excerpt,
    })),
    ...(agentMatches.length
      ? {
          agentMatches: agentMatches.map(({ message, excerpt }) => ({
            ...fromAgent(message),
            subjectId: message.subjectId,
            excerpt,
          })),
        }
      : null),
    subjects: [...views.values()].map((view) => presentSubject(view, clock)),
  };
});

export const discussed = Effect.fn("ChatMemory.discussed")(function* (
  context: RecallContext,
  { project, ...days }: MemoryDiscussed,
): Effect.fn.Return<MemoryDiscussedResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
  const { scope, name } = yield* resolveMemory(context.scope, project);
  const clock = yield* clockOf(context);
  const period = yield* resolvePeriod(days, clock);
  if (!period) return yield* fail("discussed", "Pass on, from or to");
  const found = yield* (yield* ChatMemoryStorage).subjectsDiscussed(scope, period);
  const page = found.slice(0, SUBJECTS);
  const views = yield* subjectViews(
    page.map(({ id }) => id),
    scope,
  );
  return {
    searched: name,
    timeZone: clock.timeZone,
    subjects: page.flatMap(({ id, messageCount, lastMessageAt }) => {
      const view = views.get(id);
      return view
        ? [
            {
              ...presentSubject(view, clock),
              messagesInPeriod: messageCount,
              lastInPeriod: chatDate(lastMessageAt, clock),
            },
          ]
        : [];
    }),
    ...(found.length > page.length ? { omitted: found.length - page.length } : null),
  };
});

/** How many of these, starting with the last, fit on one page. At least one. */
export function fitting(lengths: readonly number[]) {
  let chars = 0;
  let count = 0;
  for (const length of lengths.toReversed()) {
    chars += length;
    if (count && chars > PAGE_CHARS) break;
    count++;
  }
  return count;
}

export const shorten = (text: string, maximum: number) =>
  text.length > maximum ? { text: text.slice(0, maximum), totalChars: text.length } : { text };

/** The reply to a report can be on another page, or filed under what the user talked about. */
const answersElsewhere = Effect.fnUntraced(function* (records: ChatRecordPage["records"]) {
  const memory = yield* ChatMemoryStorage;
  const listed = new Set(
    records.flatMap(({ _tag, message }) =>
      _tag === "Dialogue" && message.role === "assistant" && !message.interim
        ? [message.turnId]
        : [],
    ),
  );
  const received = records.flatMap(({ _tag, message }) =>
    _tag === "Agent" &&
    message.direction === "received" &&
    message.turnId &&
    !listed.has(message.turnId)
      ? [{ chatId: message.chatId, turnId: message.turnId }]
      : [],
  );
  const replies = yield* Effect.forEach(new Set(received.map(({ chatId }) => chatId)), (chatId) =>
    memory.replies(
      chatId,
      received.flatMap((item) => (item.chatId === chatId ? [item.turnId] : [])),
    ),
  );
  return new Map(replies.flat().map((reply) => [reply.turnId, reply]));
});

/** Comments stay readable after a long text, so each has a limit of its own. */
function shownMessage({ text, attached = "" }: ChatMessage) {
  const parts = [text, attached].map((part) => shorten(part, MESSAGE_CHARS));
  return {
    text: parts[0]?.text ?? "",
    ...(attached ? { attached: parts[1]?.text ?? "" } : null),
    ...(parts.some(({ totalChars }) => totalChars !== undefined)
      ? { totalChars: text.length + attached.length }
      : null),
  };
}

/** All of one message between agents, from Cake's own copy, which outlives both sessions. */
const readAgentMessage = Effect.fnUntraced(function* (
  { scope, timeZone }: RecallContext,
  id: number,
  offset = 0,
) {
  const clock = { now: yield* Clock.currentTimeMillis, timeZone };
  const message = yield* (yield* ChatMemoryStorage).agentMessage(id, scope.sideChatId);
  const view = message && (yield* subjectViews([message.subjectId], scope)).get(message.subjectId);
  if (!message || !view) return yield* fail("read", `There is no message between agents ${id}`);
  const { text } = message;
  const end = offset + EXACT_CHARS;
  return {
    subject: presentSubject(view, clock),
    timeZone,
    messages: [
      {
        ...(yield* agentRow(scope, clock))(message),
        text: text.slice(offset, end),
        ...(offset || end < text.length ? { totalChars: text.length } : null),
      },
    ],
    ...(end < text.length ? { nextOffset: end } : null),
  };
});

export const read = Effect.fn("ChatMemory.read")(function* (
  context: RecallContext,
  { subjectId = "", before, limit = MESSAGES, agentMessageId, offset }: MemoryRead,
): Effect.fn.Return<MemoryReadResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
  if (agentMessageId !== undefined) return yield* readAgentMessage(context, agentMessageId, offset);
  const { scope } = context;
  const memory = yield* ChatMemoryStorage;
  const clock = yield* clockOf(context);
  const view = (yield* subjectViews([subjectId], scope)).get(subjectId);
  if (!view)
    return yield* fail(
      "read",
      `No messages are filed under ${subjectId}. todos.read has the details of a to-do.`,
    );
  const input = {
    subjectId,
    ...(scope.sideChatId ? { sideChatId: scope.sideChatId } : null),
    ...(before ? { before } : null),
  };
  const full = yield* memory.subjectRecords({ ...input, limit });
  const count = fitting(
    full.records.map((record) => {
      if (record._tag === "Agent") return Math.min(record.message.text.length, AGENT_CHARS);
      const { text, attached = "" } = shownMessage(record.message);
      return text.length + attached.length;
    }),
  );
  // Read again, so that the cursor continues where this page ends.
  const page =
    count < full.records.length ? yield* memory.subjectRecords({ ...input, limit: count }) : full;
  const dialogue = page.records.flatMap((record) =>
    record._tag === "Dialogue" ? [record.message] : [],
  );
  const row = yield* messageRow(scope, clock, dialogue);
  const fromAgent = yield* agentRow(scope, clock);
  const answers = yield* answersElsewhere(page.records);
  return {
    subject: presentSubject(view, clock),
    timeZone: clock.timeZone,
    messages: page.records.map((record): MemoryMessage | MemoryAgentMessage => {
      if (record._tag === "Dialogue")
        return { ...row(record.message), ...shownMessage(record.message) };
      const { message } = record;
      const answer = message.direction === "received" ? answers.get(message.turnId) : undefined;
      return {
        ...fromAgent(message),
        ...shorten(message.text, AGENT_CHARS),
        ...(answer
          ? {
              answer: {
                ...(answer.messageId
                  ? { ref: messageReference(answer.chatId, answer.messageId) }
                  : null),
                ...shorten(answer.text, ANSWER_CHARS),
              },
            }
          : null),
      };
    }),
    ...(page.before ? { before: page.before } : null),
  };
});
