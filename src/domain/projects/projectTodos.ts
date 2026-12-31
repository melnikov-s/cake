import { createHash, randomUUID } from "node:crypto";
import { clearCompletedProjectTodoSelection } from "../../utils/project-todo-selection";
import { isRoutineMergeReview } from "../../contracts/worktrees/completion-review";
import type { ProjectTodoContextReceipt } from "../../contracts/projects/project-todo-context";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { ProjectTodoReports } from "../../services/projects/ProjectTodoReports";
import { normalizeSessionTitle } from "../utility-work/utilityWork";
import {
  addSessionDigestReminder,
  splitSessionDigestReminder,
} from "../../contracts/cake-chats/session-digest-reminder";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import type { TodoArchive } from "../../services/storage/TodoArchive";
import { ApplicationState } from "../../services/storage/ApplicationState";
import type { ApplicationState as ApplicationStateValue } from "../../contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID,
  isProjectChatSessionId,
  isCakeChatSessionId,
  cakeChatSideChatParentId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  resolveSessionReference,
  shortId,
} from "../../contracts/project-sessions/session-reference";
import { ProjectError } from "../../contracts/projects/project-error";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  isCakeChatTodoScope,
  todoChatForScope,
  ProjectTodoUpdates,
  ProjectTodo,
  projectTodoReminder,
  projectTodoCategory,
  projectTodoSessionIds,
  projectTodoCompletionHeld,
  projectTodoResultKeys,
  projectTodoAssociationKey,
  ProjectTodoCreate,
  PROJECT_TODO_LINK_LIMIT,
  PROJECT_TODO_OPEN_LIMIT,
  openProjectTodoCount,
  PROJECT_TODO_TITLE_LIMIT,
  projectTodoCompletionSummary,
  type ProjectTodoCompletion,
  type ProjectTodoUpdate,
  ProjectTodoUserMutation,
  type ProjectTodos,
  type ProjectTodoUserChange,
} from "../../contracts/projects/project-todos";
import { forgetClosed } from "../../contracts/projects/todo-recommendations";

const error = (message: string) => new ProjectError({ operation: "projectTodos", message });
const mapError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((cause) => error(cause instanceof Error ? cause.message : String(cause))),
  );

/** Commit one revision. Entering done records who completed it at this revision; staying done
 * keeps the original record, so any later content edit makes the completion no longer latest. */
function commit(
  item: ProjectTodo,
  changes: Partial<
    Pick<
      ProjectTodo,
      | "title"
      | "description"
      | "describedAt"
      | "status"
      | "remainingWork"
      | "state"
      | "associations"
      | "needsAttention"
      | "attentionReason"
      | "attentionRequestId"
      | "completionReviews"
      | "heldOpen"
    >
  >,
  by: ProjectTodoCompletion["by"],
  deadline: string | null | undefined = undefined,
): ProjectTodo {
  const { completion, snoozedUntil, ...rest } = item;
  const next = { ...rest, ...changes, revision: item.revision + 1 };
  if (next.remainingWork === undefined || next.state === "done") delete next.remainingWork;
  // Completion clears the request, so reopening has none unless this same commit makes one.
  if (next.state === "done") next.needsAttention = false;
  // New required work or completion ends an explicit reopen hold.
  const linked = new Set(projectTodoSessionIds(item));
  if (
    !next.heldOpen ||
    next.state === "done" ||
    projectTodoSessionIds(next).some((id) => !linked.has(id))
  )
    delete next.heldOpen;
  const until = deadline === undefined ? snoozedUntil : deadline;
  if (next.state !== "done") return until ? { ...next, snoozedUntil: until } : next;
  if (item.state === "done") return completion ? { ...next, completion } : next;
  return { ...next, completion: { revision: next.revision, by } };
}

/** The only change since the caller's read was the completion it is also asking for. */
const onlyCompletedSince = (item: ProjectTodo, expectedRevision: number) =>
  item.state === "done" &&
  item.completion?.revision === item.revision &&
  expectedRevision === item.revision - 1;

function conflict(item: ProjectTodo, input: ProjectTodoUpdate) {
  const current = `current revision ${item.revision}`;
  if (input.state === "done" && item.state === "done")
    return error(
      `Atomic update rejected: to-do ${item.id} is already done (${projectTodoCompletionSummary(item)}) and was also edited after your revision ${input.expectedRevision} (${current}); no state change is needed. Reread it before re-applying title/description/status/association edits; no items committed`,
    );
  const completed =
    item.state === "done" && item.completion && input.expectedRevision < item.completion.revision
      ? `; ${projectTodoCompletionSummary(item)} at revision ${item.completion.revision}`
      : "";
  return error(
    `Atomic update rejected: to-do ${item.id} changed (${current}${completed}); no items committed`,
  );
}

/** The stored list for a scope: a registered Project's list or global Cake Chat's own list. */
function stored(state: ApplicationStateValue, scope: string) {
  if (isCakeChatTodoScope(scope)) return state.cakeChatTodos ?? emptyProjectTodos();
  return state.projects.find((item) => item.path === scope)?.todos;
}

/** Source/report links are citations, not ownership. Permanent/side chats and subagents
 * retain their existing many-to-many representation. Old suffixes conservatively reserve
 * matching canonical identities too; never guess which historical task should lose a link. */
const ownedSessions = (item: ProjectTodo) =>
  projectTodoSessionIds(item).filter(
    (id) => !isCakeChatSessionId(id) && !cakeChatSideChatParentId(id),
  );
const sameSession = (a: string, b: string) => {
  const match = resolveSessionReference(a, [b]);
  const reverse = resolveSessionReference(b, [a]);
  return (match.ok && match.sessionId === b) || (reverse.ok && reverse.sessionId === a);
};
const todoLists = (state: ApplicationStateValue) => [
  { scope: CAKE_CHAT_TODO_SCOPE, todos: state.cakeChatTodos },
  ...state.projects.map((project) => ({ scope: project.path, todos: project.todos })),
];
interface Owner {
  readonly scope: string;
  readonly item: ProjectTodo;
}

const owners = Effect.fn("ProjectTodos.owners")(function* (
  state: ApplicationStateValue,
  sessionId: string,
  archive?: TodoArchive,
) {
  const result: Owner[] = [];
  for (const { scope, todos } of todoLists(state)) {
    if (!todos) continue;
    const matches = (item: ProjectTodo) =>
      ownedSessions(item).some((id) => sameSession(id, sessionId));
    for (const item of todos.items) if (matches(item)) result.push({ scope, item });
    if (!archive || !todos.archiveRevision) continue;
    // A batch can transfer ownership from an archived item. Its edited version
    // in the transaction takes precedence over its still-committed index entry.
    for (const item of yield* archive
      .bySession({ scope, revision: todos.archiveRevision }, sessionId)
      .pipe(mapError))
      if (matches(item) && !todos.items.some((current) => current.id === item.id))
        result.push({ scope, item });
  }
  return result;
});

/** The to-do a session works for, open or done, in whichever list owns it. */
export const ofSession = Effect.fn("ProjectTodos.ofSession")(function* (sessionId: string) {
  const { snapshot, todoArchive } = yield* ApplicationState;
  return (yield* owners(snapshot(), sessionId, todoArchive))[0]?.item;
});

/** A legacy short reference can reserve several IDs, but can't authorize moving any of them. */
export const handoffOwner = Effect.fn("ProjectTodos.handoffOwner")(function* (sourceId: string) {
  const { snapshot, todoArchive } = yield* ApplicationState;
  const matches = yield* owners(snapshot(), sourceId, todoArchive);
  const owner = matches[0];
  if (!owner) return;
  if (matches.length !== 1 || !projectTodoSessionIds(owner.item).includes(sourceId))
    return yield* error("Resolve ambiguous or abbreviated to-do associations before handing off.");
  return owner;
});

/** Replace in place even at the link limit. This continues existing work; it isn't a new
 * assignment. Keep reopen holds, completion state, report citations and all peer links. */
export const handoffSession = Effect.fn("ProjectTodos.handoffSession")(function* (
  sourceId: string,
  successorId: string,
) {
  const owner = yield* handoffOwner(sourceId);
  if (!owner) return;
  yield* change(owner.scope, [owner.item.id], (value) =>
    Effect.succeed({
      ...value,
      items: value.items.map((item) =>
        item.id !== owner.item.id || !projectTodoSessionIds(item).includes(sourceId)
          ? item
          : {
              ...item,
              revision: item.revision + 1,
              associations: item.associations.map((link) =>
                link.kind === "session" && link.sessionId === sourceId
                  ? { ...link, sessionId: successorId }
                  : link,
              ),
            },
      ),
    }),
  );
});

