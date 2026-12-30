import { Context, Effect, Stream } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { ChatSubjectId, isChatTopicId } from "../../contracts/cake-chats/project-chat-topic";
import { CAKE_CHAT_TODO_SCOPE, type ProjectTodo } from "../../contracts/projects/project-todos";
import { ProjectError } from "../../contracts/projects/project-error";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { ProjectTodoAssociation } from "../../contracts/projects/project-todos";
import type { DiscussedTodosUpdate } from "../../contracts/projects/shared-todo-conversation";
import { accessibleTopicSessions } from "./projectTopicSources";
import { read as readMessage } from "../conversations/messageReferences";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { projectChatSessionId } from "./cakeChatLocations";
import { lookup } from "../projects/projectTodos";
import { chatStorage } from "./chatForks";
import { savedRow } from "./chatTranscript";

const denied = () =>
  new ProjectError({
    operation: "sharedTodoConversation",
    message: "Project to-do is not available in this chat",
  });

export const allowedTodoProject = Effect.fn("SharedTodo.allowedProject")(function* (
  caller: string,
  scope: string,
) {
  if (caller !== CAKE_CHAT_SESSION_ID && caller !== projectChatSessionId(scope)) return false;
  return (
    (yield* ApplicationState).snapshot().projects.some((project) => project.path === scope) &&
    (yield* (yield* ProjectAccess).isAllowed(scope))
  );
});

/** Resolve the canonical list, never infer project ownership from a message/title/session link.
 * Leaves out what the caller cannot read. Reads each list once for all of these IDs. */
export const findSharedTodos = Effect.fn("SharedTodo.findMany")(function* (
  caller: string,
  ids: readonly string[],
  scope?: string,
) {
  const matches = new Map<string, { scope: string; todo: ProjectTodo }>();
  if (!ids.length) return matches;
  const projects = (yield* ApplicationState).snapshot().projects;
  const requested =
    scope ??
    (caller === CAKE_CHAT_SESSION_ID
      ? undefined
      : projects.find((project) => projectChatSessionId(project.path) === caller)?.path);
  if (requested === undefined && caller !== CAKE_CHAT_SESSION_ID) return matches;
  if (requested !== undefined && !(yield* allowedTodoProject(caller, requested))) return matches;
  // Attribution receipts predate this feature and carry a UUID, not a list path. An
  // ambiguous legacy UUID (even in a list the caller cannot read) grants nothing.
  const ambiguous = new Set((yield* lookup(CAKE_CHAT_TODO_SCOPE, ids)).map((todo) => todo.id));
  for (const project of projects)
    for (const todo of yield* lookup(project.path, ids)) {
      if (matches.has(todo.id)) ambiguous.add(todo.id);
      matches.set(todo.id, { scope: project.path, todo });
    }
  const allowed = new Map<string, boolean>();
  for (const [id, match] of matches) {
    if (!allowed.has(match.scope))
      allowed.set(match.scope, yield* allowedTodoProject(caller, match.scope));
    if (
      ambiguous.has(id) ||
      (requested !== undefined && requested !== match.scope) ||
      !allowed.get(match.scope)
    )
      matches.delete(id);
  }
  return matches;
});

export const findSharedTodo = Effect.fn("SharedTodo.find")(function* (
  caller: string,
  id: string,
  scope?: string,
) {
  return (yield* findSharedTodos(caller, [id], scope)).get(id);
});

const wrapSourceError = (cause: { message: string }) =>
  new ProjectError({ operation: "sharedTodoConversation", message: cause.message });

const linkedOriginals = (links: readonly ProjectTodoAssociation[]) =>
  links.flatMap((link) => {
    if (link.kind !== "source") return [];
    const target = parseSessionLink(link.ref);
    return target?.messageId && !target.attachmentId
      ? [{ ref: link.ref, sessionId: target.sessionId, entryId: target.messageId }]
      : [];
  });

/** Preserve existing exact Project Session links as source cards, not ranges. The
 * project-topic authority already excludes Side Chats, private workers and other projects. */
const focusLinkedSources = Effect.fn("SharedTodo.linkedSources")(function* (
  scope: string,
  todo: ProjectTodo,
) {
  const links = linkedOriginals(todo.associations).filter(
    (link) =>
      link.sessionId !== CAKE_CHAT_SESSION_ID && link.sessionId !== projectChatSessionId(scope),
  );
  if (!links.length) return [];
  const accessible = new Set(
    yield* accessibleTopicSessions(scope, [...new Set(links.map((link) => link.sessionId))]).pipe(
      Effect.mapError(wrapSourceError),
    ),
  );
  return links.filter((link) => accessible.has(link.sessionId)).map((link) => link.ref);
});

/** Messages in one page of a to-do's conversation. */
const pageSize = 40;

