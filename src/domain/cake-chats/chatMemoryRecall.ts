import { createHash } from "node:crypto";
import { Clock, Effect } from "effect";
import {
  CAKE_CHAT_REFERENCE,
  isCakeChatSessionId,
  CAKE_CHAT_SESSION_ID,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  ChatMemoryError,
  type AgentMessage,
  type ChatMessage,
  type ChatRecordPage,
  type ChatSubjectView,
} from "../../contracts/cake-chats/chat-memory";
import {
  MEMORY_QUERY_CHARS,
  memoryRoles,
  savedMessageId,
  type MemoryAgentMessage,
  type MemoryDiscussed,
  type MemoryDiscussedResult,
  type MemoryMessage,
  type MemoryHealth,
  type MemoryOutline,
  type MemoryRelated,
  type MemoryQuery,
  type MemoryQueryResult,
  type MemoryRead,
  type MemoryReadResult,
  type MemorySearch,
  type MemorySearchResult,
  type MemorySubject,
} from "../../contracts/cake-chats/chat-memory-operations";
import { chatDate, type ChatClock } from "../../contracts/cake-chats/chat-memory-prompt";
import { parseSubagentLink } from "../../contracts/subagents/subagent-reference";
import {
  messageReference,
  parseSessionLink,
  sessionLink,
} from "../../contracts/conversations/message-reference";
import { resolveShortId } from "../../contracts/project-sessions/session-reference";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { MEMORY_SQL_ROWS } from "../../services/storage/chatMemorySql";
import { textSearch } from "../../utils/text-search-query";
import { projectChatSessionId } from "./cakeChatLocations";
import { describeSubjects } from "./chatMemory";
import type { FilingContext } from "./chatMemoryFiling";
import { resolvePeriod } from "./chatMemoryPeriod";

export interface RecallContext extends FilingContext {
  /** The user's own. */
  readonly timeZone: string;
}

const MATCHES = 10;
/** Unless only these are asked for, so that long reports never push out what the user said. */
const AGENT_MATCHES = 5;
/** Looked at beyond those shown, because some repeat others or belong to the question itself. */
const SPARE_MATCHES = 20;
/** Includes what the agent said on the way to its replies, so one long turn can fill a page. */
const MESSAGES = 20;
const SUBJECTS = 100;
/** Text on one page, so that reading a long subject cannot fill the context at once. */
const PAGE_CHARS = 12_000;
/** Most messages are shorter. Reading one by its ID has the rest. */
const MESSAGE_CHARS = 1_500;
const AGENT_CHARS = 600;
const ANSWER_CHARS = 300;
const EXACT_CHARS = 20_000;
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

/** The name of the memory that is searched, or an error that lists the choices. */
export const searchedMemory = (context: RecallContext, project: string | undefined) =>
  Effect.map(resolveMemory(context.scope, project), ({ name }) => name);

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
    if (!own) return yield* fail("project", "Project not available");
    return { scope, name: own.name };
  }
  const exact = known.filter(({ path, chatId }) => project === path || project === chatId);
  const matches = exact.length
    ? exact
    : known.filter(({ name }) => name.toLowerCase() === project.toLowerCase());
  const [match] = matches;
  if (scope.projectChatId && (match?.chatId !== scope.projectChatId || matches.length > 1))
    return yield* fail("project", "Project sessions can only access their own project.");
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

/** Says where a message was said, if that is another chat. */
const chatNames = Effect.fnUntraced(function* (scope: ChatScope) {
  const names = new Map((yield* memories()).map(({ chatId, name }) => [chatId, name]));
  return (chatId: string) =>
    chatId === scope.chatId || !isCakeChatSessionId(chatId)
      ? null
      : { chat: names.get(chatId) ?? "a removed project" };
});