/** The to-do a subagent works for, open or done. */
export const ofSubagent = Effect.fn("ProjectTodos.ofSubagent")(function* (
  parentSessionId: string,
  handleId: string,
) {
  const { snapshot, todoArchive } = yield* ApplicationState;
  const key = JSON.stringify(["worker", parentSessionId, handleId]);
  for (const { scope, todos } of todoLists(snapshot())) {
    if (!todos) continue;
    const open = todos.items.find((item) => projectTodoResultKeys(item).includes(key));
    if (open) return open;
    if (!todoArchive || !todos.archiveRevision) continue;
    const [done] = yield* todoArchive
      .byTargets({ scope, revision: todos.archiveRevision }, [key], 1)
      .pipe(mapError);
    if (done) return done;
  }
  return undefined;
});

const ownershipError = (sessionId: string, existing: readonly Owner[]) =>
  error(
    `Project Session ${sessionId} already belongs to ${existing
      .map(({ scope, item }) => `to-do ${item.id} (${JSON.stringify(item.title)}, scope ${scope})`)
      .join(
        "; ",
      )}. Read/update the existing to-do in its scope instead; no items committed. Historical duplicates require an explicit choice of owner before linking new work.`,
  );

/** Grandfather saved duplicate links, not new ones. Validate the final batch so deliberate
 * atomic transfers are possible. Unrelated edits/completion never make legacy data unloadable. */
const validateOwnership = Effect.fn("ProjectTodos.validateOwnership")(function* (
  current: ApplicationStateValue,
  scope: string,
  priorItems: ReadonlyMap<string, ProjectTodo>,
  updated: ProjectTodos,
  archive?: TodoArchive,
) {
  const finalState = isCakeChatTodoScope(scope)
    ? { ...current, cakeChatTodos: updated }
    : {
        ...current,
        projects: current.projects.map((project) =>
          project.path === scope ? { ...project, todos: updated } : project,
        ),
      };
  for (const item of updated.items) {
    const old = priorItems.get(item.id);
    if (old?.associations === item.associations) continue;
    for (const sessionId of ownedSessions(item)) {
      if (old && ownedSessions(old).includes(sessionId)) continue;
      const existing = (yield* owners(finalState, sessionId, archive)).filter(
        (owner) => owner.scope !== scope || owner.item.id !== item.id,
      );
      if (existing.length) return yield* ownershipError(sessionId, existing);
    }
  }
});

/** Load only the named missing rows. The result is local to a single operation and
 * must never replace the open projection. */
const archivedItems = Effect.fn("ProjectTodos.archivedItems")(function* (
  scope: string,
  value: ProjectTodos,
  ids: readonly string[],
  archive?: TodoArchive,
) {
  const present = new Set(value.items.map((item) => item.id));
  const missing = [...new Set(ids)].filter((id) => !present.has(id));
  if (!archive || !value.archiveRevision || !missing.length) return [];
  return yield* archive.get({ scope, revision: value.archiveRevision }, missing).pipe(mapError);
});

/** All edits serialize against the existing ApplicationStorage authority; no parallel queue/file.
 * `scope` is a registered Project path or CAKE_CHAT_TODO_SCOPE for global Cake Chat. */
const change = Effect.fn("ProjectTodos.change")(function* (
  scope: string,
  ids: readonly string[],
  transition: (
    todos: ProjectTodos,
    current: ApplicationStateValue,
    archive: TodoArchive | undefined,
    stageDeletion: (intent: PendingTodoDeletion) => void,
  ) => Effect.Effect<ProjectTodos, ProjectError>,
) {
  const application = yield* ApplicationState;
  let committed: ProjectTodos | undefined;
  const next = yield* application
    .transact((current, stageArchive) =>
      Effect.gen(function* () {
        const global = isCakeChatTodoScope(scope);
        if (!global && !current.projects.some((item) => item.path === scope))
          return yield* error("Unknown registered project");
        const active = stored(current, scope) ?? emptyProjectTodos();
        const archived = yield* archivedItems(scope, active, ids, application.todoArchive);
        const previous = archived.length
          ? { ...active, items: [...active.items, ...archived] }
          : active;
        let deletion: PendingTodoDeletion | undefined;
        const updated = yield* transition(previous, current, application.todoArchive, (intent) => {
          deletion = intent;
        });
        // Check the final batch under the storage lock. Reopening and completing can
        // exchange a slot atomically; retries that reuse an owner need no new slot.
        if (openProjectTodoCount(updated.items) > PROJECT_TODO_OPEN_LIMIT)
          return yield* error(`To-do list is full (${PROJECT_TODO_OPEN_LIMIT} open to-dos)`);
        const priorItems = new Map(previous.items.map((item) => [item.id, item]));
        yield* validateOwnership(current, scope, priorItems, updated, application.todoArchive);
        const modifiedAt = DateTime.formatIso(yield* DateTime.now);
        let attentionSequence = previous.items.reduce(
          (max, item) => Math.max(max, item.attentionSequence ?? 0),
          0,
        );
        committed = clearCompletedProjectTodoSelection({
          ...updated,
          items: updated.items.map((item) => {
            const prior = priorItems.get(item.id);
            if (prior?.revision === item.revision) return item;
            return {
              ...item,
              ...(!prior ? { createdAt: modifiedAt } : null),
              // Other changes, such as a new link, must not make older text look current.
              describedAt: item.describedAt ?? prior?.modifiedAt ?? modifiedAt,
              // Assign only when a request becomes actionable, never for content edits.
              // The serialized authority also orders arrivals sharing the same clock tick.
              ...(projectTodoCategory(item) === "attention" &&
              (!prior || projectTodoCategory(prior) !== "attention")
                ? { attentionSequence: ++attentionSequence }
                : null),
              modifiedAt,
            };
          }),
        });
        let todos = committed;
        if (stageArchive) {
          const changes = committed.items.filter((item) => {
            const prior = priorItems.get(item.id);
            return item !== prior && (item.state === "done" || prior?.state === "done");
          });
          // The archive retires a prior row without inserting a replacement for open
          // items. Deletion uses the same delta without reopening the item in the list.
          for (const item of archived)
            if (!committed.items.some(({ id }) => id === item.id))
              changes.push({ ...item, state: "open" });
          if (changes.length) stageArchive({ scope, items: changes });
          if (changes.length || archived.length)
            todos = {
              ...committed,
              ...(changes.length ? { archiveRevision: randomUUID() } : null),
              items: committed.items.filter((item) => item.state === "open"),
            };
        }
        const state = deletion
          ? {
              ...current,
              pendingTodoDeletions: [...(current.pendingTodoDeletions ?? []), deletion],
            }
          : current;
        return global
          ? { ...state, cakeChatTodos: todos }
          : {
              ...state,
              projects: current.projects.map((item) => {
                if (item.path !== scope) return item;
                const { todoRecommendations: saved } = item;
                return {
                  ...item,
                  todos,
                  ...(saved ? { todoRecommendations: forgetClosed(saved, todos) } : null),
                };
              }),
            };
      }),
    )
    .pipe(mapError);
  // Callers constructing mutation receipts need the committed versions even
  // for items that moved out of the projection in this very transaction.
  return committed ?? stored(next, scope) ?? emptyProjectTodos();
});

/** Backend-only deadline transition. Recheck inside the serialized transaction: a later
 * deadline, manual unsnooze or completion wins over an earlier expiry snapshot. No reminder
 * or input is enqueued; publication alone returns the item to Active in every window. */
export const expireOverdue = Effect.fn("ProjectTodos.expireOverdue")(function* () {
  const application = yield* ApplicationState;
  const state = application.snapshot();
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const scopes = [...state.projects.map((project) => project.path), CAKE_CHAT_TODO_SCOPE];
  const due = (item: ProjectTodo, at: number) =>
    item.state === "open" &&
    item.snoozedUntil !== undefined &&
    DateTime.toEpochMillis(DateTime.makeUnsafe(item.snoozedUntil)) <= at;
  const expiredScopes: string[] = [];
  for (const scope of scopes) {
    if (!stored(state, scope)?.items.some((item) => due(item, now))) continue;
    yield* change(scope, [], (value) =>
      Effect.gen(function* () {
        const at = DateTime.toEpochMillis(yield* DateTime.now);
        return {
          ...value,
          items: value.items.map((item) =>
            due(item, at) ? commit(item, {}, "agent", null) : item,
          ),
        };
      }),
    );
    expiredScopes.push(scope);
  }
  return expiredScopes;
});

