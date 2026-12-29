import {
  untracked,
  Store,
  computed,
  observable,
  snapshot,
  type ReadonlySignal,
} from "r-state-tree";
import type { ProjectSessionCatalogQuery } from "../../contracts/project-sessions/project-session-data";
import {
  compareResolvedSessionSummaries,
  compareSessionPurposes,
  compareSessionSummariesByCreation,
  compareSessionSummariesForSidebar,
} from "../../utils/session-summary-order";
import {
  isActiveSessionActivity,
  mostUrgentSessionActivity,
  sessionActivityWithInheritedWorking,
} from "../lib/session-activity";
import {
  classifyActiveFamilies,
  sessionKind,
  sessionKinds,
  type ActiveSessionFamilies,
  type SessionKind,
} from "../lib/session-kind";
import type { SessionWait } from "../lib/session-wait";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionSearchCatalogDemand } from "./SessionSearchStore";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";

type ProjectSession = ReturnType<SessionCatalogStore["projectSessions"]>[number];

/** A separately paged part of one project's list. */
type SessionListLane = SessionKind | "resolved";

const lanePageSizes = {
  user: 40,
  delegated: 40,
  resolved: 10,
} satisfies Record<SessionListLane, number>;

interface ProjectSessionRoots {
  byId: ReadonlyMap<string, ProjectSession>;
  roots: ProjectSession[];
  previous: ReadonlyMap<string, ProjectSession[]>;
}