const presenters = Effect.fnUntraced(function* (scope: ChatScope, clock: ChatClock) {
  const chatOf = yield* chatNames(scope);
  return {
    dialogue: ({ id, role, createdAt, chatId, sourceTitle }: ChatMessage) => ({
      id: savedMessageId("m", id),
      role,
      at: chatDate(createdAt, clock),
      ...(sourceTitle ? { chat: sourceTitle } : chatOf(chatId)),
    }),
    agent: ({ id, direction, agent, agentTitle, createdAt, chatId }: AgentMessage) => {
      const other = { title: agentTitle, link: agent };
      return {
        id: savedMessageId("a", id),
        role: "agent" as const,
        ...(direction === "sent" ? { to: other } : { from: other }),
        at: chatDate(createdAt, clock),
        ...chatOf(chatId),
      };
    },
  };
});

/** The turn to file it by, and where the original is. */
const dialogueSource = (
  { turnId, chatId, messageId, sourceSessionId }: ChatMessage,
  namesTurn: boolean,
) => ({
  ...(turnId && namesTurn ? { turnId } : null),
  ...(messageId ? { ref: messageReference(chatId, messageId) } : { sessionId: sourceSessionId }),
});
const agentSource = ({ turnId, direction, ref, missing }: AgentMessage) => ({
  ...(turnId && direction === "received" ? { turnId } : null),
  ref,
  ...(missing ? { missing } : null),
});

/** Leaves out what says the same as an earlier item, such as notices about one report. */
function withoutRepeats<A>(items: readonly A[], sameAs: (item: A) => string) {
  const kept = new Map<string, { item: A; repeats: number }>();
  for (const item of items) {
    const known = kept.get(sameAs(item));
    if (known) known.repeats++;
    else kept.set(sameAs(item), { item, repeats: 0 });
  }
  return [...kept.values()];
}
const counted = (repeats: number) => (repeats ? { repeats } : null);
const spaced = (text: string) => text.replace(/\s+/g, " ").trim();
/** A withheld text is empty, so notices about it differ only in their time. */
const sameAgentMessage = ({ agent, direction, missing, text, ref }: AgentMessage) =>
  JSON.stringify([agent, direction, missing, spaced(text), ref]);
const sameMessage = ({ role, text, attached, chatId, subjectId }: ChatMessage) =>
  JSON.stringify([chatId, subjectId, role, spaced(text), attached]);

/** Also those that only messages between agents are filed under. */
const recalledSubjects = Effect.fnUntraced(function* (ids: readonly string[], scope: ChatScope) {
  const memory = yield* ChatMemoryStorage;
  const known = new Set((yield* memories()).map((row) => row.chatId));
  return [
    ...(yield* memory.subjects(ids, scope.sideChatId)),
    ...(yield* memory.undiscussedSubjects(ids, scope.sideChatId)),
  ].filter(
    (subject) =>
      known.has(subject.chatId) && (!scope.projectChatId || subject.chatId === scope.projectChatId),
  );
});

/** Views of these subjects with the dates of all their messages, by ID. */
const subjectViews = Effect.fnUntraced(function* (ids: readonly string[], scope: ChatScope) {
  const views = yield* describeSubjects(yield* recalledSubjects(ids, scope));
  return new Map<string, ChatSubjectView>(views.map((view) => [view.id, view]));
});

/** A subject belongs to one project, so naming it says which. */
const memoryOfSubject = Effect.fnUntraced(function* (scope: ChatScope, subjectId: string) {
  const [subject] = yield* recalledSubjects([subjectId], scope);
  if (!subject) return yield* fail("search", `Unknown subject ${subjectId}`);
  const [view] = yield* describeSubjects([subject]);
  return {
    scope: subject.chatId === scope.chatId ? scope : { chatId: subject.chatId },
    name: view?.title ?? subjectId,
  };
});

const requireSubject = Effect.fnUntraced(function* (scope: ChatScope, subjectId: string) {
  const [subject] = yield* recalledSubjects([subjectId], scope);
  if (subject?.chatId !== scope.chatId)
    return yield* fail("subject", `Unknown subject ${subjectId}`);
});