/** Advisory background results never overwrite a newer item edit. */
export const applyReportDescription = Effect.fn("ProjectTodos.applyReportDescription")(function* (
  scope: string,
  candidate: ProjectTodo,
  description: string,
) {
  const describedAt = DateTime.formatIso(yield* DateTime.now);
  yield* change(scope, [], (value) =>
    Effect.succeed({
      ...value,
      items: value.items.map((item) =>
        item.id === candidate.id &&
        item.state === "open" &&
        item.revision === candidate.revision &&
        item.description !== description
          ? commit(item, { description, describedAt }, "agent")
          : item,
      ),
    }),
  );
});

export const list = Effect.fn("ProjectTodos.list")(function* (scope: string) {
  const application = yield* ApplicationState;
  const state = application.snapshot();
  if (!isCakeChatTodoScope(scope) && !state.projects.some((item) => item.path === scope))
    return yield* error("Unknown registered project");
  return stored(state, scope) ?? emptyProjectTodos();
});

export const lookup = Effect.fn("ProjectTodos.lookup")(function* (
  scope: string,
  ids: readonly string[],
) {
  const value = yield* list(scope);
  const archive = (yield* ApplicationState).todoArchive;
  const byId = new Map(value.items.map((item) => [item.id, item]));
  for (const item of yield* archivedItems(scope, value, ids, archive)) byId.set(item.id, item);
  return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
});

/** Open and done to-dos of every list whose ID ends with one of these, each 8 characters. */
export const todoIdsEndingWith = Effect.fn("ProjectTodos.idsEndingWith")(function* (
  suffixes: readonly string[],
) {
  const { snapshot, todoArchive } = yield* ApplicationState;
  const ids: string[] = [];
  for (const { scope, todos } of todoLists(snapshot())) {
    if (!todos) continue;
    for (const { id } of todos.items) if (suffixes.includes(id.slice(-8))) ids.push(id);
    if (todoArchive && todos.archiveRevision)
      ids.push(
        ...(yield* todoArchive
          .idsEndingWith({ scope, revision: todos.archiveRevision }, suffixes)
          .pipe(mapError)),
      );
  }
  return ids;
});

export const related = Effect.fn("ProjectTodos.related")(function* (
  scope: string,
  keys: readonly string[],
) {
  const value = yield* list(scope);
  const archive = (yield* ApplicationState).todoArchive;
  const address = value.archiveRevision ? { scope, revision: value.archiveRevision } : undefined;
  const find = Effect.fnUntraced(function* (targets: readonly string[], limit: number) {
    if (archive && address) return yield* archive.byTargets(address, targets, limit).pipe(mapError);
    const selected = new Set(targets);
    return value.items
      .filter(
        (item) =>
          item.state === "done" && projectTodoResultKeys(item).some((key) => selected.has(key)),
      )
      .slice(0, limit);
  });
  const page = yield* find(keys, 100);
  if (page.length < 100 || keys.length < 2) return page;
  // Up to 100 distinct targets per RPC. Reserve one representative for each
  // before filling the rest of the bounded response in archive order. A dense
  // result card cannot crowd out an unrelated card mounted in the same frame.
  const first = new Map<string, ProjectTodo>();
  for (const item of page)
    for (const key of projectTodoResultKeys(item)) if (!first.has(key)) first.set(key, item);
  const selected = new Map<string, ProjectTodo>();
  for (const key of new Set(keys)) {
    const item = first.get(key) ?? (yield* find([key], 1))[0];
    if (item) selected.set(item.id, item);
  }
  for (const item of page) selected.set(item.id, item);
  return [...selected.values()].slice(0, 100);
});

export const archivePage = Effect.fn("ProjectTodos.archivePage")(function* (
  scope: string,
  query?: string,
  offset = 0,
  limit = 20,
  includeDetails = false,
) {
  const value = yield* list(scope);
  const archive = (yield* ApplicationState).todoArchive;
  const search = query?.toLowerCase();
  const page =
    archive && value.archiveRevision
      ? yield* archive
          .page({ scope, revision: value.archiveRevision }, search, offset, limit, includeDetails)
          .pipe(mapError)
      : inlineArchivePage(value, search, offset, limit, includeDetails);
  const next = offset + page.items.length;
  return { ...page, offset, nextOffset: limit > 0 && next < page.total ? next : null };
});

function inlineArchivePage(
  value: ProjectTodos,
  query: string | undefined,
  offset: number,
  limit: number,
  includeDetails: boolean,
) {
  const items = value.items.filter(
    (item) =>
      item.state === "done" &&
      (!query ||
        item.title.toLowerCase().includes(query) ||
        (includeDetails &&
          (item.description.toLowerCase().includes(query) ||
            item.attentionReason?.toLowerCase().includes(query)))),
  );
  return { items: items.slice(offset, offset + limit), total: items.length };
}

export const linkedArchive = Effect.fn("ProjectTodos.linkedArchive")(function* (
  scope: string,
  sessionId: string,
) {
  const value = yield* list(scope);
  const archive = (yield* ApplicationState).todoArchive;
  if (!archive || !value.archiveRevision) return [];
  const candidates = yield* archive
    .bySession({ scope, revision: value.archiveRevision }, sessionId)
    .pipe(mapError);
  return candidates.filter((item) =>
    projectTodoSessionIds(item).some((id) => sameSession(id, sessionId)),
  );
});

/** Write ahead of the external restore, not as a consequence of its notification.
 * Only linked automatic completions need recovery. The lifecycle fence keeps a
 * concurrent join from clearing this marker while the session still looks resolved. */
export const prepareRestore = Effect.fn("ProjectTodos.prepareRestore")(function* (
  scopes: readonly string[],
  memberIds: readonly string[],
) {
  const application = yield* ApplicationState;
  let durable = false;
  for (const scope of scopes) {
    const ids = new Set<string>();
    for (const member of memberIds)
      for (const item of yield* linkedArchive(scope, member))
        if (item.completion?.by === "sessions" || item.completion?.by === "agent") ids.add(item.id);
    if (!ids.size) continue;
    durable = true;
    yield* change(scope, [], (value) =>
      Effect.succeed({
        ...value,
        pendingReopens: [...new Set([...(value.pendingReopens ?? []), ...ids])],
      }),
    );
  }
  if (durable && application.sync) yield* application.sync().pipe(mapError);
});

export const UNKNOWN_TODO = "Unknown to-do in this list";

export const read = Effect.fn("ProjectTodos.read")(function* (scope: string, id: string) {
  const [item] = yield* lookup(scope, [id]);
  if (!item) return yield* error(UNKNOWN_TODO);
  return item;
});

export const create = Effect.fn("ProjectTodos.create")(function* (
  scope: string,
  request: ProjectTodoCreate,
  {
    resolved = false,
    topicTurnId,
    onCreating,
  }: {
    readonly resolved?: boolean;
    /** Only a server-owned original human turn UUID may be reused. */
    readonly topicTurnId?: string;
    /** Let the chat claim the new ID before the list can publish it. */
    readonly onCreating?: ((id: string) => void) | undefined;
  } = {},
) {
  const input = yield* Schema.decodeUnknownEffect(ProjectTodoCreate)(request).pipe(mapError);
  const { remainingWork, ...content } = input;
  const done = resolved && !projectTodoCompletionHeld(input);
  const item = {
    ...content,
    ...(!done && remainingWork ? { remainingWork } : null),
    status: input.status ?? "",
    needsAttention: done ? false : (input.needsAttention ?? false),
    associations: input.associations ?? [],
    id: topicTurnId ?? randomUUID(),
    state: done ? ("done" as const) : ("open" as const),
    revision: 0,
    ...(done ? { completion: { revision: 0, by: "sessions" as const } } : null),
  };
  if (input.needsAttention && !input.attentionReason)
    return yield* error("Needs attention requires an attention reason");
  onCreating?.(item.id);
  const next = yield* change(scope, topicTurnId ? [topicTurnId] : [], (value) =>
    Effect.succeed(
      value.items.some((candidate) => candidate.id === item.id)
        ? value
        : { ...value, items: [...value.items, item] },
    ),
  );
  return next.items.find((candidate) => candidate.id === item.id)!;
});

