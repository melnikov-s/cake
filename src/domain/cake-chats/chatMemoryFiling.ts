import type { SessionRuntimeError } from "../../services/integrations/CakeSessionRuntimes";
import { Clock, Effect, Option, Schema } from "effect";
import {
  ChatMemoryError,
  isChatTopicId,
  type ChatSubject,
  type ChatSubjectTarget,
} from "../../contracts/cake-chats/chat-memory";
import type {
  MemoryLink,
  MemoryRenameTopic,
  MemorySetSubject,
  PromoteTopic,
  StartedWork,
} from "../../contracts/cake-chats/chat-memory-operations";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import type { InternalInput } from "../../contracts/conversations/internal-input";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import { ProjectTodo } from "../../contracts/projects/project-todos";
import { parseSubagentLink } from "../../contracts/subagents/subagent-reference";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import * as projectTodos from "../projects/projectTodos";
import { describeSubjects, todoScopeOf, todoTarget } from "./chatMemory";

/** The chat or side chat an agent works in, and what it is answering right now. */
export interface FilingContext {
  readonly scope: ChatScope;
  /** Only ordinary sessions have a distinct scope for filing their own turns. */
  readonly sessionId?: string;
  readonly executingTurnIds: () => Effect.Effect<
    readonly string[],
    ChatMemoryError | SessionRuntimeError
  >;
  readonly onCreatingTodo?: (id: string) => void;
  /** The turn shows the results of these agents. */
  readonly onShown?: (agents: readonly string[]) => void;
}

const decodeReport = Schema.decodeUnknownOption(Schema.Struct({ handleId: Schema.String }));

const fail = (message: string) => new ChatMemoryError({ operation: "file", message });

export const executing = ({ executingTurnIds }: FilingContext) =>
  executingTurnIds().pipe(
    Effect.mapError((cause) => fail(cause instanceof Error ? cause.message : String(cause))),
  );

/** The newest user message that is executing. A steered message joins the turn it interrupts, and
 * is then the one the agent files. Undefined while only automatic inputs execute. */
const currentMessage = Effect.fn("ChatMemory.currentMessage")(function* (context: FilingContext) {
  const memory = yield* ChatMemoryStorage;
  return (yield* memory.userMessages(filingScope(context), yield* executing(context))).at(-1);
});

/** Without a user message, it is the answer to a worker's report or another automatic input. */
export const answeredTurn = Effect.fn("ChatMemory.answeredTurn")(function* (
  context: FilingContext,
) {
  return (yield* currentMessage(context))?.turnId ?? (yield* executing(context)).at(-1);
});

const useAttention =
  "Nothing is shown. If the user should see the result, put it in the to-do's Latest update and set needsAttention with todos.update.";

/**
 * Lets the current background turn show its result. It must belong to what the user discusses now.
 * Only their own messages and clicks change that. Cake compared the two when the report arrived,
 * so what the agent files or links in this turn cannot make another result fit.
 */
export const showResult = Effect.fn("ChatMemory.showResult")(function* (
  context: FilingContext,
  subjectId: string,
) {
  const { scope } = context;
  // The text of these turns is in the chat already.
  if (scope.sideChatId || (yield* currentMessage(context))) return;
  const memory = yield* ChatMemoryStorage;
  const turnIds = yield* executing(context);
  if ((yield* memory.openedTurns(scope.chatId)).some(({ turnId }) => turnIds.includes(turnId)))
    return;
  const current = yield* memory.currentSubject(scope);
  const name = `${isChatTopicId(subjectId) ? "topic" : "to-do"} ${subjectId}`;
  if (current?.id !== subjectId)
    return yield* fail(`The user is not discussing ${name} now. ${useAttention}`);
  const agents = yield* memory.currentReporters(scope.chatId, turnIds);
  if (!agents.length)
    return yield* fail(
      `Nothing this turn received is from work that was started under ${name} or linked to it before the report arrived. ${useAttention}`,
    );
  yield* memory.saveShownTurns(scope, turnIds, yield* Clock.currentTimeMillis);
  context.onShown?.(agents);
  for (const agent of agents) {
    const sessionId = parseSessionLink(agent)?.sessionId;
    // A session that was started under a topic can have a to-do of its own.
    const todo = sessionId ? yield* projectTodos.ofSession(sessionId) : undefined;
    const target = todo && (yield* todoTarget(scope.chatId, todo.id));
    const list = target?._tag === "Todo" ? yield* todoScopeOf(target.chatId) : undefined;
    if (todo && list !== undefined)
      yield* projectTodos
        .settleShownResult(list, todo.id)
        .pipe(Effect.mapError((error) => fail(error.message)));
  }
});