/** Whether the caller can read this topic of the project's own chat. */
const readsTopic = Effect.fn("SharedTodo.readsTopic")(function* (
  memory: ChatMemoryStorage["Service"],
  caller: string,
  scope: string,
  id: string,
) {
  if (!(yield* allowedTodoProject(caller, scope))) return false;
  const [topic] = yield* memory.subjects([id]).pipe(Effect.mapError(wrapSourceError));
  return topic?.chatId === projectChatSessionId(scope);
});

/** What was said about a project's to-do or topic in all chats and sessions, by time. */
export const focus = Effect.fn("SharedTodo.focus")(function* (
  caller: string,
  scope: string,
  id: string,
  before?: string,
) {
  const isTopic = isChatTopicId(id);
  const match = isTopic ? undefined : yield* findSharedTodo(caller, id, scope);
  if (isTopic ? !(yield* allowedTodoProject(caller, scope)) : !match) return yield* denied();
  yield* chatStorage(projectChatSessionId(scope)).pipe(Effect.mapError(wrapSourceError));
  const storage = yield* chatStorage(CAKE_CHAT_SESSION_ID).pipe(Effect.mapError(wrapSourceError));
  const memory = Context.get(storage, ChatMemoryStorage);
  if (isTopic) {
    const movedTo = yield* memory
      .convertedTopic(projectChatSessionId(scope), id)
      .pipe(Effect.mapError(wrapSourceError));
    if (movedTo)
      return { ranges: [], before: null, linkedRefs: [], movedTo: ChatSubjectId.make(movedTo) };
    if (!(yield* readsTopic(memory, caller, scope, id))) return yield* denied();
  }
  const page = yield* memory
    .subjectMessages({
      subjectId: id,
      limit: pageSize,
      ...(before === undefined ? null : { before }),
    })
    .pipe(Effect.mapError(wrapSourceError));
  const linkedRefs = match ? yield* focusLinkedSources(scope, match.todo) : [];
  // Reading takes time, in which access can end.
  if (
    !(isTopic
      ? yield* readsTopic(memory, caller, scope, id)
      : yield* findSharedTodo(caller, id, scope))
  )
    return yield* denied();
  const ranges: { id: string; sessionId: string; sourceTitle?: string; parts: UiPart[] }[] = [];
  for (const message of page.messages) {
    const last = ranges.at(-1);
    if (last?.sessionId === message.chatId) last.parts.push(savedRow(message));
    else
      ranges.push({
        id: message.key,
        sessionId: message.chatId,
        ...(message.sourceTitle ? { sourceTitle: message.sourceTitle } : null),
        parts: [savedRow(message)],
      });
  }
  return { ranges, before: page.before ?? null, linkedRefs };
});

/** For which to-dos `focus` has messages, as one value for all links that a window draws. */
export const observeDiscussed = Effect.fn("SharedTodo.observeDiscussed")(function* () {
  // Like `focus`, first bring in what a chat said before Cake had chat memory.
  const storage = yield* chatStorage(CAKE_CHAT_SESSION_ID).pipe(Effect.mapError(wrapSourceError));
  for (const { path } of (yield* ApplicationState).snapshot().projects)
    yield* chatStorage(projectChatSessionId(path)).pipe(Effect.mapError(wrapSourceError));
  return Context.get(storage, ChatMemoryStorage)
    .discussedTodos()
    .pipe(
      Stream.mapAccum(
        (): ReadonlySet<string> | undefined => undefined,
        (before, ids): readonly [ReadonlySet<string>, readonly DiscussedTodosUpdate[]] => {
          if (!before) return [ids, [{ _tag: "Snapshot", ids: [...ids] }]];
          const added = [...ids].filter((id) => !before.has(id));
          const removed = [...before].filter((id) => !ids.has(id));
          return [ids, added.length || removed.length ? [{ _tag: "Changed", added, removed }] : []];
        },
      ),
      Stream.mapError(wrapSourceError),
    );
});

export const readFocusSource = Effect.fn("SharedTodo.readLinkedSource")(function* (
  caller: string,
  scope: string,
  id: string,
  ref: string,
  offset: number,
) {
  const match = yield* findSharedTodo(caller, id, scope);
  const link = match && linkedOriginals(match.todo.associations).find((link) => link.ref === ref);
  if (
    !match ||
    !link ||
    !(yield* accessibleTopicSessions(scope, [link.sessionId]).pipe(
      Effect.mapError(wrapSourceError),
    )).includes(link.sessionId)
  )
    return yield* denied();
  const page = yield* readMessage({
    ref,
    offset,
    maxChars: 20_000,
    presentation: "transcript",
  }).pipe(Effect.mapError(wrapSourceError));
  const current = yield* findSharedTodo(caller, id, scope);
  if (
    !current ||
    current.todo.revision !== match.todo.revision ||
    page.message.sessionId !== link.sessionId ||
    page.message.entryId !== link.entryId
  )
    return yield* denied();
  // Exact text is not permission to read referenced files or input attachments.
  return { ...page, message: { ...page.message, inputRefs: [], hasImages: false } };
});