export const update = Effect.fn("ProjectTodos.update")(function* (
  scope: string,
  request: ProjectTodoUpdate,
  user = false,
) {
  const [item] = yield* updateMany(scope, [request], user);
  if (!item) return yield* error(UNKNOWN_TODO);
  return item;
});

/** Validate and commit the whole bounded batch in one storage transaction, or write nothing. */
export const updateMany = Effect.fn("ProjectTodos.updateMany")(function* (
  scope: string,
  requests: readonly ProjectTodoUpdate[],
  user = false,
  resolved: ReadonlySet<string> = new Set(),
) {
  const inputs = yield* Schema.decodeUnknownEffect(ProjectTodoUpdates)(requests).pipe(mapError);
  const ids = inputs.map((input) => input.id);
  const next = yield* change(scope, ids, (value) =>
    Effect.gen(function* () {
      let result = value;
      for (const input of inputs) {
        const item = result.items.find((item) => item.id === input.id);
        if (!item) return yield* error(UNKNOWN_TODO);
        // Only a redundant done is special: a redundant open still commits a revision, so an
        // explicit "keep open" beats a racing automatic completion.
        const alreadyDone = input.state === "done" && item.state === "done";
        const edits =
          input.title !== undefined ||
          input.description !== undefined ||
          input.status !== undefined ||
          input.remainingWork !== undefined ||
          input.associations !== undefined ||
          input.needsAttention !== undefined ||
          input.attentionReason !== undefined ||
          input.attentionRequestId !== undefined ||
          input.snoozedUntil !== undefined;
        // Retrying the exact same link replacement is a no-op, including stale retries.
        const { id: _id, expectedRevision: _revision, associations, ...other } = input;
        if (
          associations !== undefined &&
          Object.keys(other).length === 0 &&
          JSON.stringify(associations) === JSON.stringify(item.associations)
        )
          continue;
        // Human Done may have just resolved the last required session. Preserve that
        // explicit decision at the same completion revision, so restore cannot undo it.
        if (alreadyDone && !edits) {
          if (
            user &&
            item.completion?.by === "sessions" &&
            onlyCompletedSince(item, input.expectedRevision)
          )
            result = {
              ...result,
              items: result.items.map((candidate) =>
                candidate.id === item.id
                  ? { ...item, completion: { revision: item.revision, by: "user" } }
                  : candidate,
              ),
            };
          continue;
        }
        // A completion changes only state. A stale "done" edit that raced exactly that completion
        // agrees with it, so its other fields overwrite nothing newer; anything else conflicts.
        if (
          item.revision !== input.expectedRevision &&
          !(alreadyDone && onlyCompletedSince(item, input.expectedRevision))
        )
          return yield* conflict(item, input);
        const deadline =
          input.snoozedUntil == null
            ? input.snoozedUntil
            : DateTime.formatIso(DateTime.makeUnsafe(input.snoozedUntil));
        if (deadline != null) {
          if (item.state === "done" || input.state === "done")
            return yield* error("Only open to-dos can be snoozed; reopen the item first");
          if (deadline <= DateTime.formatIso(yield* DateTime.now))
            return yield* error("Snooze deadline must be in the future");
        }
        // A done to-do cannot show a request. Saving its identity anyway would make the same
        // request look dismissed once the to-do is open.
        const request: Partial<ProjectTodoUpdate> =
          input.needsAttention === true && (input.state ?? item.state) === "done" ? {} : input;
        const attentionReason = request.attentionReason ?? item.attentionReason;
        const attentionRequestId = request.attentionRequestId ?? item.attentionRequestId;
        // Identity, not display copy, distinguishes explicit requests. Older requests keep
        // the reason-based guard until a caller supplies their first stable identity.
        const sameRequest = attentionRequestId
          ? attentionRequestId === item.attentionRequestId
          : attentionReason === item.attentionReason;
        const repeatedDismissal =
          !user && !item.needsAttention && Boolean(item.attentionReason) && sameRequest;
        const needsAttention =
          request.needsAttention === true && repeatedDismissal
            ? false
            : (request.needsAttention ?? item.needsAttention ?? false);
        if (needsAttention && !attentionReason)
          return yield* error("Needs attention requires an attention reason");
        const remainingWork =
          input.remainingWork === null ? undefined : (input.remainingWork ?? item.remainingWork);
        const links = input.associations ?? item.associations;
        // An explicit open of session-linked work survives already-resolved links.
        const heldOpen =
          input.state === "open" && projectTodoSessionIds({ associations: links }).length > 0
            ? true
            : item.heldOpen;
        const automatic =
          input.state === undefined &&
          resolved.has(item.id) &&
          !projectTodoCompletionHeld({ needsAttention, remainingWork, heldOpen });
        // Agent Done cannot exempt required sessions from future restore reconciliation.
        const sessionCompletion =
          automatic ||
          (input.state === "done" && projectTodoSessionIds({ associations: links }).length > 0);
        const humanTakesReview =
          user &&
          (input.needsAttention === true || input.attentionReason !== undefined) &&
          isCompletionReview(item);
        const { attentionRequestId: _requestId, ...withoutRequestId } = item;
        const updated = commit(
          humanTakesReview ? withoutRequestId : item,
          {
            title: input.title ?? item.title,
            description: input.description ?? item.description,
            ...(input.description !== undefined
              ? { describedAt: DateTime.formatIso(yield* DateTime.now) }
              : null),
            status: input.status ?? item.status,
            remainingWork,
            needsAttention,
            ...(attentionReason ? { attentionReason } : null),
            ...(!humanTakesReview && attentionRequestId ? { attentionRequestId } : null),
            state: input.state ?? (automatic && item.state === "open" ? "done" : item.state),
            associations: links,
            heldOpen,
          },
          user ? "user" : sessionCompletion ? "sessions" : "agent",
          deadline,
        );
        result = {
          ...result,
          items: result.items.map((candidate) => (candidate.id === item.id ? updated : candidate)),
        };
        if (user && (input.needsAttention !== undefined || input.attentionReason !== undefined))
          result = enqueue(result, {
            _tag: "Attention",
            sequence: result.sequence + 1,
            id: item.id,
            title: updated.title,
            needsAttention: Boolean(updated.needsAttention),
            ...(updated.attentionReason ? { attentionReason: updated.attentionReason } : null),
          });
        if (user && updated.state !== item.state)
          result = enqueue(result, {
            _tag: "ItemState",
            sequence: result.sequence + 1,
            id: item.id,
            title: updated.title,
            state: updated.state,
          });
      }
      return result;
    }),
  );
  return inputs.flatMap((input) => next.items.filter((item) => item.id === input.id));
});

export function isCompletionReview(item: ProjectTodo) {
  return Boolean(
    item.attentionRequestId &&
    Object.values(item.completionReviews ?? {}).includes(item.attentionRequestId),
  );
}

/** Only Cake's own notice that the work finished asks for the user, not an agent or a failure. */
export const isFinishNotice = (item: ProjectTodo) =>
  isCompletionReview(item) && isRoutineMergeReview(item.attentionReason ?? "");

/** The user has the result in the chat, so Cake's own notice that the work finished is settled.
 * Failures and what an agent or the user asked for stay. */
export const settleShownResult = Effect.fn("ProjectTodos.settleShownResult")(function* (
  scope: string,
  id: string,
) {
  yield* change(scope, [id], (value) =>
    Effect.succeed({
      ...value,
      items: value.items.map((item) =>
        item.id === id && item.needsAttention && isFinishNotice(item)
          ? commit(item, { needsAttention: false }, "agent")
          : item,
      ),
    }),
  );
});

/** Project Chat holds the finished work, so Cake's own notice about it asks the user for nothing. */
export const settleHeldResult = Effect.fn("ProjectTodos.settleHeldResult")(function* (
  sessionId: string,
) {
  const owned = yield* owners((yield* ApplicationState).snapshot(), sessionId);
  for (const { scope, item } of owned)
    if (
      item.attentionRequestId !== undefined &&
      item.attentionRequestId === item.completionReviews?.[sessionId]
    )
      yield* settleShownResult(scope, item.id);
});

