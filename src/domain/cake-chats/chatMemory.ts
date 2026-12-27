import { Effect } from "effect";
import {
  ChatMemoryError,
  isChatTopicId,
  type ChatMessage,
  type ChatSubject,
  type ChatSubjectTarget,
  type ChatSubjectView,
} from "../../contracts/cake-chats/chat-memory";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import {
  CAKE_CHAT_TODO_SCOPE,
  projectTodoRecommendationItem,
  type ProjectTodo,
} from "../../contracts/projects/project-todos";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { UNKNOWN_TODO_TITLE, UNTITLED_TOPIC_TITLE } from "../../utils/topic-title";
import { list as listTodos, lookup as lookupTodos } from "../projects/projectTodos";
import { projectChatSessionId } from "./cakeChatLocations";

/** Subjects in a new session's Recently discussed list. */
export const RECENT_SUBJECTS = 20;

const todoError = (error: { readonly message: string }) =>
  new ChatMemoryError({ operation: "todos", message: error.message });

/** The to-do list a permanent chat owns, or undefined if its project was removed. */
export const todoScopeOf = Effect.fn("ChatMemory.todoScopeOf")(function* (chatId: string) {
  if (chatId === CAKE_CHAT_SESSION_ID) return CAKE_CHAT_TODO_SCOPE;
  return (yield* ApplicationState)
    .snapshot()
    .projects.find((project) => projectChatSessionId(project.path) === chatId)?.path;
});

/** A to-do as a subject. `undefined` if it is in neither this chat's list nor a project's. */
export const todoTarget = Effect.fn("ChatMemory.todoTarget")(function* (
  chatId: string,
  todoId: string,
): Effect.fn.Return<ChatSubjectTarget | undefined, ChatMemoryError, ApplicationState> {
  const own = yield* todoScopeOf(chatId);
  const projects =
    chatId === CAKE_CHAT_SESSION_ID
      ? (yield* ApplicationState).snapshot().projects.map((project) => project.path)
      : [];
  for (const scope of own === undefined ? projects : [own, ...projects]) {
    const [todo] = yield* lookupTodos(scope, [todoId]).pipe(Effect.mapError(todoError));
    if (todo)
      return {
        _tag: "Todo",
        id: todoId,
        chatId: scope === CAKE_CHAT_TODO_SCOPE ? CAKE_CHAT_SESSION_ID : projectChatSessionId(scope),
      };
  }
  return undefined;
});

const time = (value: string | undefined) => {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
};
function todoView(todo: ProjectTodo, subject?: ChatSubject): ChatSubjectView {
  const created = time(todo.createdAt) ?? subject?.firstMessageAt ?? time(todo.modifiedAt) ?? 0;
  return {
    id: todo.id,
    kind: "todo",
    title: todo.title,
    state: todo.state,
    ...(todo.needsAttention ? { needsAttention: true } : null),
    createdAt: created,
    ...(subject ? { lastDiscussedAt: subject.lastMessageAt } : null),
  };
}

/** Adds what the to-do lists know. Keeps the order. */
export const describeSubjects = Effect.fn("ChatMemory.describeSubjects")(function* (
  subjects: readonly ChatSubject[],
) {
  const todos = new Map<string, ProjectTodo>();
  const lists = new Set(subjects.flatMap(({ kind, chatId }) => (kind === "todo" ? [chatId] : [])));
  for (const chatId of lists) {
    const scope = yield* todoScopeOf(chatId);
    if (scope === undefined) continue;
    const ids = subjects.flatMap((item) =>
      item.kind === "todo" && item.chatId === chatId ? [item.id] : [],
    );
    for (const todo of yield* lookupTodos(scope, ids).pipe(Effect.mapError(todoError)))
      todos.set(todo.id, todo);
  }
  return subjects.map((subject): ChatSubjectView => {
    const todo = todos.get(subject.id);
    if (todo) return todoView(todo, subject);
    return {
      id: subject.id,
      kind: subject.kind,
      title: subject.title ?? UNKNOWN_TODO_TITLE,
      createdAt: subject.firstMessageAt,
      lastDiscussedAt: subject.lastMessageAt,
    };
  });
});