const viewOf = Effect.fnUntraced(function* (subject: ChatSubject | undefined, id: string) {
  const [view] = subject ? yield* describeSubjects([subject]) : [];
  if (!view) return yield* fail(`Unknown subject ${id}`);
  return view;
});
const describe = Effect.fnUntraced(function* (id: string, { sideChatId }: ChatScope) {
  const [subject] = yield* (yield* ChatMemoryStorage).subjects([id], sideChatId);
  return yield* viewOf(subject, id);
});

const requireTodo = Effect.fnUntraced(function* (chatId: string, todoId: string) {
  const target = yield* todoTarget(chatId, todoId);
  if (!target) return yield* fail(`To-do ${todoId} is not in this chat's list`);
  return target;
});

const filingScope = ({ scope, sessionId }: FilingContext): ChatScope =>
  sessionId ? { ...scope, chatId: sessionId } : scope;

const requireTopic = Effect.fnUntraced(function* (scope: ChatScope, topicId: string) {
  const [topic] = yield* (yield* ChatMemoryStorage).subjects([topicId], scope.sideChatId);
  if (topic?.chatId !== scope.chatId)
    return yield* fail(`Unknown topic ${topicId}: it does not belong to this chat`);
  return { _tag: "Topic", id: topicId } as const;
});

export const link = Effect.fn("ChatMemory.link")(function* (
  { scope }: FilingContext,
  input: MemoryLink,
) {
  const { subjectId, messageId } = input;
  const target = isChatTopicId(subjectId)
    ? yield* requireTopic(scope, subjectId)
    : yield* requireTodo(scope.chatId, subjectId);
  yield* (yield* ChatMemoryStorage).link(
    scope,
    messageId,
    subjectId,
    target._tag === "Todo" ? target.chatId : undefined,
  );
  return input;
});

export const setSubject = Effect.fn("ChatMemory.setSubject")(function* (
  context: FilingContext,
  { todoId, topicId, newTopic, turnIds }: MemorySetSubject,
) {
  const scope = filingScope(context);
  const memory = yield* ChatMemoryStorage;
  const target: ChatSubjectTarget | undefined = todoId
    ? yield* requireTodo(context.scope.chatId, todoId)
    : topicId
      ? yield* requireTopic(context.scope, topicId)
      : newTopic
        ? { _tag: "NewTopic", title: newTopic }
        : undefined;
  if (!target) return yield* fail("Pass todoId, topicId or newTopic");
  if (turnIds) {
    const known = new Set(yield* memory.turns(scope, turnIds));
    const unknown = turnIds.filter((id) => !known.has(id));
    if (unknown.length) return yield* fail(`Unknown turn ID ${unknown.join(", ")}`);
    const filed = yield* memory.file(scope, turnIds, target);
    return yield* viewOf(filed, filed.id);
  }
  const turnId = yield* answeredTurn(context);
  if (turnId === undefined)
    return yield* fail("Nothing is being answered now. Pass turnIds to move an earlier message.");
  const at = yield* Clock.currentTimeMillis;
  const filed = yield* memory.placeTurn(scope, { id: turnId, at }, target);
  return yield* viewOf(filed, filed.id);
});

/** The sessions and subagents that an automatic input speaks for. */
function reporters(
  chatAddress: string,
  { text, internal }: { readonly text: string; readonly internal?: InternalInput },
) {
  const sender = parseCrossSessionMessage(text)?.metadata.sender.sessionId;
  const updates =
    internal?._tag === "AgentUpdate"
      ? [internal.update]
      : internal?._tag === "UpdateBatch"
        ? (internal.updates ?? [])
        : [];
  const notices =
    internal?._tag === "UpdateBatch"
      ? [...internal.notices, ...(internal.reportNotices ?? [])]
      : [];
  const unseen = internal?._tag === "UpdateBatch" ? (internal.unseenAgents ?? []) : [];
  const report =
    internal?._tag === "SubagentCompletion"
      ? Option.getOrUndefined(decodeReport(internal.details))
      : undefined;
  return {
    sessionIds: [
      ...(sender ? [sender] : []),
      ...updates.flatMap(({ source }) => parseSessionLink(source.href)?.sessionId ?? []),
      ...notices.flatMap(({ crossSession }) => crossSession?.sender.sessionId ?? []),
      ...unseen.flatMap((agent) => parseSessionLink(agent)?.sessionId ?? []),
    ],
    workers: [
      ...(report ? [{ parentSessionId: chatAddress, handleId: report.handleId }] : []),
      ...updates.flatMap(({ source }) => parseSubagentLink(source.href) ?? []),
      ...unseen.flatMap((agent) => parseSubagentLink(agent) ?? []),
    ],
  };
}

/** The to-do that a worker's report is about, which is the one it works for. Undefined if it has
 * none, or if the input brings reports about several. */