/** The open to-dos that ask the user to look at a session because Cake itself says so. */
export function automaticReviews(state: ApplicationStateValue) {
  return todoLists(state).flatMap(({ scope, todos }) =>
    (todos?.items ?? []).flatMap((item) => {
      const { attentionRequestId, completionReviews } = item;
      if (item.state !== "open" || !item.needsAttention || !attentionRequestId) return [];
      const [key] =
        Object.entries(completionReviews ?? {}).find(([, id]) => id === attentionRequestId) ?? [];
      return key
        ? [
            {
              scope,
              id: item.id,
              sessionId: key.replace(stallReviewKey(""), ""),
              attentionRequestId,
            },
          ]
        : [];
    }),
  );
}

/** Cake lands the work after all. The same request can come back if that fails. */
export const withdrawReview = Effect.fn("ProjectTodos.withdrawReview")(function* ({
  scope,
  id,
  sessionId,
  attentionRequestId,
}: ReturnType<typeof automaticReviews>[number]) {
  yield* change(scope, [id], (value) =>
    Effect.succeed({
      ...value,
      items: value.items.map((item) => {
        if (
          item.id !== id ||
          !item.needsAttention ||
          item.attentionRequestId !== attentionRequestId
        )
          return item;
        const completionReviews = { ...item.completionReviews };
        if (completionReviews[sessionId] === attentionRequestId)
          delete completionReviews[sessionId];
        return commit(item, { needsAttention: false, completionReviews }, "agent");
      }),
    }),
  );
});

interface DelegatedResult {
  readonly sessionId: string;
  readonly id: string;
  readonly reason: string;
  readonly settledAt: string | null;
}

function matchesCompletionReview(item: ProjectTodo, input: DelegatedResult) {
  if (item.state !== "open") return false;
  if (item.completionReviews?.[input.sessionId] === input.id)
    // Keep an open automatic decision truthful if landing later stops or partially succeeds.
    return (
      item.needsAttention === true &&
      item.attentionRequestId === input.id &&
      item.attentionReason !== input.reason
    );
  // A historical declaration has no reliable ordering relative to a prior human decision.
  return (
    !item.needsAttention &&
    (input.settledAt ? !item.createdAt || item.createdAt <= input.settledAt : !item.attentionReason)
  );
}

interface DelegatedReviewPlan {
  readonly input: DelegatedResult;
  readonly state: ApplicationStateValue;
  readonly owner: { readonly scope: string; readonly item: ProjectTodo };
}

/** One ownership index per planning snapshot. Bucket exact IDs and legacy suffixes together;
 * the existing reference matcher still decides equality, and a suffix alone cannot receive a review. */
export function planDelegatedReviews(state: ApplicationStateValue) {
  const key = (id: string) => id.slice(-8).toLowerCase();
  type Entry = DelegatedReviewPlan["owner"] & { readonly ids: readonly string[] };
  const index = new Map<string, Entry[]>();
  for (const { scope, todos } of todoLists(state)) {
    for (const item of todos?.items ?? []) {
      const ids = ownedSessions(item);
      const entry = { scope, item, ids };
      for (const bucket of new Set(ids.map(key))) {
        const entries = index.get(bucket);
        if (entries) entries.push(entry);
        else index.set(bucket, [entry]);
      }
    }
  }
  return (result: DelegatedResult): DelegatedReviewPlan | undefined => {
    let owner: Entry | undefined;
    for (const entry of index.get(key(result.sessionId)) ?? []) {
      if (!entry.ids.some((id) => sameSession(id, result.sessionId))) continue;
      if (owner) return;
      owner = entry;
    }
    if (!owner?.ids.includes(result.sessionId)) return;
    const input = { ...result, reason: result.reason.trim().slice(0, 512).trimEnd() };
    if (matchesCompletionReview(owner.item, input)) return { input, state, owner };
  };
}

/** Project the decision, without enqueuing input or claiming/acknowledging the result report. */
export const reviewDelegatedResult = Effect.fn("ProjectTodos.reviewDelegatedResult")(function* <
  E,
  R,
>(plan: DelegatedReviewPlan, assess: Effect.Effect<"skip" | "review" | "clean", E, R>) {
  const application = yield* ApplicationState;
  const { input, owner } = plan;
  const { sessionId, id, reason } = input;
  const ownership = Effect.fnUntraced(function* (state: ApplicationStateValue) {
    if (
      state.projects === plan.state.projects &&
      state.cakeChatTodos === plan.state.cakeChatTodos &&
      !todoLists(state).some(({ todos }) => todos?.archiveRevision)
    )
      return owner;
    const linked = yield* owners(state, sessionId, application.todoArchive);
    return linked.length === 1 ? linked[0] : undefined;
  });
  const current = yield* ownership(application.snapshot());
  const matches = (item: ProjectTodo) =>
    item === owner.item ||
    (projectTodoSessionIds(item).includes(sessionId) && matchesCompletionReview(item, input));
  if (!current || current.scope !== owner.scope || !matches(current.item)) return;
  const disposition = yield* assess;
  if (disposition === "skip") return;
  yield* change(owner.scope, [], (value, current) =>
    Effect.gen(function* () {
      const latest = yield* ownership(current);
      if (!latest || latest.scope !== owner.scope || !matches(latest.item)) return value;
      const updated = commit(
        latest.item,
        {
          // Record a clean decision once so unrelated snapshot changes don't recheck Git
          // or attribute later work in this checkout to the completed task.
          ...(disposition === "review"
            ? { needsAttention: true, attentionReason: reason, attentionRequestId: id }
            : null),
          completionReviews: { ...latest.item.completionReviews, [sessionId]: id },
        },
        "agent",
      );
      return {
        ...value,
        items: value.items.map((item) => (item === latest.item ? updated : item)),
      };
    }),
  );
});

/** Apart from the session's own review, so that neither revives the other after a dismissal. */
const stallReviewKey = (sessionId: string) => `stall:${sessionId}`;

/** Puts a session's to-do in Needs attention, once for each stall. False if it did not. */
export const surfaceStall = Effect.fn("ProjectTodos.surfaceStall")(function* ({
  sessionId,
  id,
  reason,
}: Pick<DelegatedResult, "sessionId" | "id" | "reason">) {
  const [owner, ...others] = yield* owners((yield* ApplicationState).snapshot(), sessionId);
  if (!owner || others.length) return false;
  let surfaced = false;
  yield* change(owner.scope, [], (value) =>
    Effect.sync(() => ({
      ...value,
      items: value.items.map((item) => {
        if (
          item.id !== owner.item.id ||
          item.state !== "open" ||
          item.needsAttention ||
          !projectTodoSessionIds(item).includes(sessionId) ||
          item.completionReviews?.[stallReviewKey(sessionId)] === id
        )
          return item;
        surfaced = true;
        return commit(
          item,
          {
            needsAttention: true,
            attentionReason: reason,
            attentionRequestId: id,
            completionReviews: { ...item.completionReviews, [stallReviewKey(sessionId)]: id },
          },
          "agent",
        );
      }),
    })),
  );
  return surfaced;
});

/**
 * Shows a result that no caller can hear any more on the to-do of the first of these sessions that
 * has one. A to-do that closed with its sessions opens again. One that the user closed, or that
 * already asks for something else, only has it in its status. False if there is no such to-do.
 */
export const surfaceUndelivered = Effect.fn("ProjectTodos.surfaceUndelivered")(function* ({
  sessionIds,
  id,
  reason,
  source,
}: {
  readonly sessionIds: readonly string[];
  readonly id: string;
  readonly reason: string;
  readonly source?: { readonly ref: string; readonly title: string } | undefined;
}) {
  const { snapshot, todoArchive } = yield* ApplicationState;
  let owner: Owner | undefined;
  for (const sessionId of sessionIds) {
    const matches = yield* owners(snapshot(), sessionId, todoArchive);
    owner = matches.length === 1 ? matches[0] : undefined;
    if (owner) break;
  }
  if (!owner) return false;
  const { scope, item: found } = owner;
  const key = `undelivered:${id}`;
  yield* change(scope, [found.id], (value) =>
    Effect.sync(() => {
      const item = value.items.find((other) => other.id === found.id);
      if (!item || item.completionReviews?.[key] === id) return value;
      const link = source && { kind: "source" as const, ...source };
      const shown = {
        completionReviews: { ...item.completionReviews, [key]: id },
        ...(link &&
        item.associations.length < PROJECT_TODO_LINK_LIMIT &&
        !item.associations.some(
          (other) => projectTodoAssociationKey(other) === projectTodoAssociationKey(link),
        )
          ? { associations: [...item.associations, link] }
          : null),
      };
      const reopens =
        item.state === "done" &&
        item.completion?.by !== "user" &&
        openProjectTodoCount(value.items) < PROJECT_TODO_OPEN_LIMIT;
      const updated =
        reopens || (item.state === "open" && !item.needsAttention)
          ? commit(
              reopens ? commit(item, { state: "open" }, "sessions") : item,
              { ...shown, needsAttention: true, attentionReason: reason, attentionRequestId: id },
              "agent",
            )
          : commit(
              item,
              { ...shown, status: [item.status, reason].filter(Boolean).join("\n").slice(-4096) },
              "agent",
            );
      const next = {
        ...value,
        items: value.items.map((other) => (other === item ? updated : other)),
      };
      return reopens
        ? enqueue(next, {
            _tag: "ItemState",
            id: item.id,
            title: item.title,
            state: "open",
            sequence: value.sequence + 1,
          })
        : next;
    }),
  );
  return true;
});