export const related = Effect.fn("ChatMemory.related")(function* (
  context: RecallContext,
  { messageId, project }: MemoryRelated,
) {
  const scope =
    project === undefined ? context.scope : (yield* resolveMemory(context.scope, project)).scope;
  const ids = yield* (yield* ChatMemoryStorage).related(scope, messageId);
  const views = yield* subjectViews(ids, scope);
  if (!views.size) return yield* fail("related", `Unknown message ${messageId}`);
  return { subjects: [...views.values()].map((view) => presentSubject(view, context)) };
});

export const outline = Effect.fn("ChatMemory.outline")(function* (
  context: RecallContext,
  { project, subjectId }: MemoryOutline,
) {
  const { scope } = yield* resolveMemory(context.scope, project);
  const rows = yield* (yield* ChatMemoryStorage).outline(scope, subjectId);
  const sources = new Map<string, Set<string>>();
  for (const row of rows) {
    const refs = sources.get(row.subjectId) ?? new Set<string>();
    refs.add(row.source.startsWith("cake://") ? row.source : sessionLink(row.source));
    sources.set(row.subjectId, refs);
  }
  const views = yield* subjectViews([...sources.keys()], scope);
  if (subjectId && !views.size) return yield* fail("outline", `Unknown subject ${subjectId}`);
  return {
    subjects: [...views.values()].map((view) => ({
      ...presentSubject(view, context),
      refs: [...(sources.get(view.id) ?? [])],
    })),
  };
});

export const health = Effect.fn("ChatMemory.health")(function* (
  context: RecallContext,
  { project, sessionId }: MemoryHealth,
) {
  const { scope } = yield* resolveMemory(context.scope, project);
  const sessions = yield* (yield* ChatMemoryStorage).health(scope, sessionId);
  const reports = sessions.map(
    ({ sessionId, title, integration, status, checkpoint, fingerprint }) => ({
      sessionId,
      title,
      integration,
      status,
      fingerprint,
      checkpoint: checkpoint && createHash("sha256").update(checkpoint).digest("hex"),
    }),
  );
  if (!sessionId) return { reports };
  const [report] = reports;
  if (!report) return yield* fail("health", "Session not found in this project.");
  return report;
});

/** The question itself is saved already, and would otherwise be its own best match. */
export const executingTurns = ({ executingTurnIds }: RecallContext) =>
  executingTurnIds().pipe(Effect.catch(() => Effect.succeed<readonly string[]>([])));

export const search = Effect.fn("ChatMemory.search")(function* (
  context: RecallContext,
  {
    query,
    roles = memoryRoles,
    subjectId,
    project,
    limit = MATCHES,
    excerptWords,
    ...days
  }: MemorySearch,
): Effect.fn.Return<MemorySearchResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
  const { expression, required, excluded } = textSearch(query);
  if (!expression)
    return yield* fail(
      "search",
      excluded.length
        ? "Add a word or phrase to look for. A query cannot only exclude."
        : "The query has no words. memory.query can list messages without one.",
    );
  const memory = yield* ChatMemoryStorage;
  const clock = yield* clockOf(context);
  const { scope, name } =
    // Cake Chat belongs to no project, so it always has to name one.
    subjectId && project === undefined && context.scope.chatId !== CAKE_CHAT_SESSION_ID
      ? yield* memoryOfSubject(context.scope, subjectId)
      : yield* resolveMemory(context.scope, project);
  if (subjectId && project !== undefined) yield* requireSubject(scope, subjectId);
  const period = yield* resolvePeriod(days, clock);
  const executing = new Set(yield* executingTurns(context));
  const wanted = {
    scope,
    query,
    ...(excerptWords ? { excerptWords } : null),
    ...(subjectId ? { subjectId } : null),
    ...(period ? { period } : null),
  };
  const answered = ({ message }: { readonly message: { readonly turnId?: string } }) =>
    !message.turnId || !executing.has(message.turnId);
  const [role, both] = roles.filter((item) => item !== "agent");
  const found = role
    ? yield* memory.search({ ...wanted, ...(both ? null : { role }), limit: limit + SPARE_MATCHES })
    : [];
  const agentLimit = role ? Math.min(limit, AGENT_MATCHES) : limit;
  const foundAgents = roles.includes("agent")
    ? yield* memory.searchAgentMessages({ ...wanted, limit: agentLimit + SPARE_MATCHES })
    : [];
  const dialogue = withoutRepeats(found.filter(answered), ({ message }) => sameMessage(message));
  const agents = withoutRepeats(foundAgents.filter(answered), ({ message }) =>
    sameAgentMessage(message),
  );
  const present = yield* presenters(context.scope, clock);
  const matches = [
    ...dialogue.slice(0, limit).map(({ item: { message, excerpt }, repeats }) => ({
      subjectId: message.subjectId,
      match: { ...present.dialogue(message), excerpt: spaced(excerpt), ...counted(repeats) },
    })),
    ...agents.slice(0, agentLimit).map(({ item: { message, excerpt }, repeats }) => ({
      subjectId: message.subjectId,
      match: { ...present.agent(message), excerpt: spaced(excerpt), ...counted(repeats) },
    })),
  ];
  const ids = [...new Set(matches.map((item) => item.subjectId))];
  const views = yield* subjectViews(ids, scope);
  return {
    searched: name,
    timeZone: clock.timeZone,
    ...(required.length ? { required } : null),
    ...(excluded.length ? { excluded } : null),
    subjects: ids.flatMap((id) => {
      const view = views.get(id);
      return view
        ? [
            {
              ...presentSubject(view, clock),
              matches: matches.flatMap((item) => (item.subjectId === id ? [item.match] : [])),
            },
          ]
        : [];
    }),
    ...(dialogue.length > limit || agents.length > agentLimit ? { more: true } : null),
  };
});