export const reportedTodo = Effect.fn("ChatMemory.reportedTodo")(function* (
  { chatId, sideChatId }: ChatScope,
  input: { readonly text: string; readonly internal?: InternalInput },
) {
  const { sessionIds, workers } = reporters(sideChatId ?? chatId, input);
  const todos = yield* Effect.all([
    ...sessionIds.map((id) => projectTodos.ofSession(id)),
    ...workers.map(({ parentSessionId, handleId }) =>
      projectTodos.ofSubagent(parentSessionId, handleId),
    ),
  ]);
  const [id, ...others] = new Set(todos.map((todo) => todo?.id));
  return id === undefined || others.length ? undefined : yield* todoTarget(chatId, id);
});

export const renameTopic = Effect.fn("ChatMemory.renameTopic")(function* (
  { scope }: Pick<FilingContext, "scope">,
  { topicId, title }: MemoryRenameTopic,
) {
  const memory = yield* ChatMemoryStorage;
  yield* requireTopic(scope, topicId);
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
  const move = (target: ChatSubjectTarget, createdId?: string) =>
    memory.moveTopic(id, target).pipe(
      Effect.mapError((error) =>
        createdId
          ? fail(
              `To-do ${createdId} was created, but the topic was not moved: ${error.message}. Retry with this todoId.`,
            )
          : error,
      ),
      Effect.andThen(
        projectTodos
          .recoverTopicMoves()
          .pipe(
            Effect.mapError((error) =>
              fail("Topic moved; session link update pending: " + error.message),
            ),
          ),
      ),
      Effect.uninterruptible,
    );
  if (todoId) {
    const target = yield* requireTodo(scope.chatId, todoId);
    yield* move(target);
    return { todoId, messages: topic.messageCount };
  }
  const list = yield* todoScopeOf(scope.chatId);
  if (list === undefined || !title) return yield* fail("This chat has no to-do list");
  const created = yield* projectTodos
    .create(list, { title, description: "" }, { onCreating: context.onCreatingTodo })
    .pipe(Effect.mapError((error) => fail(error.message)));
  yield* move({ _tag: "Todo", id: created.id, chatId: scope.chatId }, created.id);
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

const hasStarted = ({ result }: StartedWork) =>
  Option.exists(decodeWork(result), ({ ok }) => ok !== false);
const workTodoId = Effect.fnUntraced(function* ({ command, input, result }: StartedWork) {
  const work = Option.getOrUndefined(decodeWork(result));
  if (!work) return undefined;
  const named = command === "todos.create" ? work.id : (work.todoId ?? input.todoId);
  if (isTodoId(named)) return named;
  // Cake tracks a new session under a to-do of its own when none was named.
  return command === "sessions.create" && work.sessionId
    ? (yield* projectTodos.ofSession(work.sessionId))?.id
    : undefined;
});

/** The work has already started, so a failure here must not make it look failed. */
export const fileWork = Effect.fn("ChatMemory.fileWork")(function* (
  context: FilingContext,
  work: StartedWork,
) {
  const { command } = work;
  const ignoring = (message: string) =>
    Effect.catch((error: { readonly message: string }) =>
      Effect.logWarning(message, { command, error: error.message }).pipe(Effect.as(undefined)),
    );
  return yield* Effect.gen(function* () {
    const { scope } = context;
    const { sideChatId, chatId } = scope;
    if (!hasStarted(work)) return undefined;
    const id = yield* workTodoId(work);
    if (id === undefined) return null;
    const target = yield* todoTarget(chatId, id);
    const list = target?._tag === "Todo" ? yield* todoScopeOf(target.chatId) : undefined;
    if (!target || list === undefined) return undefined;
    const { title } = yield* projectTodos.read(list, id);
    // Sessions and subagents can also start for a to-do that existed before.
    const isNew = work.input.todoId === undefined;
    yield* Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      if (sideChatId && isNew) yield* memory.addSideChatTodo({ chatId, sideChatId }, id);
      const turnId = (yield* currentMessage(context))?.turnId;
      if (turnId) yield* memory.file(scope, [turnId], target);
    }).pipe(ignoring("The message that started this work was not filed under its to-do"));
    return { id, title, isNew };
  }).pipe(ignoring("The to-do of this work could not be looked up"));
});

/** The to-do of the current message, if a session in this project could join it. Cake asks the
 * agent then: joining it unasked can hide unrelated work there, and a new one can be a duplicate. */
export const currentTodoFor = Effect.fn("ChatMemory.currentTodoFor")(function* (
  context: FilingContext,
  workspacePath: string,
) {
  const id = (yield* currentMessage(context))?.subjectId;
  if (!id || isChatTopicId(id)) return undefined;
  const { chatId, sideChatId } = context.scope;
  return yield* projectTodos.existingTaskScope(workspacePath, id, sideChatId ?? chatId).pipe(
    Effect.flatMap((list) => projectTodos.read(list, id)),
    // Refused, so there is only one possibility left: a new to-do.
    Effect.orElseSucceed(() => undefined),
  );
});