/** Everything a new session of this chat starts with, besides its prompts. */
export const baselineSubjects = Effect.fn("ChatMemory.baselineSubjects")(function* (
  scope: ChatScope,
) {
  const memory = yield* ChatMemoryStorage;
  const todoScope = yield* todoScopeOf(scope.chatId);
  const open =
    todoScope === undefined
      ? []
      : (yield* listTodos(todoScope).pipe(Effect.mapError(todoError))).items.filter(
          (todo) => todo.state === "open" && !todo.snoozedUntil,
        );
  const discussed = new Map(
    (yield* memory.subjects(
      open.map((todo) => todo.id),
      scope.sideChatId,
    )).map((subject) => [subject.id, subject]),
  );
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find(({ path }) => path === todoScope);
  const pick = project?.todoRecommendation;
  return {
    openTodos: open.map((todo) => todoView(todo, discussed.get(todo.id))),
    ...(project
      ? { currentPick: (pick && projectTodoRecommendationItem(open, pick)?.id) ?? null }
      : null),
    recent: yield* memory
      .recentSubjects({ ...scope, permanentOnly: true }, RECENT_SUBJECTS)
      .pipe(Effect.flatMap(describeSubjects)),
  };
});

/** What the user can browse: every subject of a chat, most recently discussed first. */
export const browseSubjects = Effect.fn("ChatMemory.browseSubjects")(function* (
  scope: ChatScope,
  limit: number,
) {
  const found = yield* (yield* ChatMemoryStorage).recentSubjects(scope, limit + 1);
  return {
    subjects: yield* describeSubjects(found.slice(0, limit)),
    more: found.length > limit,
  };
});

/** One dialogue message to remember, as the runtime that carried it knows it. */
export interface DialogueMessage {
  readonly turnId: string;
  readonly sourceSessionId: string;
  readonly messageId?: string;
  readonly text: string;
  readonly attached?: string;
  readonly createdAt: number;
}

/** A whole message, for an agent. */
export const messageText = ({ text, attached }: Pick<ChatMessage, "text" | "attached">) =>
  [text, attached].filter(Boolean).join("\n\n");

export const currentTarget = Effect.fn("ChatMemory.currentTarget")(function* (scope: ChatScope) {
  const current = yield* (yield* ChatMemoryStorage).currentSubject(scope);
  if (!current) return { _tag: "NewTopic", title: UNTITLED_TOPIC_TITLE } as const;
  return isChatTopicId(current.id)
    ? ({ _tag: "Topic", id: current.id } as const)
    : ({ _tag: "Todo", id: current.id, chatId: current.chatId } as const);
});

/** Call when the session accepts the message, and again to add its ID there. Without a call to
 * set another subject, a message continues the current one. */
export const rememberUserMessage = Effect.fn("ChatMemory.rememberUserMessage")(function* (
  scope: ChatScope,
  {
    subject,
    ...message
  }: DialogueMessage & {
    /** Already known, because the user wrote from a to-do. */
    readonly subject?: ChatSubjectTarget;
  },
) {
  yield* (yield* ChatMemoryStorage).save([
    {
      ...scope,
      ...message,
      key: message.turnId,
      role: "user",
      subject: subject ?? (yield* currentTarget(scope)),
    },
  ]);
});

/** What the agent said stays with the message it answers. An automatic input is not dialogue
 * itself. The answer to one goes where its turn was placed, or else to the current subject. */
export const rememberReply = Effect.fn("ChatMemory.rememberReply")(function* (
  scope: ChatScope,
  message: DialogueMessage & { readonly messageId: string; readonly interim?: true },
) {
  yield* (yield* ChatMemoryStorage).save([
    {
      ...scope,
      ...message,
      key: `${message.sourceSessionId}:${message.messageId}`,
      role: "assistant",
      subject: { _tag: "SameTurn", otherwise: yield* currentTarget(scope) },
    },
  ]);
});