/** Persist automatic completion through the same authority/projection as explicit user edits.
 * No write/publication for a repeated reconciliation with no candidates.
 */
export const completeResolved = Effect.fn("ProjectTodos.completeResolved")(function* (
  scope: string,
  candidates: readonly Pick<ProjectTodo, "id" | "revision">[],
) {
  if (!candidates.length) return;
  yield* change(scope, [], (value) => {
    let result = value;
    for (const candidate of candidates) {
      const item = result.items.find((item) => item.id === candidate.id);
      if (
        !item ||
        item.state !== "open" ||
        item.revision !== candidate.revision ||
        projectTodoCompletionHeld(item)
      )
        continue;
      const updated = commit(item, { state: "done" }, "sessions");
      result = enqueue(
        { ...result, items: result.items.map((other) => (other.id === item.id ? updated : other)) },
        {
          _tag: "ItemState",
          id: item.id,
          title: item.title,
          state: "done",
          sequence: result.sequence + 1,
        },
      );
    }
    return Effect.succeed(result);
  });
});

/** Session-linked agent completion also follows restore, including older persisted Done.
 * Human Done, standalone completion and newer edits win over a stale resolution join. */
export const reopenRestored = Effect.fn("ProjectTodos.reopenRestored")(function* (
  scope: string,
  candidates: readonly Pick<ProjectTodo, "id" | "revision">[],
  checked: readonly string[] = [],
  upgradeChecked: readonly string[] = [],
) {
  if (!candidates.length && !checked.length && !upgradeChecked.length) return;
  yield* change(
    scope,
    candidates.map((candidate) => candidate.id),
    (value) => {
      let result = value;
      // Never lose a restore if another admission fills the last slot during the join.
      const pending = new Set(value.pendingReopens);
      for (const id of checked) pending.delete(id);
      let slots = PROJECT_TODO_OPEN_LIMIT - openProjectTodoCount(value.items);
      for (const candidate of candidates) {
        const item = result.items.find((item) => item.id === candidate.id);
        if (
          !item ||
          item.state !== "done" ||
          (item.completion?.by !== "sessions" && item.completion?.by !== "agent") ||
          projectTodoSessionIds(item).length === 0
        )
          continue;
        if (slots <= 0 || item.revision !== candidate.revision) {
          if (value.archiveRevision) pending.add(candidate.id);
          continue;
        }
        pending.delete(candidate.id);
        slots--;
        const updated = commit(item, { state: "open" }, "sessions");
        result = enqueue(
          {
            ...result,
            items: result.items.map((other) => (other.id === item.id ? updated : other)),
          },
          {
            _tag: "ItemState",
            id: item.id,
            title: item.title,
            state: "open",
            sequence: result.sequence + 1,
          },
        );
      }
      if (result.upgradeChecks && (checked.length || upgradeChecked.length)) {
        const settled = new Set([...checked, ...upgradeChecked]);
        const { upgradeChecks, ...rest } = result;
        const remaining = upgradeChecks.filter((item) => !settled.has(item.id));
        result = remaining.length ? { ...rest, upgradeChecks: remaining } : rest;
      }
      if (pending.size) return Effect.succeed({ ...result, pendingReopens: [...pending] });
      const { pendingReopens: _, ...settled } = result;
      return Effect.succeed(settled);
    },
  );
});

const changeKey = (entry: ProjectTodoUserChange) =>
  entry._tag === "Selection"
    ? "selection"
    : entry._tag === "ItemState"
      ? `item:${entry.id}`
      : entry._tag === "Attention"
        ? `attention:${entry.id}`
        : `session:${entry.sessionId}`;
function enqueue(value: ProjectTodos, entry: ProjectTodoUserChange): ProjectTodos {
  return {
    ...value,
    sequence: entry.sequence,
    deliveryToken: randomUUID(),
    pending: [...value.pending.filter((old) => changeKey(old) !== changeKey(entry)), entry],
  };
}

/** SQLite owns the move; update all bound sessions together, then acknowledge.
 * Replaying a committed move is harmless if the family write already succeeded. */
export const recoverTopicMoves = Effect.fn("ProjectTodos.recoverTopicMoves")(function* () {
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  const families = yield* Effect.serviceOption(SessionFamilyStorage);
  if (Option.isNone(memory) || Option.isNone(families)) return;
  const catalogs = yield* Effect.serviceOption(SessionCatalogChanges);
  for (const { chatId, topicId, todoId } of yield* memory.value
    .pendingTopicMoves()
    .pipe(mapError)) {
    const changed = yield* families.value
      .convertSubject(chatId, topicId, todoId, (path) => projectChatSessionId(path) === chatId)
      .pipe(mapError);
    if (Option.isSome(catalogs))
      for (const item of changed)
        yield* catalogs.value.publish({
          _tag: "ProjectSessionChanged",
          sessionId: item.sessionId,
          projectPath: item.projectPath,
          workingDirectory: item.projectPath,
          resolved: false,
        });
    yield* memory.value.acknowledgeTopicMove(topicId).pipe(mapError);
  }
});

type PendingTodoDeletion = NonNullable<ApplicationStateValue["pendingTodoDeletions"]>[number];

/** application.json is the commit record. Confirm its rename is durable before
 * erasing dialogue. SQLite retires the UUID once, so an interrupted acknowledgement
 * can be retried before any history import or background worker starts. */
export const recoverTodoDeletions = Effect.fn("ProjectTodos.recoverTodoDeletions")(function* () {
  const application = yield* ApplicationState;
  yield* recoverTopicMoves();
  if (!application.snapshot().pendingTodoDeletions?.length) return;
  const catalogs = yield* Effect.serviceOption(SessionCatalogChanges);
  const families = yield* Effect.serviceOption(SessionFamilyStorage);
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  if (Option.isNone(memory)) return yield* error("Chat memory is unavailable");
  yield* application
    .transact((current) =>
      Effect.gen(function* () {
        const { pendingTodoDeletions, ...state } = current;
        if (!pendingTodoDeletions?.length) return current;
        if (application.sync) yield* application.sync().pipe(mapError);
        for (const { scope, id, topicTitle, delegated, deletedAt } of pendingTodoDeletions) {
          const todos = stored(current, scope);
          // Never apply a stale intent to a restored task.
          if (
            todos &&
            (todos.items.some((item) => item.id === id) ||
              (yield* archivedItems(scope, todos, [id], application.todoArchive)).length)
          )
            continue;
          const chatId = isCakeChatTodoScope(scope)
            ? CAKE_CHAT_SESSION_ID
            : projectChatSessionId(scope);
          yield* memory.value
            .deleteTodo(chatId, id, topicTitle === null, topicTitle ?? "", delegated, deletedAt)
            .pipe(mapError);
          // Keep the durable deletion intent until both stores agree. A restart
          // retries only relationships still pointing at the retired identity.
          if (Option.isSome(families)) {
            const state = yield* families.value.state().pipe(mapError);
            for (const item of state.sessionPurposes ?? []) {
              if (
                item.projectPath !== scope ||
                item.subject?.chatId !== chatId ||
                item.subject.subjectId !== id
              )
                continue;
              const replacement = yield* memory.value
                .retiredSessionSubject(
                  chatId,
                  id,
                  item.sessionId,
                  item.subjectIntegration ?? "pi",
                  deletedAt,
                )
                .pipe(mapError);
              yield* families.value
                .transitionSubject(item.sessionId, { retiredId: id, replacement })
                .pipe(mapError);
              if (Option.isSome(catalogs))
                yield* catalogs.value.publish({
                  _tag: "ProjectSessionChanged",
                  sessionId: item.sessionId,
                  projectPath: scope,
                  workingDirectory: scope,
                  resolved: false,
                });
            }
          }
        }
        return state;
      }),
    )
    .pipe(mapError);
});

