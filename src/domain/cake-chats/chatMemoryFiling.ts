import { Effect, Option, Schema } from "effect";
import {
  ChatMemoryError,
  isChatTopicId,
  type ChatSubjectTarget,
} from "../../contracts/cake-chats/chat-memory";
import type {
  MemoryRenameTopic,
  MemorySetSubject,
  PromoteTopic,
  StartedWork,
} from "../../contracts/cake-chats/chat-memory-operations";
import { ProjectTodo } from "../../contracts/projects/project-todos";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import * as projectTodos from "../projects/projectTodos";
import { projectChatSessionId } from "./cakeChatLocations";
import { describeSubjects, todoScopeOf, todoTarget } from "./chatMemory";

/** The chat or side chat an agent works in, and what it is answering right now. */
export interface FilingContext {
  readonly scope: ChatScope;
  readonly executingTurnIds: () => Effect.Effect<readonly string[], unknown>;
}

const fail = (message: string) => new ChatMemoryError({ operation: "file", message });

/** The newest user message that is executing. A steered message joins the turn it interrupts, and
 * is then the one the agent files. Undefined while only automatic inputs execute. */
const currentMessage = Effect.fn("ChatMemory.currentMessage")(function* ({
  scope,
  executingTurnIds,
}: FilingContext) {
  const turnIds = yield* executingTurnIds().pipe(
    Effect.mapError((cause) => fail(cause instanceof Error ? cause.message : String(cause))),
  );
  return (yield* (yield* ChatMemoryStorage).userMessages(scope, turnIds)).at(-1);
});

const describe = Effect.fnUntraced(function* (id: string, { sideChatId }: ChatScope) {
  const [view] = yield* describeSubjects(
    yield* (yield* ChatMemoryStorage).subjects([id], sideChatId),
  );
  if (!view) return yield* fail(`Unknown subject ${id}`);
  return view;
});

const requireTodo = Effect.fnUntraced(function* (chatId: string, todoId: string) {
  const target = yield* todoTarget(chatId, todoId);
  if (!target) return yield* fail(`To-do ${todoId} is not in this chat's list`);
  return target;
});

export const setSubject = Effect.fn("ChatMemory.setSubject")(function* (
  context: FilingContext,
  { todoId, topicId, newTopic, turnIds }: MemorySetSubject,
) {
  const { scope } = context;
  const memory = yield* ChatMemoryStorage;
  const target: ChatSubjectTarget | undefined = todoId
    ? yield* requireTodo(scope.chatId, todoId)
    : topicId
      ? { _tag: "Topic", id: topicId }
      : newTopic
        ? { _tag: "NewTopic", title: newTopic }
        : undefined;
  if (!target) return yield* fail("Pass todoId, topicId or newTopic");
  if (turnIds) {
    const known = new Set((yield* memory.userMessages(scope, turnIds)).map((item) => item.turnId));
    const unknown = turnIds.filter((id) => !known.has(id));
    if (unknown.length)
      return yield* fail(`No user message in this chat has turn ID ${unknown.join(", ")}`);
  }
  const current = turnIds ? undefined : (yield* currentMessage(context))?.turnId;
  if (!turnIds && !current)
    return yield* fail(
      "This turn has no user message to file. A reply to an automatic message stays with the current subject. Pass turnIds to move an earlier message.",
    );
  const filed = yield* memory.file(scope, turnIds ?? (current ? [current] : []), target);
  return yield* describe(filed.id, scope);
});

export const renameTopic = Effect.fn("ChatMemory.renameTopic")(function* (
  { scope }: Pick<FilingContext, "scope">,
  { topicId, title }: MemoryRenameTopic,
) {
  const memory = yield* ChatMemoryStorage;
  const [topic] = yield* memory.subjects([topicId], scope.sideChatId);
  if (topic?.chatId !== scope.chatId)
    return yield* fail(`Topic ${topicId} does not belong to this chat`);
  yield* memory.renameTopic(topicId, title);
  return yield* describe(topicId, scope);
});