/** A value that something is compared with, but not text that a search or function looks for. */
const comparedShortIds = /(?<=(?:=|<>)\s*|\bin\s*\((?:\s*'[^']*'\s*,)*\s*)'([0-9a-f]{8})'/gi;

/** A query can name a to-do by the short ID that results show. */
const fullSubjectIds = Effect.fnUntraced(function* (sql: string, subjectIds: readonly string[]) {
  const full = new Map<string, string>();
  for (const [, reference = ""] of sql.matchAll(comparedShortIds)) {
    const known = subjectIds.filter((id) => id.endsWith(reference.toLowerCase()));
    if (!known.length) continue;
    const found = resolveShortId(reference, known, "to-do");
    if (!found.ok) return yield* fail("query", found.error);
    full.set(reference, found.id);
  }
  return sql.replace(comparedShortIds, (literal, reference: string) =>
    full.has(reference) ? `'${full.get(reference)}'` : literal,
  );
});

/** Runs an agent's own SELECT over the messages that `search` could find for it. */
export const query = Effect.fn("ChatMemory.query")(function* (
  context: RecallContext,
  { sql, project, maxChars = MEMORY_QUERY_CHARS }: MemoryQuery,
): Effect.fn.Return<MemoryQueryResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
  const memory = yield* ChatMemoryStorage;
  const { scope, name } = yield* resolveMemory(context.scope, project);
  const { timeZone } = context;
  const views = yield* subjectViews(yield* memory.subjectIds(scope), scope);
  const { columns, rows, cut, stopped } = yield* memory.query(scope, {
    sql: yield* fullSubjectIds(sql, [...views.keys()]),
    maxChars,
    timeZone,
    exceptTurnIds: yield* executingTurns(context),
    subjects: [...views.values()].map(({ id, kind, title, state = null }) => ({
      id,
      kind,
      title,
      state,
    })),
    chats: (yield* memories())
      .filter((chat) => !scope.projectChatId || chat.chatId === scope.projectChatId)
      .map(({ chatId, name }) => ({
        id: chatId,
        name,
        link: messageReference(chatId, ""),
      })),
  });
  const notices = [
    ...(stopped === "rows"
      ? [`Only the first ${MEMORY_SQL_ROWS} rows. Aggregate, or page with LIMIT and OFFSET.`]
      : []),
    ...(stopped === "chars"
      ? [
          `Only the first ${rows.length} rows, because the result reached ${maxChars} characters. Select fewer columns, shorten text with substr() or snippet(), or pass a larger maxChars.`,
        ]
      : []),
    ...(cut
      ? ["…[+N] marks a value that lacks N characters. memory.read {messageId} has the whole text."]
      : []),
  ];
  return {
    searched: name,
    timeZone,
    columns,
    rows,
    ...(notices.length ? { notice: notices.join(" ") } : null),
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
const answersElsewhere = Effect.fnUntraced(function* (
  records: ChatRecordPage["records"],
  sideChatId?: string,
) {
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
      sideChatId,
    ),
  );
  return new Map(replies.flat().map((reply) => [reply.turnId, reply]));
});

/** Comments stay readable after a long text, so each has a limit of its own. */
function shownMessage({ text, attached = "", original }: ChatMessage, maximum: number) {
  const parts = [text, attached].map((part) => shorten(part, maximum));
  return {
    text: parts[0]?.text ?? "",
    ...(attached ? { attached: parts[1]?.text ?? "" } : null),
    ...(original === undefined ? null : { corrected: true as const }),
    ...(parts.some(({ totalChars }) => totalChars !== undefined)
      ? { totalChars: text.length + attached.length }
      : null),
  };
}

/** All of one message, from Cake's own copy, which outlives the sessions. */
export const savedMessage = Effect.fn("ChatMemory.savedMessage")(function* (
  context: RecallContext,
  messageId: string,
  project?: string,
) {
  const scope =
    project === undefined ? context.scope : (yield* resolveMemory(context.scope, project)).scope;
  const clock = yield* clockOf(context);
  const memory = yield* ChatMemoryStorage;
  const row = Number(messageId.slice(1));
  const present = yield* presenters(scope, clock);
  const found = messageId.startsWith("a")
    ? yield* memory.agentMessage(row, scope.sideChatId, scope.projectChatId).pipe(
        Effect.map(
          (message) =>
            message && {
              message,
              attached: "",
              original: "",
              shown: { ...present.agent(message), ...agentSource(message) },
              cited: { ...present.agent(message), ref: message.ref },
            },
        ),
      )
    : yield* memory.dialogueMessage(row, scope.sideChatId, scope.projectChatId).pipe(
        Effect.map(
          (message) =>
            message && {
              message,
              attached: message.attached ?? "",
              original: message.original ?? "",
              shown: { ...present.dialogue(message), ...dialogueSource(message, true) },
              cited: { ...present.dialogue(message), ...dialogueSource(message, false) },
            },
        ),
      );
  if (!found) return yield* fail("messageNotFound", `There is no message ${messageId}`);
  const ids = yield* memory.related(scope, messageId);
  const subjectId = ids.includes(found.message.subjectId) ? found.message.subjectId : ids[0];
  const view = subjectId && (yield* subjectViews([subjectId], scope)).get(subjectId);
  if (!view) return yield* fail("read", `Unknown message ${messageId}`);
  const { text, turnId, createdAt } = found.message;
  return {
    subject: presentSubject(view, clock),
    shown: found.shown,
    /** Who said it, when, and the link. */
    cited: found.cited,
    text,
    attached: found.attached,
    original: found.original,
    turnId,
    createdAt,
  };
});

const readMessage = Effect.fnUntraced(function* (
  context: RecallContext,
  messageId: string,
  offset: number,
  maxChars: number,
  project?: string,
) {
  const found = yield* savedMessage(context, messageId, project);
  const { subject } = found;
  const end = offset + maxChars;
  // Paging continues from the text into what was attached to it, and then into the original.
  let total = 0;
  const [text = "", attached, original] = [found.text, found.attached, found.original].map(
    (part) => {
      const start = total;
      total += part.length;
      return part.slice(Math.max(0, offset - start), Math.max(0, end - start));
    },
  );
  return {
    subject,
    timeZone: context.timeZone,
    messages: [
      {
        ...found.shown,
        text,
        ...(attached ? { attached } : null),
        ...(original ? { original } : null),
        ...(offset || end < total ? { totalChars: total } : null),
      },
    ],
    ...(end < total ? { nextOffset: end } : null),
  };
});

export const read = Effect.fn("ChatMemory.read")(function* (
  context: RecallContext,
  {
    project,
    sourceRef,
    sessionId,
    subjectId = "",
    roles,
    before,
    limit = MESSAGES,
    messageId,
    offset = 0,
    maxChars,
  }: MemoryRead,
): Effect.fn.Return<MemoryReadResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
  if (messageId !== undefined) {
    if (sessionId || sourceRef)
      return yield* fail("read", "Use a source filter with subjectId only.");
    return yield* readMessage(context, messageId, offset, maxChars ?? EXACT_CHARS, project);
  }
  const scope =
    project === undefined ? context.scope : (yield* resolveMemory(context.scope, project)).scope;
  if (project !== undefined) yield* requireSubject(scope, subjectId);
  if (sessionId && sourceRef) return yield* fail("read", "Use only one of sessionId or sourceRef.");
  const source = sourceRef
    ? (parseSessionLink(sourceRef)?.sessionId ??
      (parseSubagentLink(sourceRef) ? sourceRef : undefined))
    : sessionId;
  if (sourceRef && !source)
    return yield* fail("read", "Unknown source. Use a link from memory.outline.");
  const memory = yield* ChatMemoryStorage;
  const clock = yield* clockOf(context);
  const view = (yield* subjectViews([subjectId], scope)).get(subjectId);
  if (!view) return yield* fail("read", `Unknown subject ${subjectId}. No messages are available.`);
  const input = {
    subjectId,
    ...(roles ? { roles } : null),
    ...(source ? { sessionId: source } : null),
    ...(scope.projectChatId ? { projectChatId: scope.projectChatId } : null),
    ...(scope.sideChatId ? { sideChatId: scope.sideChatId } : null),
    ...(before ? { before } : null),
  };
  const messageChars = maxChars ?? MESSAGE_CHARS;
  const agentChars = maxChars ?? AGENT_CHARS;
  const full = yield* memory.subjectRecords({ ...input, limit });
  const count = fitting(
    full.records.map((record) => {
      if (record._tag === "Agent") return Math.min(record.message.text.length, agentChars);
      const { text, attached = "" } = shownMessage(record.message, messageChars);
      return text.length + attached.length;
    }),
  );
  // Read again, so that the cursor continues where this page ends.
  const page =
    count < full.records.length ? yield* memory.subjectRecords({ ...input, limit: count }) : full;
  const asked = new Set(
    page.records.flatMap(({ _tag, message }) =>
      _tag === "Dialogue" && message.role === "user" ? [message.turnId] : [],
    ),
  );
  const present = yield* presenters(scope, clock);
  const answers = source ? undefined : yield* answersElsewhere(page.records, scope.sideChatId);
  // The latest of several equal notices stands for all of them.
  const shown = withoutRepeats(page.records.toReversed(), (record) =>
    record._tag === "Agent"
      ? record.message.missing
        ? sameAgentMessage(record.message)
        : savedMessageId("a", record.message.id)
      : savedMessageId("m", record.message.id),
  ).reverse();
  return {
    subject: presentSubject(view, clock),
    timeZone: clock.timeZone,
    messages: shown.map(({ item: record, repeats }): MemoryMessage | MemoryAgentMessage => {
      if (record._tag === "Dialogue") {
        const { message } = record;
        return {
          ...present.dialogue(message),
          // The answer to an automatic input has no user message that could name the turn.
          ...dialogueSource(message, message.role === "user" || !asked.has(message.turnId)),
          ...shownMessage(message, messageChars),
        };
      }
      const { message } = record;
      const answer = message.direction === "received" ? answers?.get(message.turnId) : undefined;
      return {
        ...present.agent(message),
        ...agentSource(message),
        ...shorten(message.text, agentChars),
        ...counted(repeats),
        ...(answer
          ? {
              answer: {
                id: savedMessageId("m", answer.id),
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