/** Storage mutations. The renderer RPC routes human Done through projectTodoUserCompletion
 * before reaching this commit path; automatic session completion never calls that workflow. */
export const mutateUser = Effect.fn("ProjectTodos.mutateUser")(function* (
  scope: string,
  request: ProjectTodoUserMutation,
) {
  const input = yield* Schema.decodeUnknownEffect(ProjectTodoUserMutation)(request).pipe(mapError);
  if (input._tag === "Delete") {
    const memory = yield* Effect.serviceOption(ChatMemoryStorage);
    if (Option.isNone(memory)) return yield* error("Chat memory is unavailable");
    const families = yield* Effect.serviceOption(SessionFamilyStorage);
    const familyState = Option.isSome(families)
      ? yield* families.value.state().pipe(mapError)
      : undefined;
    yield* change(scope, [input.id], (value, _state, _archive, stageDeletion) =>
      Effect.gen(function* () {
        const item = value.items.find(({ id }) => id === input.id);
        if (!item) return yield* error(UNKNOWN_TODO);
        if (item.revision !== input.expectedRevision) return yield* conflict(item, input);
        stageDeletion({
          scope,
          id: item.id,
          topicTitle: input.eraseMemories ? null : item.title,
          deletedAt: yield* Clock.currentTimeMillis,
          delegated: item.associations.flatMap((link) => {
            if (link.kind === "subagent")
              return [subagentLink(link.parentSessionId, link.handleId)];
            if (
              link.kind === "session" &&
              familyState &&
              sessionPurpose(familyState, link.sessionId) === "delegated"
            )
              return [link.sessionId];
            return [];
          }),
        });
        const pending = value.pending.filter((entry) =>
          entry._tag === "Selection"
            ? entry.selectedId !== item.id
            : entry._tag === "SessionState" || entry.id !== item.id,
        );
        return {
          ...value,
          items: value.items.filter(({ id }) => id !== item.id),
          pending,
          deliveryToken: pending.length ? value.deliveryToken : null,
          ...(value.pendingReopens && {
            pendingReopens: value.pendingReopens.filter((id) => id !== item.id),
          }),
          ...(value.upgradeChecks && {
            upgradeChecks: value.upgradeChecks.filter(({ id }) => id !== item.id),
          }),
        };
      }),
    );
    yield* recoverTodoDeletions().pipe(
      Effect.mapError((cause) =>
        error(`To-do removed. Chat memory cleanup will retry on restart: ${cause.message}`),
      ),
    );
    return yield* list(scope);
  }
  if (input._tag === "Snooze" || input._tag === "Unsnooze") {
    yield* update(
      scope,
      {
        id: input.id,
        expectedRevision: input.expectedRevision,
        snoozedUntil: input._tag === "Snooze" ? input.until : null,
      },
      true,
    );
    return yield* list(scope);
  }
  if (input._tag === "SetLabel") {
    yield* change(scope, [input.id], (value, current) =>
      Effect.gen(function* () {
        const item = value.items.find((candidate) => candidate.id === input.id);
        if (!item) return yield* error(UNKNOWN_TODO);
        if (item.revision !== input.expectedRevision) return yield* conflict(item, input);
        const projectLabels =
          current.projects.find((project) => project.path === scope)?.workflow?.labels ?? [];
        if (
          input.labelId !== null &&
          !current.globalSessionLabels.some((label) => label.id === input.labelId) &&
          !projectLabels.some((label) => label.id === input.labelId)
        )
          return yield* error("A selected label no longer exists in this list");
        if (item.labelId === (input.labelId ?? undefined)) return value;
        const { labelId: _, ...rest } = item;
        const updated = {
          ...rest,
          ...(input.labelId !== null ? { labelId: input.labelId } : null),
          revision: item.revision + 1,
        };
        return {
          ...value,
          items: value.items.map((candidate) => (candidate.id === item.id ? updated : candidate)),
        };
      }),
    );
    return yield* list(scope);
  }
  if (input._tag === "SetAttention") {
    yield* update(
      scope,
      {
        id: input.id,
        expectedRevision: input.expectedRevision,
        needsAttention: input.needsAttention,
        ...(input.attentionReason ? { attentionReason: input.attentionReason } : null),
      },
      true,
    );
    return yield* list(scope);
  }
  if (input._tag === "SetState") {
    yield* update(
      scope,
      { id: input.id, expectedRevision: input.expectedRevision, state: input.state },
      true,
    );
    return yield* list(scope);
  }
  return yield* change(scope, [], (value) => {
    if (
      input.selectedId !== null &&
      !value.items.some(
        (item) => item.id === input.selectedId && item.state === "open" && !item.snoozedUntil,
      )
    )
      return Effect.fail(error("Select an active to-do in this list"));
    // The saved list selection is separate from a composer’s per-message assignment.
    return Effect.succeed({ ...value, selectedId: input.selectedId });
  });
});

type AssociationKind = ProjectTodo["associations"][number]["kind"];

/** A new Project Session may reopen automatic session completion for its next wave of work.
 * Human Done stays closed; supporting evidence never reopens anything. */
function admissionError(item: ProjectTodo, kind: AssociationKind) {
  if (item.state === "open" || (kind === "session" && item.completion?.by === "sessions")) return;
  return error(
    item.completion?.by === "user"
      ? "Human Done keeps this outcome closed; create a new to-do for new work"
      : kind === "session"
        ? "Only an open outcome to-do can accept new work; new sessions can also reopen session-completed work"
        : "Only an open outcome to-do can accept new work",
  );
}

const linkLimitError = (item: ProjectTodo, kind: AssociationKind) =>
  error(
    `Nothing was started: to-do ${shortId(item.id)} ${JSON.stringify(item.title)} has ${item.associations.length} links, and a to-do can have at most ${PROJECT_TODO_LINK_LIMIT}. Links to resolved sessions count too. Repeat the call ${
      kind === "session" ? "with newTodo: true and no todoId" : "without todoId"
    }. To keep the work on this to-do, first remove a link that it no longer needs with todos.update {id, expectedRevision, associations}, such as one to a resolved session. That does not change the session.`,
  );

/** The open to-do that work started by this session joins if its agent names none. Without it, the
 * to-do would neither hear about that work nor wait for it. Cake asks when there is no single answer. */
export const inheritedTodo = Effect.fn("ProjectTodos.inheritedTodo")(function* (
  projectPath: string,
  sessionId: string,
) {
  const linked = yield* owners((yield* ApplicationState).snapshot(), sessionId);
  // A project's list takes only work of that project, whatever an old link says.
  const open = linked.flatMap(({ scope, item }) =>
    item.state === "open" && (scope === projectPath || isCakeChatTodoScope(scope)) ? [item] : [],
  );
  const [item, ...others] = open;
  if (!item) return undefined;
  const choose =
    "Repeat the call with the todoId it belongs to, or with newTodo: true for new work.";
  if (others.length)
    return yield* error(
      `Nothing was started: this session works for several open to-dos: ${open
        .map(({ id, title }) => `${shortId(id)} ${JSON.stringify(title)}`)
        .join(", ")}. ${choose}`,
    );
  if (item.associations.length >= PROJECT_TODO_LINK_LIMIT)
    return yield* linkLimitError(item, "session");
  return item.id;
});

/** Resolve only within the caller's task authority; never search unrelated project lists. */
export const existingTaskScope = Effect.fn("ProjectTodos.existingTaskScope")(function* (
  projectPath: string | undefined,
  todoId: string,
  callerSessionId?: string,
  kind: AssociationKind = "session",
) {
  yield* Schema.decodeUnknownEffect(ProjectTodo.fields.id)(todoId).pipe(mapError);
  const application = yield* ApplicationState;
  const state = application.snapshot();
  const chatScope = callerSessionId ? yield* scopeForChat(callerSessionId) : undefined;
  if (chatScope && chatScope !== CAKE_CHAT_TODO_SCOPE && projectPath && chatScope !== projectPath)
    return yield* error("To-do is outside the caller's Project");
  const allowed = new Set([
    ...(projectPath ? [projectPath] : []),
    ...(chatScope ? [chatScope] : []),
    ...(callerSessionId
      ? (yield* owners(state, callerSessionId, application.todoArchive)).map((owner) => owner.scope)
      : []),
  ]);
  const matches: string[] = [];
  for (const scope of allowed)
    if (stored(state, scope) && (yield* lookup(scope, [todoId])).length) matches.push(scope);
  if (matches.length !== 1) return yield* error("Unknown or inaccessible to-do for this Project");
  const scope = matches[0];
  if (scope === undefined) return yield* error("Unknown to-do");
  const failure = admissionError(yield* read(scope, todoId), kind);
  if (failure) return yield* failure;
  return scope;
});