/** A topic becomes a to-do, or part of one, with everything said about it. */
export const promoteTopic = Effect.fn("ChatMemory.promoteTopic")(function* (
  context: FilingContext,
  { topicId, todoId, title }: PromoteTopic,
) {
  const { scope } = context;
  // Its topics can also hold messages of the main chat, which a side chat must not move.
  if (scope.sideChatId)
    return yield* fail(
      "A side chat cannot promote a topic. Use todos.create, which files the current message.",
    );
  const memory = yield* ChatMemoryStorage;
  const id = topicId ?? (yield* currentMessage(context))?.subjectId;
  if (!id) return yield* fail("This turn has no user message. Pass topicId.");
  if (!isChatTopicId(id)) return yield* fail(`This message is already filed under to-do ${id}`);
  const [topic] = yield* memory.subjects([id]);
  if (topic?.chatId !== scope.chatId)
    return yield* fail(`Topic ${id} does not belong to this chat`);
  if (todoId) {
    const target = yield* requireTodo(scope.chatId, todoId);
    yield* memory.moveTopic(id, target);
    return { todoId, messages: topic.messageCount };
  }
  const list = yield* todoScopeOf(scope.chatId);
  if (list === undefined || !title) return yield* fail("This chat has no to-do list");
  const created = yield* projectTodos
    .create(list, { title, description: "" })
    .pipe(Effect.mapError((error) => fail(error.message)));
  yield* memory
    .moveTopic(id, { _tag: "Todo", id: created.id, chatId: scope.chatId })
    .pipe(
      Effect.mapError((error) =>
        fail(
          `To-do ${created.id} was created, but the topic was not moved: ${error.message}. Retry with this todoId.`,
        ),
      ),
    );
  return { todoId: created.id, messages: topic.messageCount };
});

const TodoId = ProjectTodo.fields.id;
const Work = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  id: Schema.optionalKey(Schema.Unknown),
  todoId: Schema.optionalKey(Schema.Unknown),
  sessionId: Schema.optionalKey(Schema.String),
});
const decodeWork = Schema.decodeUnknownOption(Work);
const isTodoId = Schema.is(TodoId);

const workTodoId = Effect.fnUntraced(function* ({ command, input, result }: StartedWork) {
  const work = Option.getOrUndefined(decodeWork(result));
  if (!work || work.ok === false) return undefined;
  const named = command === "todos.create" ? work.id : (work.todoId ?? input.todoId);
  if (isTodoId(named)) return named;
  // Cake tracks a new session under a to-do of its own when none was named.
  return command === "sessions.create" && work.sessionId
    ? (yield* projectTodos.ofSession(work.sessionId))?.id
    : undefined;
});

/** The work has already started, so a message that cannot be filed must not make it look failed. */
export const fileWork = Effect.fn("ChatMemory.fileWork")(
  function* (context: FilingContext, work: StartedWork) {
    const { scope } = context;
    const todoId = yield* workTodoId(work);
    const target = todoId && (yield* todoTarget(scope.chatId, todoId));
    const { sideChatId, chatId } = scope;
    // Sessions and subagents can also start for a to-do that existed before.
    if (target && sideChatId && work.input.todoId === undefined)
      yield* (yield* ChatMemoryStorage).addSideChatTodo({ chatId, sideChatId }, todoId);
    const turnId = target && (yield* currentMessage(context))?.turnId;
    if (target && turnId) yield* (yield* ChatMemoryStorage).file(scope, [turnId], target);
  },
  (effect, _context, { command }) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("The message that started this work was not filed under its to-do", {
          command,
          error: error.message,
        }),
      ),
    ),
);

/** Without this, a session started for the current to-do would get a second to-do of its own.
 * Only an open one in the session's own project, because no other can accept it. */
export const todoForSession = Effect.fn("ChatMemory.todoForSession")(function* (
  context: FilingContext,
  workspacePath: string,
) {
  const id = (yield* currentMessage(context))?.subjectId;
  if (!id || isChatTopicId(id)) return undefined;
  const target = yield* todoTarget(context.scope.chatId, id);
  if (target?._tag !== "Todo" || target.chatId !== projectChatSessionId(workspacePath))
    return undefined;
  return (yield* describe(id, context.scope)).state === "open" ? id : undefined;
});
