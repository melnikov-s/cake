import { Clock, Effect } from "effect";
import {
  CAKE_CHAT_REFERENCE,
  CAKE_CHAT_SESSION_ID,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  ChatMemoryError,
  type ChatMessage,
  type ChatSubjectView,
} from "../../contracts/cake-chats/chat-memory";
import type {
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

/** Views of these subjects with the dates of all their messages, by ID. */
const subjectViews = Effect.fnUntraced(function* (ids: readonly string[], scope: ChatScope) {
  const views = yield* describeSubjects(
    yield* (yield* ChatMemoryStorage).subjects(ids, scope.sideChatId),
  );
  return new Map<string, ChatSubjectView>(views.map((view) => [view.id, view]));
});

/** A subject belongs to one project, so naming it says which. */
const memoryOfSubject = Effect.fnUntraced(function* (scope: ChatScope, subjectId: string) {
  const [subject] = yield* (yield* ChatMemoryStorage).subjects([subjectId], scope.sideChatId);
  if (!subject) return yield* fail("search", `No messages are filed under ${subjectId}`);
  const [view] = yield* describeSubjects([subject]);
  return {
    scope: subject.chatId === scope.chatId ? scope : { chatId: subject.chatId },
    name: view?.title ?? subjectId,
  };
});

export const search = Effect.fn("ChatMemory.search")(function* (
  context: RecallContext,
  { query, subjectId, project, limit = MATCHES, ...days }: MemorySearch,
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
  const matches = (yield* memory.search({
    scope,
    query,
    ...(subjectId ? { subjectId } : null),
    ...(period ? { period } : null),
    limit: limit + 10,
  }))
    .filter(({ message }) => !message.turnId || !executing.has(message.turnId))
    .slice(0, limit);
  const row = yield* messageRow(
    context.scope,
    clock,
    matches.map(({ message }) => message),
  );
  const views = yield* subjectViews(
    [...new Set(matches.map(({ message }) => message.subjectId))],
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

export const read = Effect.fn("ChatMemory.read")(function* (
  context: RecallContext,
  { subjectId, before, limit = MESSAGES }: MemoryRead,
): Effect.fn.Return<MemoryReadResult, ChatMemoryError, ApplicationState | ChatMemoryStorage> {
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
  const full = yield* memory.subjectMessages({ ...input, limit });
  const count = fitting(
    full.messages.map((message) => {
      const { text, attached = "" } = shownMessage(message);
      return text.length + attached.length;
    }),
  );
  // Read again, so that the cursor continues where this page ends.
  const page =
    count < full.messages.length ? yield* memory.subjectMessages({ ...input, limit: count }) : full;
  const row = yield* messageRow(scope, clock, page.messages);
  return {
    subject: presentSubject(view, clock),
    timeZone: clock.timeZone,
    messages: page.messages.map((message): MemoryMessage => ({
      ...row(message),
      ...shownMessage(message),
    })),
    ...(page.before ? { before: page.before } : null),
  };
});
