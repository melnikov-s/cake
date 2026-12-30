import { child, computed, createStore, observable, snapshot, Store } from "r-state-tree";
import {
  CAKE_CHAT_SESSION_ID,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { TodoResultOrigin } from "../../contracts/projects/todo-result-origin";
import type { AutoMergeRequest } from "../../contracts/worktrees/auto-merge";
import { classifyProjectTodos, type ProjectTodoCategory } from "../lib/classify-project-todos";
import {
  PROJECT_TODO_TITLE_LIMIT,
  isCakeChatTodoScope,
  attentionTodos,
  projectTodoProjectReference,
  projectTodoSessionIds,
  type ProjectTodo,
  type ProjectTodos,
  type ProjectTodoUserMutation,
  type TodoChat,
} from "../../contracts/projects/project-todos";
import {
  messageReference,
  parseSessionLink,
} from "../../contracts/conversations/message-reference";
import { MessageReferencePreviewStore } from "./MessageReferencePreviewStore";
import { resolveShortId } from "../../contracts/project-sessions/session-reference";
import { parseSubagentLink } from "../../contracts/subagents/subagent-reference";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import { ClientContext } from "./context/ClientContext";
import { HostConnectionContext } from "./context/HostConnectionContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";
import { ToastContext } from "./context/ToastContext";
import { TodoArchiveStore } from "./TodoArchiveStore";
import { TodoReferencesStore } from "./TodoReferencesStore";
import type { MergeQueueWait } from "../lib/session-wait";
import { describeError } from "../lib/error-details";
import type { OpenSubject } from "./ConversationDeliveryStore";
import { isActiveSessionActivity, isBackgroundActivity } from "../lib/session-activity";

export type ProjectTodoFilter = "all" | "needs_me" | "running" | "idle";

export const UNASSIGNED_TODO_GROUP = "unassigned";
export const MULTI_PROJECT_TODO_GROUP = "multiple-projects";

const todoProjectGroupKey = (paths: readonly string[]) =>
  paths.length > 1 ? MULTI_PROJECT_TODO_GROUP : (paths[0] ?? UNASSIGNED_TODO_GROUP);

export interface ProjectTodoActivitySummary {
  readonly totalSessions: number;
  readonly running: number;
  readonly waiting: number;
  readonly blocked: number;
  readonly error: number;
  readonly resolved: number;
  readonly readyToMerge: boolean;
  readonly mergeFailed: boolean;
  /** The place of ready work in the merge queue. Work in a running batch comes first. */
  readonly mergeQueue?: MergeQueueWait | undefined;
  /** Why Project Chat holds back work that ended. */
  readonly landingHold?: string | undefined;
  /** The name of the session whose work a linked session waits for. */
  readonly mergeWait?: string | undefined;
}

/** A main-owned to-do list projection: a Project's list or global Cake Chat's own list. */
interface TodoListOwner {
  /** Global Cake Chat starts at -1 until its first projection. */
  readonly revision?: number;
  readonly todos: ProjectTodos;
  readonly todoCreationRevision: number;
}

export interface TodoListSource {
  /** A registered Project path, or CAKE_CHAT_TODO_SCOPE for global Cake Chat. */
  readonly scope: string;
  readonly chat: TodoChat;
  readonly owner: TodoListOwner;
}

const sessionKey = (id: string) => "session:" + id;
const messageKey = (id: string, entry: string) => JSON.stringify(["message", id, entry]);
const workerKey = (parent: string, handle: string) => JSON.stringify(["worker", parent, handle]);
const referenceKey = (ref: string) => "ref:" + ref;

function sourceTarget(ref: string) {
  const worker = parseSubagentLink(ref);
  if (worker) return workerKey(worker.parentSessionId, worker.handleId);
  const target = parseSessionLink(ref);
  if (!target || target.attachmentId) return null;
  return target.messageId
    ? messageKey(target.sessionId, target.messageId)
    : sessionKey(target.sessionId);
}

// Keep only this list's current source refs (including misses) across projection replacements.
function createResultIndexer() {
  let previous = new Map<string, string | null>();
  return (items: readonly ProjectTodo[]) => {
    const sources = new Map<string, string | null>();
    const buckets = new Map<string, ProjectTodo[]>();
    const order = new Map<ProjectTodo, number>();
    for (const item of items) {
      order.set(item, order.size);
      const add = (key: string) => {
        const bucket = buckets.get(key);
        if (!bucket) buckets.set(key, [item]);
        else if (bucket.at(-1) !== item) bucket.push(item);
      };
      for (const link of item.associations) {
        if (link.kind === "session") add(sessionKey(link.sessionId));
        else if (link.kind === "subagent") add(workerKey(link.parentSessionId, link.handleId));
        else {
          add(referenceKey(link.ref));
          let key = sources.has(link.ref) ? sources.get(link.ref) : previous.get(link.ref);
          if (key === undefined) key = sourceTarget(link.ref);
          sources.set(link.ref, key);
          if (key) add(key);
        }
      }
    }
    previous = sources;
    return { buckets, order };
  };
}

export class ProjectTodosStore extends Store<{
  conversationId?: string;
  sharedFocusRevision?(scope: string): string;
  list(): TodoListSource | undefined;
  /** Other authoritative lists shown only in global Cake Chat. */
  registeredLists?(): readonly TodoListSource[] | undefined;
  pane(): { readonly visible: boolean; open(): void; close(): void };
  attachTodoContext(scope: string, id: string, name: string, text: string): Promise<void>;
}> {
  query = "";
  filter: ProjectTodoFilter = "all";
  readyExpanded = true;
  activeExpanded = true;
  // A task can leave the active projection while its conversation is still open.
  // Keep that one selection readable until lookup returns its authoritative state.
  private selectedSnapshot: ProjectTodo | undefined;
  private inspectedSnapshot: ProjectTodo | undefined;
  snoozedExpanded = true;
  /** Keep only disclosure flags, not records, across virtualization, completion and reopen. */
  private readonly itemDisclosures = observable(
    new Map<string, { readonly details: boolean; readonly links: boolean }>(),
  );
  @snapshot private readonly collapsedProjects: Record<string, boolean> = observable({});
  private readonly searchCollapsedProjects: Record<string, boolean> = observable({});
  inspectedItemId: string | undefined;
  /** Window-local conversation; each submitted message captures its own owner. */
  focusedItemIds: string[] = [];
  private focusedScope: string | undefined;
  /** A Project Chat's topic, shown instead of a focused to-do. */
  private openTopic: { readonly id: string; readonly title: string } | undefined;
  /** One-shot explicit navigation, resolved against the committed transcript task sections. */
  transcriptFocusRequest: { todoId: string } | undefined;
  paneRequest: { id: string; scroll: "top" | "nearest" | "none"; focus: boolean } | undefined;
  /** Window-local presentation only; never written into messages or to-do metadata. */
  transcriptSections: Record<string, boolean> = {};
  busy = false;
  error: string | undefined;

  deletion: { scope: string; id: string; title: string; revision: number } | undefined;
  eraseMemories = false;

  requestDelete(item: ProjectTodo) {
    const scope = this.sourceFor(item)?.scope;
    if (!scope || this.busy) return;
    this.deletion = { scope, id: item.id, title: item.title, revision: item.revision };
    this.eraseMemories = false;
  }
  setEraseMemories(erase: boolean) {
    this.eraseMemories = erase;
  }
  cancelDelete() {
    if (!this.busy) this.deletion = undefined;
  }
  async confirmDelete() {
    if (!this.deletion || this.busy) return;
    const { scope, id, revision } = this.deletion;
    const deleted = await this.mutateInScope(scope, {
      _tag: "Delete",
      id,
      expectedRevision: revision,
      eraseMemories: this.eraseMemories,
    });
    if (this.signal.aborted) return;
    this.deletion = undefined;
    if (!deleted) return;
    if (this.focusedItemIds.includes(id)) this.clearFocus();
    if (this.inspectedItemId === id) this.clearInspection();
    this.itemDisclosures.delete(id);
  }

  /** The user closed the error notice; the next failure sets a new one. */
  clearError() {
    this.error = undefined;
  }

  constructor(props: ProjectTodosStore["props"]) {
    super(props);
    this.reaction(
      () => this.focusedItems.map((item) => item.id).join(","),
      () => {
        this.transcriptSections = {};
        if (
          this.focusedItemIds.length &&
          !this.focusedItems.length &&
          (!this.value?.archiveRevision ||
            (this.focusedScope !== this.source?.scope &&
              !this.allSources.some((source) => source.scope === this.focusedScope)))
        )
          this.unavailable();
      },
    );
    this.reaction(
      () => this.visible,
      (visible) => {
        if (!visible) {
          this.archive.close();
          this.cancelDelete();
          this.clearInspection();
        }
      },
    );
    this.reaction(
      () => this.source?.owner.todoCreationRevision ?? 0,
      (revision, previous) => {
        if (revision > previous) this.open();
      },
    );
  }

  get source() {
    return this.props.list();
  }
  /** This chat keeps a to-do list (Project Chat and global Cake Chat). */
  get available() {
    return this.source !== undefined;
  }
  get value() {
    return this.source?.owner.todos;
  }
  get isAggregate() {
    return this.source?.chat === "Cake Chat";
  }
  get grouped() {
    return this.isAggregate && WorkspaceNavigatorContext.consume(this)?.todoLayout === "project";
  }
  private get allSources() {
    const source = this.source;
    return [...(this.props.registeredLists?.() ?? []), ...(source ? [source] : [])];
  }
  /** Finds a to-do in every list this chat can show, without the archives. */
  listed(id: string): { scope: string; item: ProjectTodo } | undefined {
    for (const { scope, owner } of this.allSources) {
      const item = owner.todos.items.find((candidate) => candidate.id === id);
      if (item) return { scope, item };
    }
    return undefined;
  }
  /** As `listed`, for a link, which can have the short ID. */
  linked(reference: string): { scope: string; item: ProjectTodo } | undefined {
    const target = resolveShortId(
      reference,
      this.allSources.flatMap(({ owner }) => owner.todos.items.map((item) => item.id)),
      "to-do",
    );
    return target.ok ? this.listed(target.id) : undefined;
  }
  /** Finds a to-do, open or done, in every list this chat can show. */
  async find(id: string): Promise<{ scope: string; item: ProjectTodo } | undefined> {
    const listed = this.listed(id);
    if (listed) return listed;
    const client = ClientContext.consume(this)!.projectTodos;
    const archives = await Promise.allSettled(
      this.allSources
        .filter(({ owner }) => owner.todos.archiveRevision)
        .map(async ({ scope }) => {
          const [item] = await client.lookup({ scope, ids: [id] }, { signal: this.signal });
          return item && { scope, item };
        }),
    );
    for (const result of archives)
      if (result.status === "fulfilled" && result.value) return result.value;
    // One unreadable list may hold it, so do not report it as gone.
    for (const result of archives) if (result.status === "rejected") throw result.reason;
    return undefined;
  }
  get paneSources() {
    return this.allSources.filter(
      ({ owner }) => owner.todos.items.length > 0 || owner.todos.pendingReopens?.length,
    );
  }
  private get paneItems() {
    return this.paneSources.flatMap(({ owner }) => owner.todos.items);
  }

  private globalProjectPaths: Readonly<Record<string, string>> = {};
  get globalProjectReferencesKey() {
    if (!this.isAggregate) return "";
    const keys = new Set<string>();
    for (const { scope, item } of this.paneEntries) {
      if (!isCakeChatTodoScope(scope)) continue;
      for (const link of item.associations) {
        const reference = projectTodoProjectReference(link);
        if (reference) keys.add(reference.key);
      }
    }
    return keys.size ? JSON.stringify([[...keys].sort(), this.globalArchiveIds]) : "";
  }
  private get globalArchiveIds() {
    return this.paneEntries.flatMap(({ scope, item }) =>
      isCakeChatTodoScope(scope) && item.state === "done" ? [item.id] : [],
    );
  }
  async refreshGlobalProjectPaths(signal: AbortSignal) {
    if (!this.globalProjectReferencesKey) {
      this.globalProjectPaths = {};
      return;
    }
    try {
      const ids = this.globalArchiveIds;
      const paths = await ClientContext.consume(this)!.projectTodos.globalProjectPaths(
        ids.length ? { ids } : {},
        { signal },
      );
      if (!signal.aborted) this.globalProjectPaths = paths;
    } catch (error) {
      if (!signal.aborted) this.error = describeError(error).message;
    }
  }
  private projectPaths(item: ProjectTodo, scope: string) {
    if (!isCakeChatTodoScope(scope)) return [scope];
    const catalog = ProjectCatalogContext.consume(this);
    const paths = new Set<string>();
    for (const link of item.associations) {
      const reference = projectTodoProjectReference(link);
      const path = reference && this.globalProjectPaths[reference.key];
      if (path && catalog?.find(path)) paths.add(path);
    }
    return [...paths].sort();
  }
  @child
  get archive(): TodoArchiveStore {
    return createStore(TodoArchiveStore, {
      sources: () => this.allSources,
      query: () => this.query,
      showFirst: (item) => this.requestPane(item, "nearest", false),
    });
  }
  @child
  get references(): TodoReferencesStore {
    return createStore(TodoReferencesStore, {
      source: () => this.source,
      kind: "ids",
      pinned: () => [
        ...(this.focusedScope === this.source?.scope ? this.focusedItemIds : []),
        ...(this.inspectedSnapshot ? [this.inspectedSnapshot.id] : []),
      ],
      missing: (ids) => {
        if (this.focusedItemIds.some((id) => ids.includes(id))) this.unavailable();
        if (this.inspectedItemId && ids.includes(this.inspectedItemId)) this.clearInspection();
      },
      failed: (message) => {
        this.error = message;
      },
    });
  }
  @child
  get focusedReferences(): TodoReferencesStore {
    return createStore(TodoReferencesStore, {
      key: this.focusedScope ?? "",
      source: () =>
        this.focusedScope === this.source?.scope
          ? undefined
          : this.allSources.find((source) => source.scope === this.focusedScope),
      kind: "ids",
      pinned: () => this.focusedItemIds,
      missing: (ids) => {
        if (ids.some((id) => this.focusedItemIds.includes(id))) this.unavailable();
      },
      failed: (message) => {
        this.error = message;
      },
    });
  }
  @child
  get results(): TodoReferencesStore {
    return createStore(TodoReferencesStore, {
      source: () => this.source,
      kind: "targets",
      failed: (message) => {
        this.error = message;
      },
    });
  }
  private unavailable() {
    const deleting = this.busy && this.deletion && this.focusedItemIds.includes(this.deletion.id);
    this.clearFocus();
    if (deleting) return;
    ToastContext.consume(this)?.show({
      title: "To-do no longer available",
      message: "Showing all messages.",
      tone: "error",
    });
  }
  private clearInspection() {
    this.inspectedItemId = undefined;
    this.inspectedSnapshot = undefined;
  }
  @computed
  get transcriptTodos() {
    const items = new Map<string, ProjectTodo>();
    for (const item of this.results.items) items.set(item.id, item);
    for (const item of this.references.items) items.set(item.id, item);
    for (const item of this.value?.items ?? []) items.set(item.id, item);
    return items;
  }
  @computed
  get paneEntries() {
    const catalog = ProjectCatalogContext.consume(this);
    const entries = this.allSources.flatMap(({ scope, owner }) => {
      const items = owner.todos.items.filter((item) => item.state === "open");
      const page = this.archive.rows.filter((row) => row.scope === scope).map((row) => row.item);
      const displayed = new Set(items.map((item) => item.id));
      for (const item of page)
        if (!displayed.has(item.id)) {
          items.push(item);
          displayed.add(item.id);
        }
      if (
        (scope === this.source?.scope || scope === this.focusedScope) &&
        !this.query.trim() &&
        this.filter === "all"
      ) {
        const inspected =
          scope === this.source?.scope &&
          this.inspectedItemId &&
          (this.transcriptTodos.get(this.inspectedItemId) ?? this.inspectedSnapshot);
        for (const item of [
          ...(scope === this.focusedScope ? this.focusedItems : []),
          ...(inspected ? [inspected] : []),
        ])
          if (!displayed.has(item.id)) {
            items.push(item);
            displayed.add(item.id);
          }
      }
      const allowsCakeMerge = catalog?.find(scope)?.settings.worktreeLanding !== "pull-request";
      return items.map((item) => {
        const paths = this.projectPaths(item, scope);
        return {
          item,
          scope,
          groupKey: todoProjectGroupKey(paths),
          projects: paths.flatMap((path) => catalog?.find(path) ?? []),
          allowsCakeMerge,
        };
      });
    });
    return entries;
  }
  get paneOpenCount() {
    return this.paneItems.filter((item) => item.state === "open" && !item.snoozedUntil).length;
  }
  /** Route actions through the original item reference, not a synthetic aggregate scope. */
  private sourceFor(item: ProjectTodo) {
    const scope = this.archive.rows.find((row) => row.item === item)?.scope;
    if (scope) return this.allSources.find((source) => source.scope === scope);
    if (this.transcriptTodos.get(item.id) === item || this.inspectedSnapshot === item)
      return this.source;
    if (this.selectedSnapshot === item || this.focusedReferences.items.includes(item))
      return this.allSources.find((source) => source.scope === this.focusedScope);
    return this.paneSources.find((source) => source.owner.todos.items.includes(item));
  }
  /** What the chat shows in place of all messages. A message sent meanwhile is about this. */
  get openSubject(): OpenSubject | undefined {
    if (this.openTopic) return { ...this.openTopic, kind: "topic" };
    const item = this.focusedItems[0];
    return item && { id: item.id, title: item.title, kind: "todo" };
  }
  showTopic(topic: { readonly id: string; readonly title: string }) {
    this.clearFocus();
    this.openTopic = { id: topic.id, title: topic.title };
  }
  /** The open topic became this to-do, and its conversation moved there. */
  async followTopic(topicId: string, todoId: string) {
    const found = await this.find(todoId);
    if (this.signal.aborted || this.openTopic?.id !== topicId) return;
    if (found) this.selectConversation(todoId, found.item, found.scope);
    else this.clearFocus();
  }
  /** Only what belongs to this project can continue in a session of its own. */
  get continueOpenSubject() {
    const chatId = this.props.conversationId;
    const subject = this.openSubject;
    if (
      !chatId ||
      !isProjectChatSessionId(chatId) ||
      !subject ||
      !this.source ||
      this.sharedFocusScope !== this.source.scope
    )
      return;
    return () => WorkspaceNavigatorContext.consume(this)!.continueOpenSubject(chatId, subject);
  }

  get sharedFocusScope() {
    if (this.openTopic) return this.source?.scope;
    const scope = this.focusedScope;
    const sessionId = this.props.conversationId;
    return scope &&
      !isCakeChatTodoScope(scope) &&
      (sessionId === CAKE_CHAT_SESSION_ID || (sessionId && isProjectChatSessionId(sessionId)))
      ? scope
      : undefined;
  }
  readSharedFocus(
    scope: string,
    id: string,
    sessionId: string,
    signal: AbortSignal,
    before?: string,
  ) {
    return ClientContext.consume(this)!.projectTodos.focus(
      { scope, id, sessionId, ...(before ? { before } : null) },
      { signal },
    );
  }
  get sharedFocusRevision() {
    const scope = this.sharedFocusScope;
    return scope ? this.props.sharedFocusRevision?.(scope) : undefined;
  }
  @computed
  get focusedItems() {
    // Rows also observe the authority revision here: snapshot reconciliation can
    // retain plain item identities while updating their content in place.
    if (this.focusedItemIds.length === 0) return [];
    if (this.focusedScope !== this.source?.scope) {
      const source = this.allSources.find(({ scope }) => scope === this.focusedScope);
      if (!source) return [];
      return this.focusedItemIds.flatMap(
        (id) =>
          source.owner.todos.items.find((item) => item.id === id) ??
          this.focusedReferences.items.find((item) => item.id === id) ??
          this.archive.rows.find((row) => row.scope === source.scope && row.item.id === id)?.item ??
          (this.selectedSnapshot?.id === id ? [this.selectedSnapshot] : []),
      );
    }
    return this.focusedItemIds.flatMap(
      (id) =>
        this.transcriptTodos.get(id) ??
        (this.value?.archiveRevision && this.selectedSnapshot?.id === id
          ? this.selectedSnapshot
          : []),
    );
  }
  @computed
  get focusedSources() {
    const sources = new Map<
      string,
      Extract<ProjectTodo["associations"][number], { kind: "source" }>
    >();
    for (const todo of this.focusedItems)
      for (const link of todo.associations)
        if (link.kind === "source" && !sources.has(link.ref)) sources.set(link.ref, link);
    return [...sources.values()];
  }
  @child
  get focusedSourcePreviews(): MessageReferencePreviewStore[] {
    const scope = this.sharedFocusScope;
    const id = this.focusedItems[0]?.id;
    const sessionId = this.props.conversationId;
    const sharedTodo = scope && id && sessionId ? { scope, id, sessionId } : undefined;
    return this.focusedSources.flatMap(({ ref }) => {
      const target = parseSessionLink(ref);
      const reference =
        target?.messageId && !target.attachmentId
          ? messageReference(target.sessionId, target.messageId)
          : parseSubagentLink(ref)?.messageId
            ? ref
            : undefined;
      return reference
        ? [
            createStore(MessageReferencePreviewStore, {
              key: ref,
              reference: sharedTodo ? ref : reference,
              presentation: "transcript",
              sharedTodo,
            }),
          ]
        : [];
    });
  }
  /** Narrowly derived membership for row reads, not a cache of list classification. */
  @computed
  private get focusedIds() {
    return new Set(this.focusedItems.map((item) => item.id));
  }
  isFocused(id: string) {
    return this.focusedIds.has(id);
  }
  get classifiedItems() {
    return this.classifyItems(this.value?.items ?? []);
  }
  itemActivitySummary(
    item: ProjectTodo,
    readinessLookup?: (sessionId: string) => AutoMergeRequest | undefined,
  ): ProjectTodoActivitySummary {
    const metadata = SessionMetadataContext.consume(this);
    const seen = new Set<string>();
    let running = 0;
    let waiting = 0;
    let blocked = 0;
    let error = 0;
    let resolved = 0;
    let readyToMerge = false;
    let mergeFailed = false;
    let mergeQueue: ProjectTodoActivitySummary["mergeQueue"];
    let landingHold: string | undefined;
    let mergeWait: string | undefined;
    for (const link of item.associations) {
      if (link.kind !== "session" || seen.has(link.sessionId)) continue;
      seen.add(link.sessionId);
      if (!metadata) continue;
      if (metadata.isResolved(link.sessionId)) {
        resolved += 1;
        continue;
      }
      const activity = metadata.sessionWorkActivity(link.sessionId);
      if (activity === "running" || isBackgroundActivity(activity)) running += 1;
      else if (activity === "waiting") waiting += 1;
      else if (activity === "blocked") blocked += 1;
      else if (activity === "error") error += 1;
      if (!isActiveSessionActivity(activity)) landingHold ??= metadata.landingHold(link.sessionId);
      mergeWait ??= metadata.mergeWaitTitle(link.sessionId);
      const readiness = readinessLookup
        ? readinessLookup(link.sessionId)
        : metadata.sessionMergeReadiness(link.sessionId);
      if (readiness?.readyToMerge === true) {
        readyToMerge = true;
        if (!mergeQueue?.activity)
          mergeQueue = metadata.mergeQueueWait(link.sessionId) ?? mergeQueue;
      }
      if (readiness?.state === "failed") mergeFailed = true;
    }
    return {
      totalSessions: seen.size,
      running,
      waiting,
      blocked,
      error,
      resolved,
      readyToMerge,
      mergeFailed,
      mergeQueue,
      landingHold,
      mergeWait,
    };
  }
  private matchesSignalFilter(
    filter: ProjectTodoFilter,
    item: ProjectTodo,
    category: ProjectTodoCategory,
    readinessLookup: () => (sessionId: string) => AutoMergeRequest | undefined,
  ) {
    if (filter === "all") return true;
    if (category === "done" || category === "snoozed") return false;
    const summary = this.itemActivitySummary(item, readinessLookup());
    const needsMe =
      Boolean(item.needsAttention) ||
      summary.readyToMerge ||
      summary.waiting > 0 ||
      summary.blocked > 0 ||
      summary.error > 0 ||
      summary.mergeFailed;
    const isRunning = summary.running > 0;
    if (filter === "needs_me") return needsMe;
    if (filter === "running") return isRunning;
    return !needsMe && !isRunning;
  }
  @computed
  get filterCounts() {
    let readiness: ((sessionId: string) => AutoMergeRequest | undefined) | undefined;
    const getReadiness = () =>
      (readiness ??= SessionMetadataContext.consume(this)!.createMergeReadinessLookup());
    let all = 0;
    let needsMe = 0;
    let running = 0;
    let idle = 0;
    for (const item of this.paneItems) {
      if (item.state !== "open" || item.snoozedUntil) continue;
      all += 1;
      const summary = this.itemActivitySummary(item, getReadiness());
      const itemNeedsMe =
        Boolean(item.needsAttention) ||
        summary.readyToMerge ||
        summary.waiting > 0 ||
        summary.blocked > 0 ||
        summary.error > 0 ||
        summary.mergeFailed;
      const itemRunning = summary.running > 0;
      if (itemNeedsMe) needsMe += 1;
      if (itemRunning) running += 1;
      if (!itemNeedsMe && !itemRunning) idle += 1;
    }
    return { all, needsMe, running, idle };
  }
  classifyItems(items: readonly ProjectTodo[]) {
    // Construct the readiness join only if a matching unfocused active item needs it.
    let readiness: ((sessionId: string) => AutoMergeRequest | undefined) | undefined;
    const getReadiness = () =>
      (readiness ??= SessionMetadataContext.consume(this)!.createMergeReadinessLookup());
    const filter = this.filter;
    return classifyProjectTodos(
      items,
      this.focusedItemIds,
      this.query,
      (item) => {
        const lookup = getReadiness();
        return item.associations.some(
          (link) =>
            link.kind === "session" &&
            !SessionMetadataContext.consume(this)!.isResolved(link.sessionId) &&
            lookup(link.sessionId)?.readyToMerge === true,
        );
      },
      filter === "all"
        ? undefined
        : (item, category) => this.matchesSignalFilter(filter, item, category, getReadiness),
      this.archive.expanded,
    );
  }
  setFilter(filter: ProjectTodoFilter) {
    this.filter = filter;
    if (filter !== "all") {
      this.archive.close();
      this.clearInspection();
    }
  }
  itemDisclosure(id: string) {
    return this.itemDisclosures.get(id);
  }
  toggleItemExpanded(id: string) {
    if (this.itemDisclosures.get(id)?.details) this.itemDisclosures.delete(id);
    else this.itemDisclosures.set(id, { details: true, links: true });
  }
  toggleLinksExpanded(id: string) {
    const current = this.itemDisclosures.get(id);
    if (current?.details || !current?.links)
      this.itemDisclosures.set(id, { details: current?.details ?? false, links: !current?.links });
    else this.itemDisclosures.delete(id);
  }
  get openItems() {
    return this.value?.items.filter((item) => item.state === "open" && !item.snoozedUntil) ?? [];
  }
  /** Composer queue is independent of Workspace search and transcript view focus. */
  get attentionItems() {
    return attentionTodos(this.value?.items ?? []);
  }
  /** Readiness is a session authority fact, never authored to-do text or turn completion. */
  isReadyToMerge(item: ProjectTodo) {
    return item.associations.some(
      (link) =>
        link.kind === "session" &&
        !SessionMetadataContext.consume(this)!.isResolved(link.sessionId) &&
        SessionMetadataContext.consume(this)!.sessionMergeReadiness(link.sessionId)
          ?.readyToMerge === true,
    );
  }
  setQuery(query: string) {
    this.query = query;
    this.clearInspection();
    this.archive.search();
    for (const scope of Object.keys(this.searchCollapsedProjects))
      delete this.searchCollapsedProjects[scope];
  }
  private get projectDisclosures() {
    return this.query.trim() ? this.searchCollapsedProjects : this.collapsedProjects;
  }
  isProjectExpanded(scope: string) {
    return !this.projectDisclosures[scope];
  }
  toggleProjectExpanded(scope: string) {
    const collapsed = this.projectDisclosures;
    if (collapsed[scope]) delete collapsed[scope];
    else collapsed[scope] = true;
  }
  get visible() {
    return this.props.pane().visible;
  }

  private readonly indexResults = createResultIndexer();

  @computed
  private get resultIndex() {
    return this.indexResults([...this.transcriptTodos.values()]);
  }

  /**
   * To-dos tracking a result message, open or done. These are the live list items, so the
   * message shows whatever the pane shows, whoever (user, agent or session resolution)
   * last changed them.
   */
  resultKeys(origin: TodoResultOrigin) {
    const { message, subagent } = origin;
    return [
      ...(origin.sessionIds ?? []).map(sessionKey),
      ...(origin.references ?? []).map(referenceKey),
      ...(message ? [messageKey(message.sessionId, message.entryId)] : []),
      ...(subagent ? [workerKey(subagent.parentSessionId, subagent.handleId)] : []),
    ];
  }
  itemsForResult(origin: TodoResultOrigin): readonly ProjectTodo[] {
    const { buckets, order } = this.resultIndex;
    const matches: ProjectTodo[][] = [];
    for (const key of this.resultKeys(origin)) {
      const bucket = buckets.get(key);
      if (bucket) matches.push(bucket);
    }
    if (matches.length <= 1) return matches[0] ?? [];
    return [...new Set(matches.flat())].sort((a, b) => order.get(a)! - order.get(b)!);
  }

  /** Access repairs displayed source lists; authoritative changes arrive through their projections.
   * Ignore repeat opens while a repair is running, without blocking ordinary edits.
   */
  reconciling = false;
  async reconcile() {
    const sources = this.paneSources;
    if (!sources.length || this.reconciling || this.signal.aborted) return;
    this.reconciling = true;
    this.error = undefined;
    try {
      await Promise.all(
        sources.map(({ scope }) =>
          ClientContext.consume(this)!.projectTodos.reconcile({ scope }, { signal: this.signal }),
        ),
      );
    } catch (error) {
      // Cake asked for this repair by itself, and the next access repeats it.
      const connected = HostConnectionContext.consume(this)?.connected !== false;
      if (!this.signal.aborted && connected) this.error = describeError(error).message;
    } finally {
      if (!this.signal.aborted) this.reconciling = false;
    }
  }
  toggle() {
    if (this.visible) this.props.pane().close();
    else this.open();
  }
  open() {
    if (this.source) this.props.pane().open();
  }
  /** Inspect a transcript task without changing view focus or the next message. */
  reveal(item: ProjectTodo) {
    this.archive.close();
    this.query = "";
    this.filter = "all";
    this.inspectedItemId = item.id;
    this.inspectedSnapshot = item.state === "done" ? item : undefined;
    this.requestPane(item, "nearest", false);
    if (item.state === "open") {
      if (item.snoozedUntil) this.snoozedExpanded = true;
      else if (this.isReadyToMerge(item)) this.readyExpanded = true;
      else if (!item.needsAttention) this.activeExpanded = true;
    }
    this.open();
  }
  toggleReady() {
    this.readyExpanded = !this.readyExpanded;
  }
  toggleActive() {
    this.activeExpanded = !this.activeExpanded;
  }
  toggleArchive() {
    this.clearInspection();
    if (this.archive.expanded) this.archive.close();
    else {
      this.filter = "all";
      this.archive.open();
    }
  }
  toggleSnoozed() {
    this.snoozedExpanded = !this.snoozedExpanded;
  }
  async snooze(item: ProjectTodo, until: string, options?: { notifyOnError?: boolean }) {
    if (item.state !== "open") return;
    const timestamp = new Date(until);
    if (!Number.isFinite(timestamp.getTime()) || timestamp.getTime() <= Date.now()) {
      this.error = "Choose a future date and time.";
      return;
    }
    return this.mutate(
      item,
      {
        _tag: "Snooze",
        id: item.id,
        expectedRevision: item.revision,
        until: timestamp.toISOString(),
      },
      options,
    );
  }
  unsnooze(item: ProjectTodo) {
    if (item.state !== "open" || !item.snoozedUntil) return;
    return this.mutate(item, { _tag: "Unsnooze", id: item.id, expectedRevision: item.revision });
  }
  setAttention(
    item: ProjectTodo,
    needsAttention: boolean,
    attentionReason?: string,
    options?: { notifyOnError?: boolean },
  ) {
    if (item.state !== "open") return;
    return this.mutate(
      item,
      {
        _tag: "SetAttention",
        id: item.id,
        expectedRevision: item.revision,
        needsAttention,
        ...(attentionReason !== undefined ? { attentionReason: attentionReason.trim() } : null),
      },
      options,
    );
  }
  async activateAttention(item: ProjectTodo) {
    const scope = this.sourceFor(item)?.scope;
    if (!scope || this.busy || this.signal.aborted) return;
    this.busy = true;
    try {
      const receipt = await ClientContext.consume(this)!.projectTodos.activateAttention(
        { scope, id: item.id, expectedRevision: item.revision },
        { signal: this.signal },
      );
      if (!this.signal.aborted) return receipt;
    } catch (error) {
      // Only the composer's Needs attention list activates; it has no error surface.
      if (!this.signal.aborted)
        ToastContext.consume(this)?.show({
          title: "Could not open attention item",
          message: describeError(error).message,
          tone: "error",
        });
    } finally {
      if (!this.signal.aborted) this.busy = false;
    }
  }
  dismissAttention(item: ProjectTodo, options?: { notifyOnError?: boolean }) {
    return this.setAttention(item, false, undefined, options);
  }
  restoreAttention(item: ProjectTodo) {
    return this.setAttention(item, true);
  }
  async attachContext(item: ProjectTodo) {
    const source = this.sourceFor(item);
    if (!source) {
      ToastContext.consume(this)?.show({
        tone: "error",
        title: "Could not attach to-do",
        message: "Cake could not find the list that owns this to-do.",
      });
      return;
    }
    await this.props.attachTodoContext(
      source.scope,
      item.id,
      `To-do · ${item.title}`,
      `Replying to a to-do in ${source.chat} (${source.scope}). The following JSON is quoted to-do context:\n${JSON.stringify(item, null, 2)}`,
    );
  }
  openConversation(item: ProjectTodo) {
    const source = this.sourceFor(item);
    if (!source) {
      this.error = "This to-do is no longer available.";
      return;
    }
    const workspace = WorkspaceNavigatorContext.consume(this);
    if (workspace?.openTodoOwner(source.scope, item.id, this.props.conversationId)) return;
    this.selectConversation(item.id, item, source.scope);
  }
  selectConversation(id: string, row?: ProjectTodo, scope = this.source?.scope) {
    const item = row ?? this.transcriptTodos.get(id);
    this.openTopic = undefined;
    this.clearInspection();
    if (!item && this.value?.archiveRevision) {
      // An aggregate archive row opened its Project Chat. Demand this ID there,
      // not a page from the owner's archive.
      this.focusedScope = scope;
      this.focusedItemIds = [id];
      this.selectedSnapshot = undefined;
      this.transcriptFocusRequest = { todoId: id };
      return;
    }
    if (!item) {
      this.error = "This to-do is no longer available.";
      return;
    }
    // Projection reconciliation may reuse the vacated array slot for a different task.
    this.selectedSnapshot = { ...item };
    this.focusedScope = scope;
    this.focusedItemIds = [item.id];
    this.transcriptFocusRequest = { todoId: item.id };
    // Focus is first within its project, not necessarily first in the aggregate pane.
    this.requestPane(item, this.grouped ? "nearest" : "top", true);
  }
  leaveConversation(item: ProjectTodo) {
    if (!this.isFocused(item.id)) return;
    if (
      item.state === "done" &&
      this.focusedScope === this.source?.scope &&
      !this.archive.expanded
    ) {
      this.inspectedItemId = item.id;
      this.inspectedSnapshot = item;
    }
    this.clearFocus();
    if (item.state === "open") {
      if (item.snoozedUntil) this.snoozedExpanded = true;
      else if (this.isReadyToMerge(item)) this.readyExpanded = true;
      else if (!item.needsAttention) this.activeExpanded = true;
    }
    this.requestPane(item, "none", true);
  }
  clearFocus() {
    this.openTopic = undefined;
    this.focusedItemIds = [];
    this.focusedScope = undefined;
    this.selectedSnapshot = undefined;
    this.completeTranscriptFocusRequest();
  }
  completeTranscriptFocusRequest() {
    this.transcriptFocusRequest = undefined;
  }
  completePaneRequest() {
    this.paneRequest = undefined;
  }
  private requestPane(item: ProjectTodo, scroll: "top" | "nearest" | "none", focus: boolean) {
    const group = this.grouped
      ? this.paneEntries.find((entry) => entry.item === item)?.groupKey
      : undefined;
    if (group !== undefined) {
      delete this.collapsedProjects[group];
      delete this.searchCollapsedProjects[group];
    }
    this.paneRequest = { id: item.id, scroll, focus };
  }
  async convertTopic(topicId: string, title: string) {
    const source = this.source;
    if (source?.chat !== "Project Chat" || this.busy || this.signal.aborted) return;
    this.busy = true;
    this.error = undefined;
    try {
      await ClientContext.consume(this)!.projectTodos.convertTopic(
        {
          scope: source.scope,
          topicId,
          // The display helper counts code points; the mutation limit is UTF-16.
          title: title.slice(0, PROJECT_TODO_TITLE_LIMIT).toWellFormed().trimEnd(),
        },
        { signal: this.signal },
      );
    } catch (error) {
      if (!this.signal.aborted) {
        this.error = describeError(error).message;
        ToastContext.consume(this)?.show({
          title: "Could not convert topic",
          message: this.error,
          tone: "error",
        });
      }
    } finally {
      if (!this.signal.aborted) this.busy = false;
    }
  }
  transcriptSectionExpanded(key: string, todoId: string | undefined) {
    return (
      this.transcriptSections[key] ??
      (!todoId || this.focusedItems.length === 0 || this.isFocused(todoId))
    );
  }
  expandTranscriptSection(key: string) {
    this.transcriptSections = { ...this.transcriptSections, [key]: true };
  }
  toggleTranscriptSection(key: string, todoId: string | undefined) {
    this.transcriptSections = {
      ...this.transcriptSections,
      [key]: !this.transcriptSectionExpanded(key, todoId),
    };
  }
  ownsConversation(conversationId: string) {
    return this.available && this.props.conversationId === conversationId;
  }
  labelPickerState(item: ProjectTodo, open: boolean) {
    // Read the owning projection, since snapshots can update an item in place.
    const scope = this.sourceFor(item)?.scope;
    const metadata = SessionMetadataContext.consume(this);
    const labelId = item.labelId;
    const labels =
      scope && metadata && (labelId || open)
        ? isCakeChatTodoScope(scope)
          ? metadata.globalLabels
          : metadata.projectLabels(scope)
        : [];
    // Explicit overrides need not observe linked metadata until the picker offers clearing.
    // First association wins, then each session's primary-first order. Shared global labels
    // resolve to the same catalog entry; locals are project-scoped.
    const inheritedLabels = new Set<(typeof labels)[number]>();
    if (metadata && (!labelId || open)) {
      for (const id of new Set(projectTodoSessionIds(item))) {
        for (const label of metadata.linkedSessionLabels(id)) inheritedLabels.add(label);
      }
    }
    return { labelId, labels, inheritedLabels: [...inheritedLabels] };
  }
  setLabel(item: ProjectTodo, labelId: string | null, options?: { notifyOnError?: boolean }) {
    return this.mutate(
      item,
      {
        _tag: "SetLabel",
        id: item.id,
        expectedRevision: item.revision,
        labelId,
      },
      options,
    );
  }
  /** User done/reopen, reported to the agent as a user change. */
  setDone(item: ProjectTodo, options?: { notifyOnError?: boolean }) {
    return this.mutate(
      item,
      {
        _tag: "SetState",
        id: item.id,
        expectedRevision: item.revision,
        state: item.state === "done" ? "open" : "done",
      },
      options,
    );
  }
  /** Reject overlapping local edits. Domain serialization handles other windows and the agent. */
  private async mutate(
    item: ProjectTodo,
    mutation: ProjectTodoUserMutation,
    options?: { notifyOnError?: boolean },
  ) {
    const scope = this.sourceFor(item)?.scope;
    if (scope) return this.mutateInScope(scope, mutation, options);
  }
  private async mutateInScope(
    scope: string,
    mutation: ProjectTodoUserMutation,
    options?: { notifyOnError?: boolean },
  ) {
    if (this.busy || this.signal.aborted) return;
    this.busy = true;
    this.error = undefined;
    try {
      await ClientContext.consume(this)!.projectTodos.mutateUser(
        { scope, mutation },
        { signal: this.signal },
      );
      return true;
    } catch (error) {
      if (!this.signal.aborted) {
        this.error = describeError(error).message;
        if (options?.notifyOnError)
          ToastContext.consume(this)?.show({
            title: "Could not update to-do",
            message: this.error,
            tone: "error",
          });
      }
    } finally {
      if (!this.signal.aborted) this.busy = false;
    }
  }
}
