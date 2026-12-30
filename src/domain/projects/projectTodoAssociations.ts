import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { SubagentHandleId } from "../../contracts/subagents/subagent-data";
import { parseSubagentLink, subagentLink } from "../../contracts/subagents/subagent-reference";
import { Effect, Schema } from "effect";
import { parseSessionLink, sessionLink } from "../../contracts/conversations/message-reference";
import {
  CAKE_CHAT_TODO_SCOPE,
  projectTodoProjectReference,
  ProjectTodoCreate,
  ProjectTodoUpdate,
  ProjectTodoListInput,
  ProjectTodoUpdates,
  projectTodoCategory,
  isCakeChatTodoScope,
  type ProjectTodoAssociation,
  type ProjectTodoReadOutcome,
} from "../../contracts/projects/project-todos";
import { ProjectError } from "../../contracts/projects/project-error";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import {
  isCakeChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import * as discussionSessionReferences from "../discussion-sessions/discussionSessionReferences";
import { findLocation, lookup } from "../project-sessions/projectSessionMetadata";
import { ApplicationState } from "../../services/storage/ApplicationState";
import * as agentIds from "../project-sessions/agentIds";
import * as sessionReferences from "../project-sessions/sessionReferences";
import * as messageReferences from "../conversations/messageReferences";
import * as todos from "./projectTodos";
import { completeLinked, isStale, join, joinLists } from "./projectTodoResolution";

const asError = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
  operation.pipe(
    Effect.mapError(
      (cause) =>
        new ProjectError({
          operation: "projectTodoAssociations",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    ),
  );

/** Canonicalize the same roster references accepted by session controls before storage.
 * A Project list accepts only its own Project's work; global Cake Chat's list accepts work in
 * any registered Project and messages in any permanent chat. */
const validate = Effect.fn("ProjectTodos.validateAssociations")(function* (
  scope: string,
  links: readonly ProjectTodoAssociation[],
) {
  const global = isCakeChatTodoScope(scope);
  const result: ProjectTodoAssociation[] = [];
  for (const requested of links) {
    const link =
      requested.kind === "source"
        ? { ...requested, ref: yield* agentIds.fullLink(requested.ref).pipe(asError) }
        : requested;
    const worker =
      link.kind === "subagent"
        ? link
        : link.kind === "source"
          ? parseSubagentLink(link.ref)
          : undefined;
    if (worker) {
      const parentSessionId = yield* sessionReferences
        .resolve(worker.parentSessionId)
        .pipe(asError);
      const storage = yield* SubagentStorage;
      const handleId = SubagentHandleId.make(worker.handleId);
      const record =
        (yield* storage.get(handleId).pipe(asError)) ??
        (yield* storage.history.get(handleId).pipe(asError));
      if (
        !record ||
        record.parentSessionId !== parentSessionId ||
        (!global && (record.projectPath ?? record.parentWorkingDirectory) !== scope)
      )
        return yield* new ProjectError({
          operation: "projectTodoAssociations",
          message:
            "Unknown subagent handle, wrong parent, or subagent outside this Project Chat’s project",
        });
      if (link.kind === "subagent") result.push({ ...link, parentSessionId });
      else if (link.kind === "source")
        result.push({ ...link, ref: subagentLink(parentSessionId, worker.handleId) });
      continue;
    }
    const target = link.kind === "source" ? parseSessionLink(link.ref) : undefined;
    const reference = link.kind === "session" ? link.sessionId : target?.sessionId;
    if (!reference) {
      result.push(link);
      continue;
    }
    const sessionId = yield* sessionReferences.resolve(reference).pipe(asError);
    const ownChat = global
      ? isCakeChatSessionId(sessionId)
      : sessionId === projectChatSessionId(scope);
    if (!ownChat) {
      const session = isCakeChatSideChatId(sessionId)
        ? (yield* discussionSessionReferences.lookup(sessionId).pipe(asError)).reference
        : yield* lookup({ sessionId }).pipe(asError);
      if (!global && session.projectPath !== scope)
        return yield* new ProjectError({
          operation: "projectTodoAssociations",
          message: "Associated work must belong to this Project Chat's project",
        });
    }
    if (link.kind === "session") result.push({ ...link, sessionId });
    else if (link.kind === "source") {
      const ref = sessionLink(sessionId, target?.messageId, target?.attachmentId);
      // Exact report/message references must point to accessible original content.
      if (target?.messageId)
        yield* Effect.scoped(messageReferences.read({ ref, maxChars: 1 })).pipe(asError);
      result.push({ ...link, ref });
    }
  }
  return result;
});

/** Resolve each distinct destination from global to-dos without loading sessions.
 * Archived sessions use their retained route. A worker can belong to a different
 * project than its parent, so use the public handle record, not parent ownership.
 */
export const globalProjectPaths = Effect.fn("ProjectTodos.globalProjectPaths")(function* (
  ids: readonly string[],
) {
  const state = (yield* ApplicationState).snapshot();
  const projects = new Set(state.projects.map((project) => project.path));
  const chats = new Map(state.projects.map(({ path }) => [projectChatSessionId(path), path]));
  const archived = ids.length ? yield* todos.lookup(CAKE_CHAT_TODO_SCOPE, ids) : [];
  const references = new Map(
    [...(state.cakeChatTodos?.items ?? []), ...archived].flatMap((item) =>
      item.associations.flatMap((link) => {
        const reference = projectTodoProjectReference(link);
        return reference ? [[reference.key, reference] as const] : [];
      }),
    ),
  );
  const paths = yield* Effect.forEach(
    references.values(),
    ({ key, sessionId, handleId }) =>
      Effect.gen(function* () {
        let path: string | undefined;
        if (handleId !== undefined) {
          const storage = yield* SubagentStorage;
          const handle = SubagentHandleId.make(handleId);
          const worker = (yield* storage.get(handle)) ?? (yield* storage.history.get(handle));
          if (worker?.parentSessionId === sessionId) {
            path = worker.projectPath ?? worker.parentWorkingDirectory;
          }
        } else if (isCakeChatSessionId(sessionId)) {
          path = chats.get(sessionId);
        } else if (isCakeChatSideChatId(sessionId)) {
          path = yield* discussionSessionReferences.lookup(sessionId).pipe(
            Effect.map(({ reference }) => reference.projectPath),
            Effect.catchTag("DiscussionSessionError", () => Effect.succeed(undefined)),
          );
        } else {
          path = yield* findLocation({ sessionId }).pipe(
            Effect.map((location) => location.projectPath),
            Effect.catchTag("ProjectSessionError", () => Effect.succeed(undefined)),
          );
        }
        return path && projects.has(path) ? [[key, path] as const] : [];
      }),
    { concurrency: 4 },
  );
  return Object.fromEntries(paths.flat());
}, asError);

export const list = Effect.fn("ProjectTodos.listForAgent")(function* (
  scope: string,
  request: ProjectTodoListInput,
) {
  const input = yield* Schema.decodeUnknownEffect(ProjectTodoListInput)(request).pipe(asError);
  const query = input.query?.toLowerCase();
  // Repair only the requested list, before filtering/paging so newly completed items
  // appear in Done rather than leaking stale Open rows after an interrupted commit.
  yield* completeLinked(scope);
  const value = yield* todos.list(scope);
  const state = input.state ?? (input.category === "done" ? "done" : "open");
  const open =
    state === "done"
      ? []
      : value.items.filter(
          (item) =>
            item.state === "open" &&
            (!input.category || projectTodoCategory(item) === input.category) &&
            (!query || item.title.toLowerCase().includes(query)),
        );
  const offset = input.offset ?? 0;
  // Preserve the previous maximum response size even for an unbounded archive.
  const limit = Math.min(input.limit ?? 20, 1000);
  const activePage = open.slice(offset, offset + limit);
  const history =
    state !== "open" && (!input.category || input.category === "done")
      ? yield* todos.archivePage(
          scope,
          query,
          Math.max(0, offset - open.length),
          limit - activePage.length,
        )
      : { items: [], total: 0 };
  const items = [...activePage, ...history.items];
  const total = open.length + history.total;
  const next = offset + items.length;
  const page = { items, total, offset, nextOffset: next < total ? next : null };
  const summary = (item: (typeof value.items)[number]) => ({
    id: item.id,
    title: item.title,
    state: item.state,
    needsAttention: Boolean(item.needsAttention),
    ...(item.attentionReason ? { attentionReason: item.attentionReason } : null),
    ...(item.attentionRequestId ? { attentionRequestId: item.attentionRequestId } : null),
    ...(item.snoozedUntil ? { snoozedUntil: item.snoozedUntil } : null),
    ...(item.remainingWork ? { remainingWork: item.remainingWork } : null),
    ...(item.heldOpen ? { heldOpen: true } : null),
    revision: item.revision,
  });
  if (input.view !== "reconciliation") return { ...page, items: page.items.map(summary) };
  const joined = yield* join(scope, page.items);
  return {
    ...page,
    items: joined.map(({ item, sessions }) => ({
      ...summary(item),
      sessions,
    })),
  };
});

/** Each to-do that an agent asked for, in that order, or why it cannot have it. `listsOf` gives
 * the list to look in for each ID, which is where the caller's access is decided. One session
 * snapshot serves all of them, unless an item needs repair first. */
export const read = Effect.fn("ProjectTodos.readForAgent")(function* <E, R>(
  references: readonly string[],
  listsOf: (ids: readonly string[]) => Effect.Effect<ReadonlyMap<string, string>, E, R>,
) {
  const found = yield* agentIds.findTodos(references).pipe(asError);
  const lists = new Map<string, string[]>();
  for (const [id, scope] of yield* listsOf(found.flatMap((item) => (item.ok ? [item.id] : []))))
    lists.set(scope, [...(lists.get(scope) ?? []), id]);
  const load = Effect.gen(function* () {
    const items = yield* Effect.forEach(lists, ([scope, ids]) =>
      Effect.map(todos.lookup(scope, ids), (list) => list.map((item) => ({ scope, item }))),
    );
    return (yield* joinLists(items.flat())).map(({ item, sessions }) => ({ ...item, sessions }));
  });
  let joined = yield* load;
  const stale = new Map<string, Set<string>>();
  for (const { scope, item, sessions } of joined) {
    const waits = (yield* todos.list(scope)).pendingReopens?.includes(item.id);
    if (waits || isStale({ item, sessions }))
      stale.set(scope, (stale.get(scope) ?? new Set()).add(item.id));
  }
  if (stale.size) {
    for (const [scope, ids] of stale) yield* completeLinked(scope, ids);
    joined = yield* load;
  }
  const byId = new Map(joined.map(({ item, sessions }) => [item.id, { ...item, sessions }]));
  return references.map((id, index): ProjectTodoReadOutcome => {
    const match = found[index];
    if (match && !match.ok) return { id, error: match.error };
    const todo = match && byId.get(match.id);
    return todo ? { id, todo } : { id, error: todos.UNKNOWN_TODO };
  });
});

export const updateMany = Effect.fn("ProjectTodos.updateManyWithAssociations")(function* (
  scope: string,
  request: readonly ProjectTodoUpdate[],
) {
  const inputs = yield* Schema.decodeUnknownEffect(ProjectTodoUpdates)(request).pipe(asError);
  const canonical = yield* Effect.forEach(inputs, (input) =>
    Effect.gen(function* () {
      return input.associations
        ? { ...input, associations: yield* validate(scope, input.associations) }
        : input;
    }),
  );
  const changesWork = canonical.filter((input) => input.state !== "open");
  const current = changesWork.length ? (yield* todos.list(scope)).items : [];
  const candidates = changesWork.flatMap((input) => {
    const item = current.find((item) => item.id === input.id);
    return item?.state === "open"
      ? [
          {
            ...item,
            associations:
              input.state === "done" && input.associations
                ? [...item.associations, ...input.associations]
                : (input.associations ?? item.associations),
          },
        ]
      : [];
  });
  const { todoLifecycle } = yield* ApplicationState;
  yield* todoLifecycle.reconcile(join(scope, candidates), (joined) =>
    Effect.gen(function* () {
      const resolved = new Set(
        joined
          .filter(
            ({ sessions }) =>
              sessions.length && sessions.every((session) => session.resolved === true),
          )
          .map(({ item }) => item.id),
      );
      for (const input of canonical) {
        if (input.state !== "done") continue;
        const candidate = joined.find(({ item }) => item.id === input.id);
        // Agent completion clears remainingWork explicitly, with or without linked sessions.
        if (
          candidate &&
          ((candidate.sessions.length > 0 && !resolved.has(input.id)) ||
            (input.remainingWork === undefined
              ? candidate.item.remainingWork
              : input.remainingWork))
        )
          return yield* new ProjectError({
            operation: "projectTodoAssociations",
            message: "Cannot complete to-do: remaining work or unresolved required sessions",
          });
      }
      yield* todos.updateMany(scope, canonical, false, resolved);
    }),
  );
  // Recheck only these items in case resolution raced their commit. Lifecycle/list-access
  // reconciliation owns other items; cheap edits must not wait on unrelated discovery.
  yield* completeLinked(scope, new Set(canonical.map((input) => input.id)));
  return yield* Effect.forEach(canonical, (input) => todos.read(scope, input.id));
});

export const create = Effect.fn("ProjectTodos.createWithAssociations")(function* (
  scope: string,
  request: ProjectTodoCreate,
  onCreating?: (id: string) => void,
) {
  const input = yield* Schema.decodeUnknownEffect(ProjectTodoCreate)(request).pipe(asError);
  const associations = yield* validate(scope, input.associations ?? []);
  const { todoLifecycle } = yield* ApplicationState;
  const item = yield* todoLifecycle.reconcile(
    join(scope, [
      {
        ...input,
        associations,
        id: "00000000-0000-4000-8000-000000000000",
        state: "open",
        revision: 0,
        status: input.status ?? "",
      },
    ]),
    ([joined]) =>
      todos.create(
        scope,
        { ...input, associations },
        {
          resolved: Boolean(
            joined?.sessions.length &&
            joined.sessions.every((session) => session.resolved === true),
          ),
          onCreating,
        },
      ),
  );
  yield* completeLinked(scope, new Set([item.id]));
  return yield* todos.read(scope, item.id);
});
export const update = Effect.fn("ProjectTodos.updateWithAssociations")(function* (
  scope: string,
  request: ProjectTodoUpdate,
) {
  const input = yield* Schema.decodeUnknownEffect(ProjectTodoUpdate)(request).pipe(asError);
  const [item] = yield* updateMany(scope, [input]);
  if (!item)
    return yield* new ProjectError({
      operation: "projectTodoAssociations",
      message: "Unknown to-do",
    });
  return item;
});
