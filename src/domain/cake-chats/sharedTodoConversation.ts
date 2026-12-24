import { Effect, Option } from "effect";
import type { ChatMessagePage } from "../../contracts/cake-chats/chat-memory";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { CAKE_CHAT_TODO_SCOPE, type ProjectTodo } from "../../contracts/projects/project-todos";
import { ProjectError } from "../../contracts/projects/project-error";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { ProjectTodoAssociation } from "../../contracts/projects/project-todos";
import { accessibleTopicSessions } from "./projectTopicSources";
import { read as readMessage } from "../conversations/messageReferences";
import { compareSharedTodoPosition } from "../../contracts/projects/shared-todo-conversation";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { CakeChatDurable } from "../../services/pi-durable/CakeChatDurable";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { projectChatSessionId, projectLocation } from "./cakeChatLocations";
import { lookup } from "../projects/projectTodos";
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

/** Resolve the canonical list, never infer project ownership from a message/title/session link. */
export const findSharedTodo = Effect.fn("SharedTodo.find")(function* (
  caller: string,
  id: string,
  scope?: string,
) {
  const projects = (yield* ApplicationState).snapshot().projects;
  const requested =
    scope ??
    (caller === CAKE_CHAT_SESSION_ID
      ? undefined
      : projects.find((project) => projectChatSessionId(project.path) === caller)?.path);
  if (requested === undefined && caller !== CAKE_CHAT_SESSION_ID) return;
  if (requested !== undefined && !(yield* allowedTodoProject(caller, requested))) return;
  // Attribution receipts predate this feature and carry a UUID, not a list path. An
  // ambiguous legacy UUID (even in a list the caller cannot read) grants nothing.
  if ((yield* lookup(CAKE_CHAT_TODO_SCOPE, [id])).length) return;
  let match: { scope: string; todo: ProjectTodo } | undefined;
  for (const project of projects) {
    const [todo] = yield* lookup(project.path, [id]);
    if (!todo) continue;
    if (match) return;
    match = { scope: project.path, todo };
  }
  if (
    match &&
    (requested === undefined || requested === match.scope) &&
    (yield* allowedTodoProject(caller, match.scope))
  )
    return match;
});

export const lookupChatTodo = Effect.fn("SharedTodo.lookupForChat")(function* (
  caller: string,
  id: string,
) {
  if (caller === CAKE_CHAT_SESSION_ID) {
    const [local] = yield* lookup(CAKE_CHAT_TODO_SCOPE, [id]);
    if (local) return local;
  }
  return (yield* findSharedTodo(caller, id))?.todo;
});

const sources = (scope: string, configuration: CakeChatConfiguration["Service"]) => [
  { sessionId: CAKE_CHAT_SESSION_ID, directory: configuration.location.sessionDirectory },
  {
    sessionId: projectChatSessionId(scope),
    directory: projectLocation(configuration.location, scope).sessionDirectory,
  },
];

const wrapSourceError = (cause: { message: string }) =>
  new ProjectError({ operation: "sharedTodoConversation", message: cause.message });

const revalidate = Effect.fn("SharedTodo.revalidate")(function* (
  caller: string,
  match: { scope: string; todo: ProjectTodo },
  reads: readonly { sessionId: string; directory: string; correctionRevision: number }[],
) {
  const current = yield* findSharedTodo(caller, match.todo.id, match.scope);
  if (!current || current.todo.revision !== match.todo.revision) return false;
  const durable = yield* CakeChatDurable;
  // Check every scanned root after all reads finish. A correction in the fast
  // source can revoke its membership while the other source is still scanning.
  const unchanged = yield* Effect.forEach(
    reads,
    ({ sessionId, directory, correctionRevision }) =>
      durable
        .todoCorrectionRevision(directory, sessionId)
        .pipe(Effect.map((revision) => revision === correctionRevision)),
    { concurrency: 2 },
  ).pipe(Effect.mapError(wrapSourceError));
  return unchanged.every(Boolean) && (yield* allowedTodoProject(caller, match.scope));
});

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

/** What was said about a project to-do in its Project Chat and in Cake Chat, by time. */
export const focus = Effect.fn("SharedTodo.focus")(function* (
  caller: string,
  scope: string,
  id: string,
  before?: string,
) {
  const match = yield* findSharedTodo(caller, id, scope);
  if (!match) return yield* denied();
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  const page: ChatMessagePage = Option.isSome(memory)
    ? yield* memory.value
        .subjectMessages({
          subjectId: id,
          limit: pageSize,
          ...(before === undefined ? null : { before }),
        })
        .pipe(Effect.mapError(wrapSourceError))
    : { messages: [] };
  const linkedRefs = yield* focusLinkedSources(scope, match.todo);
  // Reading the links takes time, in which access can end.
  if (!(yield* findSharedTodo(caller, id, scope))) return yield* denied();
  const ranges: { id: string; sessionId: string; parts: UiPart[] }[] = [];
  for (const message of page.messages) {
    const last = ranges.at(-1);
    if (last?.sessionId === message.chatId) last.parts.push(savedRow(message));
    else ranges.push({ id: message.key, sessionId: message.chatId, parts: [savedRow(message)] });
  }
  return { ranges, before: page.before ?? null, linkedRefs };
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

const terms = (text: string) =>
  [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((term) => term.length > 2);
const stopwords = new Set(
  "the and are was were with for from what when where which who how that this previous about you can did does have had been would should could our what remind please tell".split(
    " ",
  ),
);

export const evidence = Effect.fn("SharedTodo.evidence")(function* (
  caller: string,
  id: string,
  query: string,
  recentCounterpartOnly: boolean,
) {
  const match = yield* findSharedTodo(caller, id);
  if (!match) return;
  const configuration = yield* CakeChatConfiguration;
  const durable = yield* CakeChatDurable;
  const reads = yield* Effect.forEach(
    sources(match.scope, configuration).filter(
      ({ sessionId }) => !recentCounterpartOnly || caller !== sessionId,
    ),
    (source) =>
      durable
        .todoEvidence(source.directory, source.sessionId, match.todo)
        .pipe(Effect.map((read) => ({ ...source, ...read }))),
    { concurrency: 2 },
  ).pipe(Effect.mapError(wrapSourceError));
  const words = terms(query)
    .filter((term) => !stopwords.has(term))
    .slice(0, 24);
  const items = reads
    .flatMap(({ items }) => items)
    .flatMap((item) => {
      const body = item.text.toLowerCase();
      const offsets = words.map((word) => body.indexOf(word)).filter((offset) => offset >= 0);
      if (words.length && !offsets.length && !recentCounterpartOnly) return [];
      const start = offsets.length ? Math.max(0, Math.min(...offsets) - 180) : 0;
      return [{ item, score: offsets.length, start }];
    })
    .sort(
      (a, b) => b.score - a.score || compareSharedTodoPosition(b.item.position, a.item.position),
    )
    .slice(0, 5);
  if (!(yield* revalidate(caller, match, reads))) return;
  return {
    todoId: id,
    title: match.todo.title.slice(0, 300),
    evidence: items.map(({ item, start }) => ({
      ref: item.ref,
      source: item.position.sessionId === CAKE_CHAT_SESSION_ID ? "Cake Chat" : "Project Chat",
      role: item.role,
      timestamp: item.position.timestamp,
      excerpt: item.text.slice(start, start + 900),
    })),
  };
});