/** Owns sidebar session ordering, family presentation, pagination, and catalog demand. */
export class SidebarSessionListStore extends Store<{
  catalog: SessionCatalogStore;
  cakeChat(): CakeChatCollectionStore;
  searchCatalogDemand?(): SessionSearchCatalogDemand | undefined;
  selectedConversation?(): { kind: "project-session" | "cake-chat"; sessionId: string } | undefined;
}> {
  private get projects() {
    return ProjectCatalogContext.consume(this)!;
  }

  private get metadata() {
    return SessionMetadataContext.consume(this)!;
  }

  @snapshot private readonly projectSessionSorts: Record<string, "date" | "label"> = observable({});
  private readonly expandedArchives: Record<string, boolean> = observable({});
  /** Per-project disclosure, shared across Sessions entry points. */
  private readonly expandedSessionKindGroups: Record<string, boolean> = observable({});
  private readonly activeSessionFamilies = observable(
    new Map<string, ReadonlySignal<ActiveSessionFamilies>>(),
  );
  private readonly sessionLimits: Record<string, number> = observable({});
  private readonly orderedProjectGroups = observable(
    new Map<string, ReadonlySignal<ProjectSessionRoots>>(),
  );
  /** The selected row's root keeps the rank and last-updated time it had when selected, so the row never moves under the user. */
  private heldRoot: { sessionId: string; rank: number; modifiedAt: string } | undefined;

  constructor(props: SidebarSessionListStore["props"]) {
    super(props);
    // Reveal a newly selected session, whatever opened it (click, link, control).
    // Tracks the selection and its group, never collapse state, so collapsing the group
    // afterwards still sticks.
    this.reaction(
      () => this.selectedSessionGroupKey(),
      () => this.revealSelectedSession(),
    );
    this.reaction(
      () => this.selectedActiveRootId(),
      (sessionId) => {
        const root = sessionId ? this.props.catalog.find(sessionId) : undefined;
        this.heldRoot = root
          ? {
              sessionId: root.sessionId,
              rank: this.activityRank(root),
              modifiedAt: root.modifiedAt,
            }
          : undefined;
      },
    );
  }

  projectSessionSort(path: string): "date" | "label" {
    return this.projectSessionSorts[path] ?? "date";
  }

  setProjectSessionSort(path: string, sort: "date" | "label") {
    this.projectSessionSorts[path] = sort;
  }

  projectSessions(projectPath: string, resolved = false) {
    return this.flattenProjectSessionRoots(this.sortedProjectSessionRoots(projectPath, resolved));
  }

  visibleProjectSessions(projectPath: string, resolved = false) {
    const group = this.sortedProjectSessionRoots(projectPath, resolved);
    const lanes: readonly SessionListLane[] = resolved ? ["resolved"] : sessionKinds;
    return this.flattenProjectSessionRoots(
      group,
      lanes.flatMap((lane) => this.visibleLaneRoots(projectPath, lane)),
    );
  }

  hasMoreActiveProjectSessions(projectPath: string, kind: SessionKind) {
    return (
      this.laneRoots(projectPath, kind).length > this.visibleLaneRoots(projectPath, kind).length
    );
  }

  private visibleLaneRoots(projectPath: string, lane: SessionListLane) {
    const roots = this.laneRoots(projectPath, lane);
    const limit = this.sessionLimit(projectPath, lane);
    // External navigation can select a loaded family outside the visible page.
    const selectedRoot = this.selectedRootId(projectPath, lane === "resolved");
    return selectedRoot
      ? roots.filter((root, index) => index < limit || root.sessionId === selectedRoot)
      : roots.slice(0, limit);
  }

  private laneRoots(projectPath: string, lane: SessionListLane) {
    const { roots } = this.sortedProjectSessionRoots(projectPath, lane === "resolved");
    if (lane === "resolved") return roots;
    const { kinds } = this.projectSessionFamilies(projectPath);
    return roots.filter((root) => kinds.get(root.sessionId) === lane);
  }

  /** Keep families together. Only wholly delegated families can be hidden in Delegated. */
  private projectSessionFamilies(projectPath: string) {
    let families = untracked(() => this.activeSessionFamilies.get(projectPath));
    if (!families) {
      families = computed(() =>
        classifyActiveFamilies(this.props.catalog.projectSessions(projectPath, false)),
      );
      this.activeSessionFamilies.set(projectPath, families);
    }
    return families.value;
  }

  sessionKindForDisplay(sessionId: string): SessionKind {
    const session = this.props.catalog.find(sessionId);
    return (
      (session && this.projectSessionFamilies(session.projectPath).kinds.get(sessionId)) ??
      sessionKind(session)
    );
  }

  /**
   * Active counts per kind, independent of disclosure or paging. My Sessions counts each
   * family once; Delegated counts every session, because each one is separate work.
   */
  activeSessionKindCounts(projectPath: string) {
    const { kinds, userFamilyCount } = this.projectSessionFamilies(projectPath);
    let delegated = 0;
    for (const session of this.props.catalog.projectSessions(projectPath, false)) {
      if (
        kinds.get(session.sessionId) === "delegated" &&
        (!session.handoff || session.handoff.currentSessionId === session.sessionId)
      )
        delegated += 1;
    }
    return { user: userFamilyCount, delegated } satisfies Record<SessionKind, number>;
  }

  isSessionKindGroupExpanded(projectPath: string, kind: SessionKind) {
    const expanded = this.expandedSessionKindGroups[this.sessionKindGroupKey(projectPath, kind)];
    return expanded ?? kind === "user";
  }

  setSessionKindGroupExpanded(projectPath: string, kind: SessionKind, expanded: boolean) {
    this.expandedSessionKindGroups[this.sessionKindGroupKey(projectPath, kind)] = expanded;
  }

  /**
   * What the row says instead of its last activity time. A User Session's row says only that the
   * session asked something or waits for another one; the user already follows the rest there.
   */
  sessionWait(sessionId: string): SessionWait | undefined {
    if (this.metadata.isResolved(sessionId)) return undefined;
    const activity = this.metadata.sessionActivity(sessionId);
    if (activity === "waiting") return { for: "user", activity };
    const delegated = this.sessionKindForDisplay(sessionId) === "delegated";
    if (delegated) {
      if (activity === "blocked") return { for: "user", activity };
      const reason = this.metadata.todoAttentionReason(sessionId);
      if (reason) return { for: "user", activity: "blocked", reason };
    }
    const title = this.metadata.mergeWaitTitle(sessionId);
    if (title !== undefined && activity !== "blocked") return { for: "session", title };
    if (!delegated) return undefined;
    const hold = this.metadata.landingHold(sessionId);
    if (hold !== undefined && !isActiveSessionActivity(activity))
      return { for: "project-chat", reason: hold };
    return this.metadata.mergeQueueWait(sessionId);
  }

  /**
   * What a collapsed kind header must still surface from its hidden rows. The Delegated header
   * already counts the running ones, so there only attention remains.
   */
  sessionKindGroupActivity(projectPath: string, kind: SessionKind) {
    const activity = mostUrgentSessionActivity(
      this.props.catalog
        .projectSessions(projectPath, false)
        .filter((session) => this.sessionKindForDisplay(session.sessionId) === kind)
        .map(({ sessionId }) => {
          const wait = this.sessionWait(sessionId);
          return wait?.for === "user" ? wait.activity : this.metadata.sessionActivity(sessionId);
        }),
    );
    return kind === "user" || activity === "waiting" || activity === "blocked"
      ? activity
      : undefined;
  }

  private sessionKindGroupKey(projectPath: string, kind: SessionKind) {
    return `${projectPath}\n${kind}`;
  }

  /** Canonical conversation order across projects, independent of pagination or collapse. */
  adjacentActiveSession(direction: "next" | "previous") {
    const projectPaths = this.projects.orderedProjectPaths;
    const conversations = [
      ...this.cakeChatSessions().map((session) => ({
        kind: "cake-chat" as const,
        sessionId: session.sessionId,
        active: this.props.cakeChat().registry.find(session.sessionId)?.streaming === true,
      })),
      ...projectPaths.flatMap((path) => {
        const group = this.sortedProjectSessionRoots(path, false);
        return this.flattenProjectSessionRoots(group).map((session) => ({
          kind: "project-session" as const,
          sessionId: session.sessionId,
          active: isActiveSessionActivity(this.metadata.sessionActivity(session.sessionId)),
        }));
      }),
    ];
    // Cold running identities remain keyboard-navigable without opening the list.
    const knownIds = new Set(conversations.map((conversation) => conversation.sessionId));
    conversations.push(
      ...this.props.catalog.visibleBackgroundSessions
        .filter((session) => !knownIds.has(session.sessionId))
        .map((session) => ({
          kind: "project-session" as const,
          sessionId: session.sessionId,
          active: isActiveSessionActivity(this.metadata.sessionActivity(session.sessionId)),
        })),
    );
    const selected = this.props.selectedConversation?.();
    const currentIndex = conversations.findIndex(
      (conversation) =>
        conversation.kind === selected?.kind && conversation.sessionId === selected.sessionId,
    );
    const step = direction === "next" ? 1 : -1;
    const start = currentIndex >= 0 ? currentIndex : direction === "next" ? -1 : 0;
    for (let offset = 1; offset <= conversations.length; offset++) {
      const index = (start + step * offset + conversations.length) % conversations.length;
      const conversation = conversations[index]!;
      if (index !== currentIndex && conversation.active)
        return { kind: conversation.kind, sessionId: conversation.sessionId };
    }
    return undefined;
  }

  /** Expands the selected session's kind group as a manual expand would. */
  private revealSelectedSession() {
    const selected = this.props.selectedConversation?.();
    if (selected?.kind !== "project-session") return;
    const session = this.props.catalog.find(selected.sessionId);
    if (session && !session.resolved)
      this.setSessionKindGroupExpanded(
        session.projectPath,
        this.sessionKindForDisplay(session.sessionId),
        true,
      );
  }

  private selectedSessionGroupKey() {
    const selected = this.props.selectedConversation?.();
    if (selected?.kind !== "project-session") return undefined;
    const session = this.props.catalog.find(selected.sessionId);
    return [
      selected.sessionId,
      session?.projectPath,
      session?.resolved,
      this.sessionKindForDisplay(selected.sessionId),
    ].join("\n");
  }

  /** The active-lane root whose position decides where the selected row appears. */
  private selectedActiveRootId() {
    return this.selectedRootId(undefined, false);
  }

  private selectedRootId(projectPath: string | undefined, resolved: boolean) {
    const selected = this.props.selectedConversation?.();
    if (selected?.kind !== "project-session") return undefined;
    const session = this.props.catalog.find(selected.sessionId);
    if (
      !session ||
      session.resolved !== resolved ||
      (projectPath !== undefined && session.projectPath !== projectPath)
    )
      return undefined;
    return (
      session.handoff?.currentSessionId ??
      this.sidebarAncestorIds(selected.sessionId).at(-1) ??
      selected.sessionId
    );
  }

  /** Parents that nest this session in the sidebar: same Project and lane, else it is a root. */
  private sidebarAncestorIds(sessionId: string) {
    const ancestors: string[] = [];
    let session = this.props.catalog.find(sessionId);
    while (session?.familyParentSessionId && session.familyParentSessionId !== session.sessionId) {
      const parent = this.props.catalog.find(session.familyParentSessionId);
      if (
        !parent ||
        parent.projectPath !== session.projectPath ||
        parent.resolved !== session.resolved ||
        parent.sessionId === sessionId ||
        ancestors.includes(parent.sessionId)
      )
        break;
      ancestors.push(parent.sessionId);
      session = parent;
    }
    return ancestors;
  }

  cakeChatSessions(resolved = false) {
    const sessions = this.props
      .cakeChat()
      .summaries.filter((session) => session.resolved === resolved);
    if (!resolved) return sessions.sort(compareSessionSummariesByCreation);
    return sessions.sort(
      (left, right) =>
        compareSessionSummariesForSidebar(
          {
            ...left,
            working: isActiveSessionActivity(this.props.cakeChat().activityFor(left.sessionId)),
          },
          {
            ...right,
            working: isActiveSessionActivity(this.props.cakeChat().activityFor(right.sessionId)),
          },
        ) || left.sessionId.localeCompare(right.sessionId),
    );
  }

  hasMoreResolvedProjectSessions(projectPath: string) {
    return (
      this.props.catalog.hasMoreResolvedSessions(projectPath) ||
      this.sortedProjectSessionRoots(projectPath, true).roots.length >
        this.sessionLimit(projectPath, "resolved")
    );
  }

  get hasMoreResolvedCakeChatSessions() {
    return this.props.cakeChat().hasMoreResolvedSessions;
  }

  /** How many families a lane shows. A family never splits across pages. */
  sessionLimit(projectPath: string, lane: SessionListLane) {
    return this.sessionLimits[this.limitKey(projectPath, lane)] ?? lanePageSizes[lane];
  }

  showMoreSessions(projectPath: string, lane: SessionListLane) {
    this.sessionLimits[this.limitKey(projectPath, lane)] =
      this.sessionLimit(projectPath, lane) + lanePageSizes[lane];
  }

  sessionActivityForDisplay(session: {
    sessionId: string;
    familyChildSessionIds?: readonly string[];
  }) {
    return sessionActivityWithInheritedWorking(
      this.metadata.sessionActivity(session.sessionId),
      this.sessionsWorking([session]),
    );
  }

  projectActivityForDisplay(projectPath: string) {
    const projectChat = this.props.cakeChat().projectChat(projectPath);
    const own = projectChat
      ? this.props.cakeChat().ownActivityFor(projectChat.sessionId)
      : undefined;
    return sessionActivityWithInheritedWorking(
      own,
      this.sessionsWorking(
        this.props.catalog.backgroundSessions.filter(
          (session) => session.projectPath === projectPath,
        ),
      ),
    );
  }

  /** Disclosure never changes activity; only active work crosses ownership boundaries. */
  private sessionsWorking(
    sessions: ReadonlyArray<{ sessionId: string; familyChildSessionIds?: readonly string[] }>,
  ): boolean {
    const visited = new Set<string>();
    const visit = (session: (typeof sessions)[number]): boolean => {
      if (visited.has(session.sessionId)) return false;
      visited.add(session.sessionId);
      if (isActiveSessionActivity(this.metadata.sessionActivity(session.sessionId))) return true;
      return (session.familyChildSessionIds ?? []).some((id) =>
        visit(this.props.catalog.backgroundSession(id) ?? { sessionId: id }),
      );
    };
    return sessions.some(visit);
  }

  isArchiveExpanded(projectPath: string) {
    return this.expandedArchives[projectPath] === true;
  }

  setArchiveExpanded(projectPath: string, expanded: boolean) {
    this.expandedArchives[projectPath] = expanded;
  }

  get projectSessionCatalogQueries(): ReadonlyArray<ProjectSessionCatalogQuery> {
    const navigator = WorkspaceNavigatorContext.consume(this);
    const searchDemand = this.props.searchCatalogDemand?.();
    const mode = navigator ? navigator.sessionListMode : "sessions";
    if (!searchDemand && !mode) return [];
    const scopedProject = mode === "sessions" ? navigator?.projectPath : undefined;
    const paths =
      scopedProject !== undefined && !searchDemand
        ? [scopedProject]
        : this.projects.orderedProjectPaths;
    return paths.flatMap((projectPath) => [
      { projectPath, resolved: false },
      ...(searchDemand === "all"
        ? [{ projectPath, resolved: true, limit: Number.MAX_SAFE_INTEGER }]
        : mode === "sessions" && (scopedProject === undefined || projectPath === scopedProject)
          ? [
              {
                projectPath,
                resolved: true,
                limit: this.isArchiveExpanded(projectPath)
                  ? this.sessionLimit(projectPath, "resolved")
                  : 0,
              },
            ]
          : []),
    ]);
  }

  private flattenProjectSessionRoots(
    { byId, previous, roots }: ProjectSessionRoots,
    visible = roots,
  ) {
    const flatten = (session: (typeof roots)[number]): Array<(typeof roots)[number]> => {
      if (!session.familyChildSessionIds?.length) return [session];
      const children = session.familyChildSessionIds
        .flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []))
        .sort((left, right) => (left.familyChildOrder ?? 0) - (right.familyChildOrder ?? 0));
      return [session, ...children.flatMap(flatten)];
    };
    return visible.flatMap((root) => [...flatten(root), ...(previous.get(root.sessionId) ?? [])]);
  }

  previousSessions(projectPath: string, currentId: string) {
    return this.sortedProjectSessionRoots(projectPath, false).previous.get(currentId) ?? [];
  }

  private sortedProjectSessionRoots(projectPath: string, resolved: boolean): ProjectSessionRoots {
    const key = `${resolved ? "resolved" : "active"}:${projectPath}`;
    let group = untracked(() => this.orderedProjectGroups.get(key));
    if (!group) {
      group = computed(() => this.orderProjectSessionRoots(projectPath, resolved));
      this.orderedProjectGroups.set(key, group);
    }
    return group.value;
  }

  private orderProjectSessionRoots(projectPath: string, resolved: boolean): ProjectSessionRoots {
    const sessions = this.props.catalog.projectSessions(projectPath, resolved);
    const byId = new Map(sessions.map((session) => [session.sessionId, session]));
    // Handoffs are siblings, not family children. Page and rank the current session only.
    const isPrevious = ({ sessionId, handoff }: ProjectSession) =>
      handoff && handoff.currentSessionId !== sessionId && byId.has(handoff.currentSessionId);
    const previous = Map.groupBy(
      sessions.filter(isPrevious),
      (session) => session.handoff!.currentSessionId,
    );
    for (const peers of previous.values())
      peers.sort((a, b) => b.handoff!.index - a.handoff!.index);
    const roots = sessions.filter(
      (session) =>
        !isPrevious(session) &&
        (!session.familyParentSessionId ||
          session.familyParentSessionId === session.sessionId ||
          !byId.has(session.familyParentSessionId)),
    );
    // Only working state crosses family boundaries; unread rank belongs to the root.
    const held = this.heldRoot;
    const activityPriorities = new Map(
      roots.map((session) => [
        session.sessionId,
        resolved
          ? 2
          : held?.sessionId === session.sessionId
            ? held.rank
            : this.activityRank(session),
      ]),
    );
    const latestActivity = (session: ProjectSession) =>
      !resolved && held?.sessionId === session.sessionId ? held.modifiedAt : session.modifiedAt;
    // Running rows keep creation order; other groups use each root's own update,
    // never a descendant's completion or unread message.
    const compareByDate = (left: (typeof roots)[number], right: (typeof roots)[number]) =>
      resolved
        ? compareResolvedSessionSummaries(left, right)
        : activityPriorities.get(left.sessionId) === 1
          ? compareSessionSummariesByCreation(left, right)
          : compareSessionSummariesForSidebar(
              { modifiedAt: latestActivity(left) },
              { modifiedAt: latestActivity(right) },
            ) || compareSessionSummariesByCreation(left, right);
    const labelOrder =
      this.projectSessionSort(projectPath) === "label"
        ? new Map(this.metadata.projectLabels(projectPath).map((label, index) => [label.id, index]))
        : undefined;
    roots.sort((left, right) => {
      if (!resolved) {
        const purposeOrder = compareSessionPurposes(left, right);
        if (purposeOrder) return purposeOrder;
      }
      const activityOrder =
        activityPriorities.get(left.sessionId)! - activityPriorities.get(right.sessionId)!;
      if (activityOrder) return activityOrder;
      if (!labelOrder) return compareByDate(left, right);
      const leftOrder =
        labelOrder.get(this.metadata.sessionLabelIds(left.sessionId)[0] ?? "") ?? Infinity;
      const rightOrder =
        labelOrder.get(this.metadata.sessionLabelIds(right.sessionId)[0] ?? "") ?? Infinity;
      return leftOrder - rightOrder || compareByDate(left, right);
    });
    return { byId, roots, previous };
  }

  /** Green unread rows lead, then working rows (including unread ones), then the rest. */
  private activityRank(session: ProjectSession) {
    const activity = this.sessionActivityForDisplay(session);
    return activity === "unread" ? 0 : isActiveSessionActivity(activity) ? 1 : 2;
  }

  private limitKey(projectPath: string, lane: SessionListLane) {
    return `${lane}:${projectPath}`;
  }
}
