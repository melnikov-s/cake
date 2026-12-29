import {
  untracked,
  Store,
  computed,
  observable,
  snapshot,
  type ReadonlySignal,
} from "r-state-tree";
import { subagentTitle } from "../lib/subagent-title";
import { isActiveSessionActivity } from "../lib/session-activity";
import type { RootProjection } from "../models/RootProjection";
import { conversationOwnedNavigation } from "../lib/conversation-owned-navigation";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";
import type { SessionMetadataStore } from "./SessionMetadataStore";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import type { SidebarSessionListStore } from "./SidebarSessionListStore";
import {
  classifyActiveFamilies,
  sessionKind,
  sessionKinds,
  type SessionKind,
} from "../lib/session-kind";
import type { ReviewThread } from "../models/ReviewThread";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import type { DiscussionThreadMetadata } from "../../contracts/discussion-sessions/discussion-session-data";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import {
  buildConversationNavigationTree,
  conversationNavigationKey,
  matchingConversationNavigationKeys,
  conversationNavigationTargetKey,
  type ConversationNavigationNode,
  type ConversationNavigationTarget,
  type ConversationNavigationMetadataTarget,
  type ConversationNavigationTree,
  type ConversationNavigationEntry,
} from "../lib/conversation-navigation-tree";

/** Owns Sessions disclosure/search and selection reveal, not conversation/runtime state. */
export class ConversationNavigatorStore extends Store<{
  projection: RootProjection;
  catalog: SessionCatalogStore;
  registry: SessionRegistryStore;
  sessionList: SidebarSessionListStore;
  metadata: SessionMetadataStore;
  selected(): ConversationNavigationTarget | undefined;
  /** The project whose merge queue covers its Project Chat. */
  mergeQueueShown?(): string | undefined;
  interact(target: ConversationNavigationTarget): void;
  open(target: ConversationNavigationTarget): void | Promise<void>;
}> {
  @snapshot private readonly collapsed: Record<string, boolean> = observable({});
  @snapshot private readonly mySessionsCollapsed: Record<string, boolean> = observable({});
  private readonly queries: Record<string, string> = observable({});
  private readonly searchCollapsed: Record<string, boolean> = observable({});
  private readonly mySessionsSearchCollapsed: Record<string, boolean> = observable({});
  private readonly trees = observable(
    new Map<string, ReadonlySignal<ConversationNavigationTree>>(),
  );
  private readonly lineages = observable(
    new Map<string, ReadonlySignal<readonly ConversationNavigationEntry[]>>(),
  );
  private readonly metadataScopes = observable(
    new Map<string, ReadonlySignal<readonly ConversationNavigationMetadataTarget[]>>(),
  );
  /** Per node/owner working state, so a heading re-reads cached descendants instead of rescanning them. */
  readonly #workingNodes = new WeakMap<ConversationNavigationNode, ReadonlySignal<boolean>>();
  readonly #mySessionsWorkingNodes = new WeakMap<
    ConversationNavigationNode,
    ReadonlySignal<boolean>
  >();
  readonly #ownedWorking = new Map<string, ReadonlySignal<boolean>>();
  readonly #sidecarTargets = new WeakMap<
    DiscussionCatalog,
    ReadonlySignal<readonly ConversationNavigationMetadataTarget[]>
  >();
  error: string | undefined;

  constructor(props: ConversationNavigatorStore["props"]) {
    super(props);
    let previousOwner: string | undefined;
    let selectedResolution: boolean | undefined;
    this.effect(() => {
      const keys = this.selectedAncestorKeys;
      const group = this.selectedSessionGroup;
      const projectPath = this.selectedProjectPath;
      const owner = this.selectedOwnerId;
      const session = this.selectedSession;
      if (owner !== previousOwner) selectedResolution = undefined;
      // Reveal an explicitly selected archive, not a live session briefly marked
      // resolved before retirement moves selection back to its Project Chat.
      const archive =
        selectedResolution === undefined && session?.resolved ? session.projectPath : undefined;
      previousOwner = owner;
      selectedResolution ??= session?.resolved;
      untracked(() => this.revealSelection(keys, group, projectPath, archive));
    });
  }

  tree(projectPath: string | undefined, resolved = false): ConversationNavigationTree {
    if (projectPath !== undefined) return this.scopeTree(projectPath, resolved);
    return this.cachedTree(`all:${resolved}`, () => {
      const trees = this.projectPaths.map((path) => this.scopeTree(path, resolved));
      return {
        roots: trees.flatMap((tree) => tree.roots),
        byKey: new Map(trees.flatMap((tree) => [...tree.byKey])),
        total: trees.reduce((sum, tree) => sum + tree.total, 0),
        running: trees.reduce((sum, tree) => sum + tree.running, 0),
        unread: trees.reduce((sum, tree) => sum + tree.unread, 0),
      };
    });
  }

  private cachedTree(key: string, build: () => ConversationNavigationTree) {
    let tree = untracked(() => this.trees.get(key));
    if (!tree) {
      tree = computed(build);
      this.trees.set(key, tree);
    }
    return tree.value;
  }

  @computed
  private get projectPaths() {
    return ProjectCatalogContext.consume(this)!.orderedProjectPaths;
  }

  private viewScopes(projectPath: string | undefined, mine: boolean): readonly string[] {
    if (mine || projectPath === undefined) return this.projectPaths;
    return this.projectPaths.includes(projectPath) ? [projectPath] : [];
  }

  private scopeTree(
    projectPath: string,
    resolved: boolean,
    mine = false,
  ): ConversationNavigationTree {
    return this.cachedTree(`${resolved}:${this.scopeKey(projectPath, mine)}`, () => {
      const model = this.props.projection;
      const list = this.props.sessionList;
      const sessions = list.projectSessions(projectPath, resolved);
      return buildConversationNavigationTree({
        projectPath,
        projectName: this.projectName(projectPath),
        sessions: mine
          ? sessions.filter(({ sessionId }) => list.sessionKindForDisplay(sessionId) === "user")
          : sessions,
        resolved,
        isUserSession: (id) => this.props.catalog.isUserSession(id),
        // My Sessions shows family edges only, never grouping under Project Chat.
        cakeChats: mine ? [] : model.cakeChatCatalog.sessions,
        conversations: [
          ...model.projectConversations,
          ...model.cakeChatConversations,
          ...model.discussionConversations,
        ],
      });
    });
  }

  /** The header menu reads only this conversation's direct ownership catalogs. */
  ownedConversations(sessionId: string) {
    return conversationOwnedNavigation(
      sessionId,
      this.discussionCatalogsBySession.get(sessionId),
      this.subagentsByOwner.get(sessionId),
      (id) => this.props.projection.findDiscussionConversation(id),
    );
  }

  /**
   * Work is recursive and independent of disclosure; unread and outcomes stay with their owner.
   * Cached per node: a Project Chat heading over every Session must not rescan them all per render.
   */
  effectiveWorking(node: ConversationNavigationNode, mine = false): boolean {
    const cache = mine ? this.#mySessionsWorkingNodes : this.#workingNodes;
    let working = cache.get(node);
    if (!working) {
      working = computed(() => {
        // Read every child: short-circuiting would release later children's caches.
        const children = node.children.map((child) => this.effectiveWorking(child, mine));
        return (
          node.running ||
          isActiveSessionActivity(node.activity) ||
          children.includes(true) ||
          (mine &&
            isActiveSessionActivity(this.props.metadata.sessionActivity(node.target.sessionId))) ||
          this.homeProjectRunning(node) ||
          (node.target.kind !== "subagent" && this.ownedWorking(node.target.sessionId))
        );
      });
      cache.set(node, working);
    }
    return working.value;
  }

  private ownedWorking(sessionId: string): boolean {
    let working = this.#ownedWorking.get(sessionId);
    if (!working) {
      working = computed(
        () =>
          this.sessionWorking(sessionId) ||
          this.ownedConversations(sessionId).some((child) => this.effectiveWorking(child)),
      );
      this.#ownedWorking.set(sessionId, working);
    }
    return working.value;
  }

  /** Metadata follows the visible list scope and discovered sidecars, never transcript demand. */
  metadataTargets(
    projectPath?: string,
    mine = false,
  ): readonly ConversationNavigationMetadataTarget[] {
    const scopePath = mine ? undefined : projectPath;
    const key = this.scopeKey(scopePath, mine);
    let scope = untracked(() => this.metadataScopes.get(key));
    if (!scope) {
      const signature = computed(() => JSON.stringify(this.buildMetadataTargets(scopePath, mine)));
      scope = computed(() => {
        // SAFETY: the signature serializes only the typed metadata targets built above.
        return JSON.parse(signature.value) as readonly ConversationNavigationMetadataTarget[];
      });
      this.metadataScopes.set(key, scope);
    }
    return scope.value;
  }

  private buildMetadataTargets(projectPath: string | undefined, mine: boolean) {
    const projection = this.props.projection;
    const list = this.props.sessionList;
    const targets = new Map<string, ConversationNavigationMetadataTarget>();
    if (projectPath === undefined && !mine)
      targets.set(CAKE_CHAT_SESSION_ID, {
        sessionId: CAKE_CHAT_SESSION_ID,
        workingDirectory: "",
        kind: "cake-chat",
      });
    for (const path of this.viewScopes(projectPath, mine)) {
      const homeId = projection.cakeChatCatalog.sessions.find(
        (session) => session.projectPath === path,
      )?.sessionId;
      if (homeId && !mine)
        targets.set(homeId, {
          sessionId: homeId,
          workingDirectory: path,
          kind: "cake-chat",
        });
      for (const session of this.props.catalog.projectSessions(path)) {
        if (
          mine
            ? session.resolved || list.sessionKindForDisplay(session.sessionId) !== "user"
            : session.resolved && !list.isArchiveExpanded(path)
        )
          continue;
        targets.set(session.sessionId, {
          sessionId: session.sessionId,
          workingDirectory: session.workingDirectory,
          kind: "project-session",
        });
      }
    }
    let discovered = true;
    while (discovered) {
      discovered = false;
      for (const catalog of projection.discussionCatalogs) {
        if (!targets.has(catalog.sessionId)) continue;
        for (const sidecar of this.sidecarTargets(catalog)) {
          if (targets.has(sidecar.sessionId)) continue;
          targets.set(sidecar.sessionId, sidecar);
          discovered = true;
        }
      }
    }
    return [...targets.values()];
  }

  /**
   * One catalog's sidecar owners. Each Session's metadata arrival rederives only its own
   * catalog; the scope's targets rebuild only when an actual sidecar appears or disappears.
   */
  private sidecarTargets(
    catalog: DiscussionCatalog,
  ): readonly ConversationNavigationMetadataTarget[] {
    let targets = this.#sidecarTargets.get(catalog);
    if (!targets) {
      const signature = computed(() =>
        JSON.stringify(
          (catalog.metadataLoaded ? catalog.metadata : catalog.threads).flatMap((thread) =>
            thread.status === "open" && thread.sidecarSessionId
              ? [
                  {
                    sessionId: thread.sidecarSessionId,
                    workingDirectory: thread.workingDirectory,
                    kind: "side-chat",
                  },
                ]
              : [],
          ),
        ),
      );
      targets = computed(() => {
        // SAFETY: the signature serializes only the typed sidecar targets built above.
        return JSON.parse(signature.value) as readonly ConversationNavigationMetadataTarget[];
      });
      this.#sidecarTargets.set(catalog, targets);
    }
    return targets.value;
  }

  /** The backend's definition of work, which also covers projects and sessions not open here. */
  projectRunning(projectPath: string) {
    return this.props.projection.projects.runningProjectPaths.includes(projectPath);
  }

  /** The session works, or one of its subagents or side chats does. */
  sessionWorking(sessionId: string) {
    return this.props.projection.projects.workingSessionIds.includes(sessionId);
  }

  private homeProjectRunning(node: ConversationNavigationNode) {
    const path = node.relationship === "home" ? this.projectHomePaths.get(node.key) : undefined;
    return path !== undefined && this.projectRunning(path);
  }

  projectUnread(projectPath: string) {
    const catalog = this.props.catalog;
    return catalog.visibleBackgroundSessions.some(
      (session) =>
        session.projectPath === projectPath &&
        !session.resolved &&
        session.unread &&
        catalog.isUserSession(session.sessionId),
    );
  }

  @computed
  private get liveProjectSessionIds() {
    return new Set(
      this.props.projection.projectConversations
        .slice()
        .filter(({ streaming, activeTurnIds }) => streaming || activeTurnIds.length > 0)
        .map(({ sessionId }) => sessionId),
    );
  }

  /** Every My Sessions family, before catalog demand, search, or pagination. */
  @computed
  get mySessionsTotal() {
    const catalog = this.props.catalog;
    const projects = new Set(this.projectPaths);
    const sessions = catalog.visibleBackgroundSessions.filter((session) => {
      if (
        !projects.has(session.projectPath) ||
        session.resolved ||
        catalog.hasSuccessor(session.sessionId)
      )
        return false;
      // A turn can be running before there is a row, unless a pending submission
      // (or an already listed summary) represents it in the catalog.
      if ("awaitingTranscript" in session && session.awaitingTranscript)
        return catalog.find(session.sessionId)?.resolved === false;
      return true;
    });
    let total = 0;
    for (const group of Map.groupBy(sessions, (session) => session.projectPath).values())
      total += classifyActiveFamilies(group).userFamilyCount;
    return total;
  }

  /** Project Sessions tab summaries do not demand the tree or list details. */
  summaryCounts(projectPath?: string) {
    const model = this.props.projection;
    const projects = new Set(this.viewScopes(projectPath, false));
    const sessions = this.props.catalog.visibleBackgroundSessions.filter(
      (session) => projects.has(session.projectPath) && !session.resolved,
    );
    const chats = model.cakeChatCatalog.sessions.filter(
      (chat) =>
        chat.sessionId !== CAKE_CHAT_SESSION_ID &&
        !chat.resolved &&
        chat.projectPath !== undefined &&
        projects.has(chat.projectPath),
    );
    const live = this.liveProjectSessionIds;
    return {
      total: sessions.length + chats.length,
      running: sessions.filter((session) => session.running || live.has(session.sessionId)).length,
      unread: sessions.filter(
        (session) => session.unread && this.props.catalog.isUserSession(session.sessionId),
      ).length,
    };
  }

  get selectedHandoff() {
    return this.selectedSession?.handoff;
  }

  get selectedKey(): string | undefined {
    // Then the queue's own row is the current one.
    if (this.props.mergeQueueShown?.() !== undefined) return undefined;
    const target = this.props.selected();
    return target ? conversationNavigationTargetKey(target) : undefined;
  }

  lineageForTarget(target: ConversationNavigationTarget): readonly ConversationNavigationEntry[] {
    const key = conversationNavigationTargetKey(target);
    let lineage = untracked(() => this.lineages.get(key));
    if (!lineage) {
      // Stable scalar equality keeps activity-only metadata replacements from
      // notifying ownership/title consumers, without writes during derivation.
      const signature = computed(() => JSON.stringify(this.buildLineage(target)));
      lineage = computed(() => {
        // SAFETY: the signature serializes only the typed lineage entries built above.
        return JSON.parse(signature.value) as readonly ConversationNavigationEntry[];
      });
      this.lineages.set(key, lineage);
    }
    return lineage.value;
  }

  lineageFor(sessionId: string): readonly ConversationNavigationEntry[] {
    const selected = this.props.selected();
    const lineage = selected ? this.lineageForTarget(selected) : [];
    const key = conversationNavigationKey(sessionId);
    return lineage.some((node) => node.key === key)
      ? lineage
      : this.lineageForTarget({ kind: "project-session", sessionId });
  }

  /** Index ownership only; reading titles must never subscribe to other conversations' activity. */
  @computed
  private get discussionsBySidecar() {
    const records = new Map<string, ReviewThread | DiscussionThreadMetadata>();
    for (const catalog of this.props.projection.discussionCatalogs)
      for (const thread of catalog.metadataLoaded ? catalog.metadata : catalog.threads)
        if (thread.status === "open" && thread.sidecarSessionId)
          records.set(thread.sidecarSessionId, thread);
    return records;
  }

  @computed
  private get discussionCatalogsBySession() {
    return new Map(
      this.props.projection.discussionCatalogs.map((catalog) => [catalog.sessionId, catalog]),
    );
  }

  @computed
  private get subagentsByOwner() {
    return new Map(
      this.props.projection.subagentCatalogs.map((catalog) => [catalog.sessionId, catalog]),
    );
  }

  private buildLineage(
    target: ConversationNavigationTarget,
  ): readonly ConversationNavigationEntry[] {
    if (target.kind === "subagent") {
      const catalog = this.subagentsByOwner.get(target.sessionId);
      const worker = catalog?.metadata.find((worker) => worker.handleId === target.handleId);
      if (!worker) return [];
      const parent = this.sessionLineage(target.sessionId);
      return parent.length
        ? [
            ...parent,
            {
              key: conversationNavigationTargetKey(target),
              title: subagentTitle(worker),
              relationship: "subagent",
              target,
            },
          ]
        : [];
    }
    return this.sessionLineage(target.sessionId);
  }

  /** Presentation ownership includes staged identities, without adding them to Sessions. */
  projectPathForSession(sessionId: string): string | undefined {
    const catalogPath = this.props.catalog.backgroundSession(sessionId)?.projectPath;
    if (catalogPath) return catalogPath;
    const chat = this.props.projection.cakeChatCatalog.sessions.find(
      (chat) => chat.sessionId === sessionId,
    );
    if (chat) return chat.projectPath;
    const registry = this.props.registry;
    const directory = registry.findTarget(sessionId)?.workspacePath;
    return directory ? this.props.catalog.projectPathFor(directory) : undefined;
  }

  private sessionLineage(sessionId: string): readonly ConversationNavigationEntry[] {
    const projection = this.props.projection;
    const session = this.props.catalog.find(sessionId);
    if (session) {
      const parentId = session.familyParentSessionId;
      const familyChild = Boolean(parentId && parentId !== sessionId);
      const parent = familyChild ? this.props.catalog.find(parentId!) : undefined;
      const ancestors =
        parent && parent.projectPath === session.projectPath
          ? this.sessionLineage(parent.sessionId)
          : this.homeLineage(session.projectPath);
      return [
        ...ancestors,
        {
          key: conversationNavigationKey(sessionId),
          title: session.title || "Session",
          relationship: familyChild ? "family-child" : "grouped",
          target: { kind: "project-session", sessionId },
        },
      ];
    }
    const home = projection.cakeChatCatalog.sessions.find((chat) => chat.sessionId === sessionId);
    if (home || sessionId === CAKE_CHAT_SESSION_ID) return this.homeLineage(home?.projectPath);
    const pending = this.props.registry.pendingSessions;
    const title =
      pending.focusTitle(sessionId) ??
      (pending.isStaged(sessionId) ? pending.conversation(sessionId)?.title : undefined);
    if (title) {
      const projectPath = this.projectPathForSession(sessionId);
      if (projectPath)
        return [
          ...this.homeLineage(projectPath),
          {
            key: conversationNavigationKey(sessionId),
            title,
            relationship: "grouped",
            target: { kind: "project-session", sessionId },
          },
        ];
    }
    const thread = this.discussionsBySidecar.get(sessionId);
    if (!thread) return [];
    const parent = this.sessionLineage(thread.parentSessionId);
    return parent.length
      ? [
          ...parent,
          {
            key: conversationNavigationKey(sessionId),
            title:
              thread.title ||
              ("anchor" in thread
                ? thread.anchor.selectedText ||
                  thread.textParts.find((part) => part.role === "user")?.text
                : undefined) ||
              "Side chat",
            relationship: "side-chat",
            target: {
              kind: "side-chat",
              sessionId,
              parentSessionId: thread.parentSessionId,
              threadId: thread.id,
            },
          },
        ]
      : [];
  }

  private projectName(projectPath: string) {
    return (
      this.props.projection.projects.find(projectPath)?.name ??
      projectPath.replace(/\/+$/, "").split("/").at(-1) ??
      projectPath
    );
  }

  private homeLineage(projectPath: string | undefined): readonly ConversationNavigationEntry[] {
    const homeId =
      projectPath === undefined
        ? CAKE_CHAT_SESSION_ID
        : this.props.projection.cakeChatCatalog.sessions.find(
            (chat) => chat.projectPath === projectPath,
          )?.sessionId;
    return homeId
      ? [
          {
            key: conversationNavigationKey(homeId),
            title: projectPath === undefined ? "Cake Chat" : this.projectName(projectPath),
            relationship: "home",
            target: { kind: "cake-chat", sessionId: homeId },
          },
        ]
      : [];
  }

  @computed
  private get selectedAncestorKeys() {
    const target = this.props.selected();
    return target
      ? this.lineageForTarget(target)
          .map((node) => node.key)
          .join("\n")
      : "";
  }

  private get selectedOwnerId() {
    const target = this.props.selected();
    if (!target) return undefined;
    return (
      this.lineageForTarget(target).findLast(
        ({ target }) => target.kind === "project-session" || target.kind === "cake-chat",
      )?.target.sessionId ??
      (target.kind === "side-chat" ? target.parentSessionId : target.sessionId)
    );
  }

  @computed
  private get selectedProjectPath() {
    const id = this.selectedOwnerId;
    return id && id !== CAKE_CHAT_SESSION_ID ? this.projectPathForSession(id) : undefined;
  }

  private get selectedSession() {
    const id = this.selectedOwnerId;
    return id ? this.props.catalog.find(id) : undefined;
  }

  @computed
  private get selectedSessionGroup() {
    const session = this.selectedSession;
    if (!session || session.resolved) return undefined;
    return this.kindKey(
      session.projectPath,
      this.props.sessionList.sessionKindForDisplay(session.sessionId),
    );
  }

  private revealSelection(
    ancestorKeys: string,
    group: string | undefined,
    projectPath: string | undefined,
    archive: string | undefined,
  ) {
    const keys = ancestorKeys.split("\n");
    if (projectPath) keys.push(this.projectHeadingKey(projectPath));
    for (const key of keys) {
      // Reveal selection in the project list without changing normal My Sessions disclosure.
      if (this.collapsed[key] === true) delete this.collapsed[key];
      delete this.searchCollapsed[key];
      delete this.mySessionsSearchCollapsed[key];
    }
    if (group) {
      delete this.searchCollapsed[group];
      const session = this.selectedSession!;
      const list = this.props.sessionList;
      list.setSessionKindGroupExpanded(
        session.projectPath,
        list.sessionKindForDisplay(session.sessionId),
        true,
      );
    }
    if (archive) this.props.sessionList.setArchiveExpanded(archive, true);
  }

  query(projectPath: string | undefined, mine = false) {
    return this.queries[this.scopeKey(mine ? undefined : projectPath, mine)] ?? "";
  }

  setQuery(projectPath: string | undefined, query: string, mine = false) {
    this.queries[this.scopeKey(mine ? undefined : projectPath, mine)] = query;
    const collapsed = mine ? this.mySessionsSearchCollapsed : this.searchCollapsed;
    for (const key of Object.keys(collapsed)) delete collapsed[key];
  }

  @computed
  private get projectHomePaths() {
    return new Map(
      this.props.projection.cakeChatCatalog.sessions.flatMap(({ projectPath, sessionId }) =>
        projectPath === undefined || sessionId === CAKE_CHAT_SESSION_ID
          ? []
          : [[conversationNavigationKey(sessionId), projectPath] as const],
      ),
    );
  }

  @computed
  private get projectsWithUserSessions() {
    // Every family with a user-owned member belongs to My sessions. Background
    // summaries include those members even before the list or a page is loaded.
    return new Set(
      this.props.catalog.visibleBackgroundSessions
        .filter((session) => sessionKind(session) === "user")
        .map((session) => session.projectPath),
    );
  }

  private projectHeadingKey(path: string) {
    return `project:${path}`;
  }

  private projectHeadingPath(key: string) {
    return key.startsWith("project:")
      ? key.slice("project:".length)
      : this.projectHomePaths.get(key);
  }

  isPinnedOpen(projectPath: string | undefined, key: string) {
    return projectPath !== undefined && this.projectHeadingPath(key) === projectPath;
  }

  isExpanded(projectPath: string | undefined, key: string, mine = false) {
    if (mine) {
      // Old snapshots already distinguish explicitly opened rows (false) from untouched rows.
      // Search uses its own disclosure, open by default so matching descendants are visible.
      return this.query(undefined, true).trim()
        ? !this.mySessionsSearchCollapsed[key]
        : this.mySessionsCollapsed[key] === false;
    }
    if (this.isPinnedOpen(projectPath, key)) return true;
    const path = this.projectHeadingPath(key);
    const disclosureKey = path === undefined ? key : this.projectHeadingKey(path);
    if (this.query(projectPath).trim()) return !this.searchCollapsed[disclosureKey];
    const collapsed = this.collapsed[disclosureKey] ?? this.collapsed[key];
    if (collapsed !== undefined) return !collapsed;
    return (
      path === undefined ||
      path === this.selectedProjectPath ||
      this.projectsWithUserSessions.has(path)
    );
  }

  toggleExpanded(projectPath: string | undefined, key: string, mine = false) {
    if (mine) {
      const collapsed = this.query(undefined, true).trim()
        ? this.mySessionsSearchCollapsed
        : this.mySessionsCollapsed;
      collapsed[key] = this.isExpanded(projectPath, key, true);
      return;
    }
    if (this.isPinnedOpen(projectPath, key)) return;
    const collapsed = this.query(projectPath).trim() ? this.searchCollapsed : this.collapsed;
    const path = this.projectHeadingPath(key);
    collapsed[path === undefined ? key : this.projectHeadingKey(path)] = this.isExpanded(
      projectPath,
      key,
    );
  }

  @computed
  private get rankedMySessions() {
    const query = this.query(undefined, true);
    return this.projectPaths
      .flatMap((path) => {
        const tree = this.scopeTree(path, false, true);
        const matching = query.trim() ? matchingConversationNavigationKeys(tree, query) : undefined;
        return tree.roots.flatMap((node) => {
          if (matching && !matching.has(node.key)) return [];
          const id = node.target.sessionId;
          const session = this.props.catalog.find(id);
          if (!session || (session.handoff && session.handoff.currentSessionId !== id)) return [];
          const previous = session.handoff
            ? this.props.sessionList
                .previousSessions(path, id)
                .map((peer) => tree.byKey.get(conversationNavigationKey(peer.sessionId))!)
            : [];
          // Only work is inherited. Completion recency and unread belong to the top-level row.
          const unread =
            this.props.catalog.isUserSession(id) &&
            (this.props.catalog.backgroundSession(id)?.unread ?? session.unread);
          const working = this.effectiveWorking(node, true);
          const rank = working ? 2 : unread ? 0 : 1;
          // Older Pi sessions have no recorded completion; retain existing activity-time semantics.
          const modifiedAt = Date.parse(session.modifiedAt);
          const time =
            (!working && "lastCompletedAt" in session ? session.lastCompletedAt : undefined) ??
            (Number.isFinite(modifiedAt) ? modifiedAt : -Infinity);
          return [{ node, previous, rank, time, matching }];
        });
      })
      .sort((a, b) => a.rank - b.rank || b.time - a.time || a.node.key.localeCompare(b.node.key));
  }

  @computed
  get mySessionsRows(): readonly ConversationRow[] {
    const rows: ConversationRow[] = [];
    const visit = (
      node: ConversationNavigationNode,
      depth: number,
      matching: ReadonlySet<string> | undefined,
    ) => {
      if (matching && !matching.has(node.key)) return;
      rows.push({ node, depth });
      if (node.children.length && this.isExpanded(undefined, node.key, true))
        for (const child of node.children) visit(child, depth + 1, matching);
    };
    for (const { node, previous, matching } of this.rankedMySessions) {
      visit(node, 0, matching);
      for (const peer of previous) visit(peer, 0, matching);
    }
    return rows;
  }

  private homeRow(tree: ConversationNavigationTree): ConversationRow | undefined {
    const node = tree.roots.find((node) => node.relationship === "home");
    return node ? { node, depth: 0 } : undefined;
  }

  private scopeRows(
    scope: string,
    projectPath: string | undefined,
    resolved: boolean,
  ): ConversationRow[] {
    const tree = this.scopeTree(scope, resolved);
    const query = this.query(projectPath);
    const matching = query.trim() ? matchingConversationNavigationKeys(tree, query) : undefined;
    const visible = !matching
      ? new Set(
          this.props.sessionList
            .visibleProjectSessions(scope, resolved)
            .map(({ sessionId }) => sessionId),
        )
      : undefined;
    const rows: ConversationRow[] = [];
    const visit = (node: ConversationNavigationNode, depth: number) => {
      if (matching && !matching.has(node.key)) return;
      if (visible && node.target.kind === "project-session" && !visible.has(node.target.sessionId))
        return;
      rows.push({ node, depth });
      if (this.isExpanded(projectPath, node.key))
        for (const child of node.children) visit(child, depth + 1);
    };
    for (const root of tree.roots) visit(root, 0);
    return rows;
  }

  toggleKind(projectPath: string | undefined, path: string, kind: SessionKind, expanded: boolean) {
    if (this.query(projectPath).trim()) this.searchCollapsed[this.kindKey(path, kind)] = expanded;
    else this.props.sessionList.setSessionKindGroupExpanded(path, kind, !expanded);
  }

  private kindKey(path: string, kind: SessionKind) {
    return `active:${path}:${kind}`;
  }

  /** Presentation groups only; project and family ownership are unchanged. */
  rowGroups(
    projectPath: string | undefined,
    features: (path: string) => { readonly autoMerge: boolean; readonly mergeQueue: boolean },
  ): readonly ConversationProjectGroup[] {
    const projects: ConversationProjectGroup[] = [];
    const list = this.props.sessionList;
    const searching = Boolean(this.query(projectPath).trim());
    const scoped = projectPath !== undefined;
    for (const path of this.viewScopes(projectPath, false)) {
      const tree = this.scopeTree(path, false);
      const home = this.homeRow(tree);
      const headingKey = home?.node.key ?? this.projectHeadingKey(path);
      const expanded = this.isExpanded(projectPath, headingKey);
      const rows = expanded || searching ? this.scopeRows(path, projectPath, false) : [];
      const archiveExpanded = (expanded || searching) && list.isArchiveExpanded(path);
      const archiveRows = archiveExpanded ? this.scopeRows(path, projectPath, true) : [];
      const hasMatches = rows.length > 0 || archiveRows.length > 0;
      if (!scoped && searching && !hasMatches) continue;
      const { autoMerge, mergeQueue } = features(path);
      // Without a focused project there is no queue row, so its sessions stay in Delegated.
      const queueRows =
        scoped && expanded && mergeQueue ? this.mergeQueueRows(path, projectPath, tree) : undefined;
      const showArchive = expanded && (!searching || archiveRows.length > 0);
      projects.push({
        path,
        name: this.projectName(path),
        home,
        hasMatches,
        headingKey,
        expanded,
        active: expanded
          ? this.activeGroups(
              path,
              rows,
              searching,
              autoMerge,
              scoped,
              queueRows?.moved ?? new Map(),
            )
          : [],
        mergeQueue: queueRows?.rows,
        archive: showArchive
          ? {
              count: this.props.catalog.resolvedSessionTotal(path),
              expanded: archiveExpanded,
              rows: archiveRows,
              hasMore: archiveExpanded && !searching && list.hasMoreResolvedProjectSessions(path),
            }
          : undefined,
      });
    }
    return projects;
  }

  /**
   * Sessions that work for the merge queue nest under its row, with everything below them. One that
   * only rebases its own work stays in its group.
   */
  private mergeQueueRows(path: string, projectPath: string, tree: ConversationNavigationTree) {
    const query = this.query(projectPath);
    const matching = query.trim() ? matchingConversationNavigationKeys(tree, query) : undefined;
    const rows: ConversationRow[] = [];
    /** Every session that shows here and nowhere else, with whether it starts a row of its own. */
    const moved = new Map<string, boolean>();
    for (const { sessionId, role, task } of this.props.metadata.mergeQueueWorkers(path)) {
      if (role === "rebase") continue;
      const worker = tree.byKey.get(conversationNavigationKey(sessionId));
      if (!worker || moved.has(worker.key)) continue;
      const visit = (node: ConversationNavigationNode, depth: number, shown: boolean) => {
        moved.set(node.key, node === worker);
        const visible = shown && (!matching || matching.has(node.key));
        if (visible) rows.push({ node, depth, ...(node === worker ? { task } : null) });
        const open = visible && this.isExpanded(projectPath, node.key);
        for (const child of node.children) visit(child, depth + 1, open);
      };
      visit(worker, 1, true);
    }
    return { rows, moved };
  }

  private activeGroups(
    path: string,
    rows: readonly ConversationRow[],
    searching: boolean,
    autoMerge: boolean,
    scoped: boolean,
    moved: ReadonlyMap<string, boolean>,
  ): ConversationRowGroup[] {
    const list = this.props.sessionList;
    const counts = { ...list.activeSessionKindCounts(path) };
    for (const [key, isWorker] of moved) {
      const target = this.tree(path).byKey.get(key)?.target;
      if (target?.kind !== "project-session") continue;
      const kind = list.sessionKindForDisplay(target.sessionId);
      const handoff = this.props.catalog.find(target.sessionId)?.handoff;
      // The same units as the counts: families of the user's, and single delegated sessions.
      if (kind === "user" ? isWorker : !handoff || handoff.currentSessionId === target.sessionId)
        counts[kind] -= 1;
    }
    const rebasing = new Map(
      this.props.metadata
        .mergeQueueWorkers(path)
        .filter(({ role }) => role === "rebase")
        .map(({ sessionId, task }) => [conversationNavigationKey(sessionId), task]),
    );
    return sessionKinds.flatMap((kind) => {
      const key = this.kindKey(path, kind);
      const matches = rows.filter(
        ({ node }) =>
          node.target.kind === "project-session" &&
          !moved.has(node.key) &&
          list.sessionKindForDisplay(node.target.sessionId) === kind,
      );
      const hasAutoMerge = scoped && kind === "delegated" && autoMerge;
      // A focused project's sections follow its session counts, so searching never removes one.
      const listed = !scoped && searching ? matches.length > 0 : counts[kind] > 0;
      if (!listed && !hasAutoMerge) return [];
      const expanded =
        scoped ||
        (searching ? !this.searchCollapsed[key] : list.isSessionKindGroupExpanded(path, kind));
      const running =
        kind === "delegated" && !expanded
          ? [...this.tree(path).byKey.values()].filter(
              ({ target, running }) =>
                target.kind === "project-session" &&
                (running || this.props.catalog.backgroundSession(target.sessionId)?.running) &&
                list.sessionKindForDisplay(target.sessionId) === "delegated",
            ).length
          : undefined;
      return [
        {
          kind,
          label: sessionKindLabels[kind],
          count: counts[kind],
          expanded,
          running,
          autoMerge: hasAutoMerge,
          rows: expanded
            ? matches.map((row) => ({ ...row, task: rebasing.get(row.node.key) }))
            : [],
          hasMore: expanded && !searching && list.hasMoreActiveProjectSessions(path, kind),
        },
      ];
    });
  }

  async open(node: Pick<ConversationNavigationEntry, "target">) {
    this.error = undefined;
    try {
      this.props.interact(node.target);
      await this.props.open(node.target);
    } catch (error) {
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private scopeKey(projectPath: string | undefined, mine = false) {
    return `${mine ? "mine" : "sessions"}:${projectPath ?? "cake-chat"}`;
  }
}

const sessionKindLabels = {
  user: "My Sessions",
  delegated: "Delegated",
} satisfies Record<SessionKind, string>;

type ConversationRow = {
  node: ConversationNavigationNode;
  depth: number;
  /** What the merge queue has this session do. */
  task?: string | undefined;
};

export interface ConversationRowGroup {
  readonly kind: SessionKind;
  readonly label: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly running?: number;
  /** Keeps the group present, without a heading, when it has no sessions. */
  readonly autoMerge: boolean;
  readonly rows: readonly ConversationRow[];
  readonly hasMore: boolean;
}

export interface ConversationProjectGroup {
  readonly path: string;
  readonly name: string;
  readonly home?: ConversationRow;
  readonly hasMatches: boolean;
  readonly headingKey: string;
  readonly expanded: boolean;
  readonly active: readonly ConversationRowGroup[];
  /** Present if the project shows a merge queue: the sessions that work for it. */
  readonly mergeQueue?: readonly ConversationRow[];
  readonly archive?: {
    readonly count?: number;
    readonly expanded: boolean;
    readonly rows: readonly ConversationRow[];
    readonly hasMore: boolean;
  };
}