/** Reserve the canonical association before exposing/launching work. Appends serialize with
 * completion and other admissions; no stale whole-list replacement and no automatic owner.
 * A new session atomically reopens session-completed work; a failed launch detaches it and
 * ordinary reconciliation closes it again. */
export const attachExisting = Effect.fn("ProjectTodos.attachExisting")(function* (
  scope: string,
  todoId: string,
  association: ProjectTodo["associations"][number],
) {
  let attached = false;
  yield* change(scope, [todoId], (value) =>
    Effect.gen(function* () {
      const item = value.items.find((item) => item.id === todoId);
      if (!item) return yield* error("Only an existing open outcome to-do can accept new work");
      const failure = admissionError(item, association.kind);
      if (failure) return yield* failure;
      const key = projectTodoAssociationKey(association);
      if (item.associations.some((link) => projectTodoAssociationKey(link) === key)) return value;
      if (item.associations.length >= PROJECT_TODO_LINK_LIMIT)
        return yield* linkLimitError(item, association.kind);
      attached = true;
      const reopen = item.state === "done";
      const updated = commit(
        item,
        {
          associations: [...item.associations, association],
          ...(reopen ? { state: "open" as const } : null),
        },
        "agent",
      );
      const result = {
        ...value,
        items: value.items.map((other) => (other.id === todoId ? updated : other)),
      };
      return reopen
        ? enqueue(result, {
            _tag: "ItemState",
            id: item.id,
            title: item.title,
            state: "open",
            sequence: result.sequence + 1,
          })
        : result;
    }),
  );
  return attached;
});

/** Failed pre-launch admissions release only their exact new association, preserving peers. */
export const detachAdmission = Effect.fn("ProjectTodos.detachAdmission")(function* (
  scope: string,
  todoId: string,
  association: ProjectTodo["associations"][number],
) {
  const key = projectTodoAssociationKey(association);
  yield* change(scope, [todoId], (value) =>
    Effect.succeed({
      ...value,
      items: value.items.map((item) =>
        item.id === todoId &&
        item.associations.some((link) => projectTodoAssociationKey(link) === key)
          ? commit(
              item,
              {
                associations: item.associations.filter(
                  (link) => projectTodoAssociationKey(link) !== key,
                ),
              },
              "agent",
            )
          : item,
      ),
    }),
  );
});

/** Creation bookkeeping, serialized by the same authority as manual edits.
 * Stable identity keeps retries idempotent even after an agent edits the links. */
export const ensureSession = Effect.fn("ProjectTodos.ensureSession")(function* (
  scope: string,
  sessionId: string,
  title: string,
  brief: string,
) {
  const hash = createHash("sha256").update(`cake:session-todo:${sessionId}`).digest("hex");
  const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const normalized = normalizeSessionTitle(title);
  const name =
    normalized && normalized.length <= PROJECT_TODO_TITLE_LIMIT
      ? normalized
      : "New Project Session";
  let created = false;
  const next = yield* change(scope, [id], (value, current, archive) =>
    Effect.gen(function* () {
      const existing = yield* owners(current, sessionId, archive);
      if (existing.length > 1) return yield* ownershipError(sessionId, existing);
      if (existing.length || value.items.some((item) => item.id === id)) return value;
      created = true;
      return {
        ...value,
        items: [
          ...value.items,
          {
            id,
            title: name,
            description: "",
            status: "",
            needsAttention: false,
            state: "open" as const,
            revision: 0,
            associations: [{ kind: "session" as const, sessionId, title: name }],
          },
        ],
      };
    }),
  );
  // Only the transaction that created the durable item queues advisory work. Retries,
  // restores and concurrent admission paths reuse the owner without resummarizing it.
  const candidate = created ? next.items.find((item) => item.id === id) : undefined;
  if (candidate && brief.trim()) {
    const reports = yield* Effect.serviceOption(ProjectTodoReports);
    if (Option.isSome(reports))
      yield* reports.value.offerInitial({
        scope,
        id: candidate.id,
        revision: candidate.revision,
        brief,
      });
  }
});

/** Once a session/turn is admitted (or a fork exists), secondary to-do storage must not
 * turn that success into a retryable launch failure. Keep the accepted identity and diagnose
 * expected bookkeeping failures separately; defects and interruption are not recovered here. */
export const ensureAdmittedSession = Effect.fn("ProjectTodos.ensureAdmittedSession")(function* (
  scope: string,
  sessionId: string,
  title: string,
  brief: string,
) {
  yield* ensureSession(scope, sessionId, title, brief).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Accepted session could not be recorded in the to-do list", error).pipe(
        Effect.annotateLogs({ scope, sessionId }),
      ),
    ),
  );
});

/** Call only after native lifecycle authority confirms an actual transition (UI or tool). */
export const recordSessionChange = Effect.fn("ProjectTodos.recordSessionChange")(function* (
  scope: string,
  sessionId: string,
  title: string,
  resolved: boolean,
  restoreIds: readonly string[] = [],
) {
  yield* change(scope, [], (value) =>
    Effect.succeed(
      enqueue(
        resolved
          ? {
              ...value,
              items: value.items.map((item) =>
                item.needsAttention &&
                item.attentionRequestId &&
                (item.attentionRequestId === item.completionReviews?.[sessionId] ||
                  item.attentionRequestId === item.completionReviews?.[stallReviewKey(sessionId)])
                  ? commit(item, { needsAttention: false }, "sessions")
                  : item,
              ),
            }
          : restoreIds.length
            ? {
                ...value,
                pendingReopens: [...new Set([...(value.pendingReopens ?? []), ...restoreIds])],
              }
            : value,
        {
          _tag: "SessionState",
          sequence: value.sequence + 1,
          sessionId,
          title,
          resolved,
        },
      ),
    ),
  );
});

/** Read-only preparation. Only consumed durable originals can acknowledge this receipt. */
export const prepareUserContext = Effect.fn("ProjectTodos.prepareUserContext")(function* (
  scope: string,
  text: string,
) {
  const value = yield* list(scope);
  const reminder = projectTodoReminder(value, todoChatForScope(scope));
  const digest = splitSessionDigestReminder(text);
  return {
    text: addSessionDigestReminder(
      reminder ? `${reminder}\n\n${digest.text}` : digest.text,
      digest.reminder,
    ),
    sequence: value.sequence,
  };
});

/** The to-do list owned by a permanent chat, if that chat keeps one. */
export const scopeForChat = Effect.fn("ProjectTodos.scopeForChat")(function* (sessionId: string) {
  if (sessionId === CAKE_CHAT_SESSION_ID) return CAKE_CHAT_TODO_SCOPE;
  if (!isProjectChatSessionId(sessionId)) return undefined;
  const application = yield* ApplicationState;
  const project = application
    .snapshot()
    .projects.find((item) => projectChatSessionId(item.path) === sessionId);
  if (!project) return yield* error("Unknown Project Chat");
  return project.path;
});

export const prepareForChat = Effect.fn("ProjectTodos.prepareForChat")(function* (
  sessionId: string,
  text: string,
) {
  const scope = yield* scopeForChat(sessionId);
  if (scope === undefined) return { text };
  const prepared = yield* prepareUserContext(scope, text);
  return { text: prepared.text };
});

export const acknowledge = Effect.fn("ProjectTodos.acknowledge")(function* (
  scope: string,
  receipt: ProjectTodoContextReceipt,
) {
  const matches = (value: ProjectTodos) =>
    value.deliveryToken === receipt.token && value.sequence === receipt.sequence;
  const value = yield* list(scope);
  if (!value.pending.length || !matches(value)) return;
  yield* change(scope, [], (current) =>
    Effect.succeed(matches(current) ? { ...current, pending: [], deliveryToken: null } : current),
  );
});
