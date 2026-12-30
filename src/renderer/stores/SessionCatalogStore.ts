import { batch, untracked, Store, computed, observable, type ReadonlySignal } from "r-state-tree";
import type { SessionCatalog } from "../models/SessionCatalog";
import type { SessionSummary } from "../models/SessionSummary";
import type { WorktreeCatalog } from "../models/WorktreeCatalog";
import type {
  WorktreeRecord,
  WorktreeCatalogEntry,
} from "../../contracts/worktrees/managed-worktree-data";
import { compareSessionSummariesForSidebar } from "../../utils/session-summary-order";
import { isOpenWorktree } from "../../contracts/worktrees/managed-worktree-data";
import { resolveSessionReference } from "../../contracts/project-sessions/session-reference";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { ClientContext } from "./context/ClientContext";
import { applySessionCatalogGroupUpdate } from "../reducers/CatalogReducer";

export interface PendingSessionSummary {
  subject?: SessionSummary["subject"];
  handoff?: SessionSummary["handoff"];
  integration?: string;
  integrationUnavailable?: boolean;
  remoteWorkspace?: boolean;
  purpose?: "user" | "delegated";
  sessionId: string;
  title: string;
  createdAt: string;
  modifiedAt: string;
  messageCount: number;
  parentSessionId?: string;
  resolved: boolean;
  unread: boolean;
  running: boolean;
  waitingForBackground?: false;
  backgroundJobs?: undefined;
  projectPath: string;
  projectName: string;
  workingDirectory: string;
  familyId?: string;
  familyParentSessionId?: string;
  familyChildSessionIds?: readonly string[];
  familyChildOrder?: number;
  familyDepth?: number;
  pending: true;
}

/** Projects the authoritative and renderer-pending catalogs with Managed Worktree policy. */
export class SessionCatalogStore extends Store<{
  model: SessionCatalog;
  worktrees: WorktreeCatalog;
  pendingSessions?(): readonly PendingSessionSummary[];
}> {
  /** Bridges newly-created worktrees only until their first authoritative session projection. */
  private readonly pendingManagedWorktrees = observable(new Map<string, WorktreeRecord>());
  /** Keeps catalog derivation scoped to the Project whose sidebar group consumes it. */
  private readonly projectSessionGroups = observable(
    new Map<string, ReadonlySignal<ReadonlyArray<SessionSummary | PendingSessionSummary>>>(),
  );

  // Presentation only. Keep command eligibility, history, to-do links and live
  // selection on authoritative data until the lifecycle actually commits.
  private readonly resolving = observable(new Map<string, "pending" | "committed">());

  beginResolution(ids: readonly string[]) {
    batch(() => {
      for (const id of ids) this.resolving.set(id, "pending");
    });
  }

  finishResolution(ids: readonly string[], committedIds: readonly string[] = []) {
    // Cleanup failures carry the exact committed membership, which can differ
    // from the family that was loaded at click time.
    const committed = new Set(committedIds);
    batch(() => {
      for (const id of ids) {
        if (!committed.delete(id)) this.resolving.delete(id);
        else if (this.resolving.has(id)) this.resolving.set(id, "committed");
      }
      for (const id of committed) this.resolving.set(id, "committed");
    });
  }

  isResolving(sessionId: string) {
    return this.resolving.has(sessionId);
  }

  @computed
  get visibleBackgroundSessions() {
    return this.backgroundSessions.filter(({ sessionId }) => this.visibleInSessionList(sessionId));
  }

  constructor(props: SessionCatalogStore["props"]) {
    super(props);
    // RPC, list and background signals can arrive in any order. Don't resurrect a
    // stale active row on success, or keep masking a later authoritative restore.
    this.reaction(
      () =>
        [...this.resolving].flatMap(([id, phase]) => {
          const state = this.resolutionState(id);
          return state === true || (phase === "committed" && state === undefined) ? [id] : [];
        }),
      (settled) => {
        for (const id of settled) this.resolving.delete(id);
      },
    );
    this.reaction(
      () => this.props.worktrees.worktrees.map((worktree) => worktree.worktreePath),
      (projectedPaths) => {
        for (const path of projectedPaths) this.pendingManagedWorktrees.delete(path);
      },
    );
  }

  @computed
  get sessions(): ReadonlyArray<SessionSummary | PendingSessionSummary> {
    return [...this.sessionIndex.values()].sort((left, right) => {
      if (left.resolved !== right.resolved) return left.resolved ? 1 : -1;
      return compareSessionSummariesForSidebar(left, right);
    });
  }

  /** Filter archives before active ordering/activity work, not after sorting all history. */
  @computed
  get activeSessions(): ReadonlyArray<SessionSummary | PendingSessionSummary> {
    return [...this.sessionIndex.values()].filter((session) => !session.resolved);
  }

  @computed
  private get sessionIndex(): ReadonlyMap<string, SessionSummary | PendingSessionSummary> {
    const index = new Map<string, SessionSummary | PendingSessionSummary>();
    for (const session of this.props.model.sessions) index.set(session.sessionId, session);
    for (const session of this.pendingSessionIndex.values()) {
      if (!index.has(session.sessionId)) index.set(session.sessionId, session);
    }
    return index;
  }

  @computed
  private get pendingSessionIndex(): ReadonlyMap<string, PendingSessionSummary> {
    const index = new Map<string, PendingSessionSummary>();
    for (const session of this.props.pendingSessions?.() ?? []) {
      if (!index.has(session.sessionId)) index.set(session.sessionId, session);
    }
    return index;
  }

  /** Attention, membership and routing stay current even before the Sessions list is opened. */
  get backgroundSessions() {
    if (!this.props.model.signals.loaded) return this.activeSessions;
    const sessions = this.props.model.signals.sessions.map((session) => ({
      ...session,
      resolved: false as const,
    }));
    const ids = new Set(sessions.map((session) => session.sessionId));
    return [
      ...sessions,
      ...(this.props.pendingSessions?.().filter((session) => !ids.has(session.sessionId)) ?? []),
    ];
  }

  visibleInSessionList(sessionId: string) {
    return !this.isResolving(sessionId) && !this.props.model.signals.isResolved(sessionId);
  }

  sessionPurpose(sessionId: string) {
    return (
      this.props.model.signals.purposes[sessionId] ?? this.backgroundSession(sessionId)?.purpose
    );
  }

  /** True ownership, not the lane that keeps a family together in the navigator. */
  isUserSession(sessionId: string) {
    return this.sessionPurpose(sessionId) !== "delegated";
  }

  backgroundSession(sessionId: string) {
    return this.props.model.signals.find(sessionId) ?? this.find(sessionId);
  }

  /** Known to be active, though the Sessions list may not have its row yet. */
  isSignalled(sessionId: string) {
    return this.props.model.signals.find(sessionId) !== undefined;
  }

  get backgroundSignalsLoaded() {
    return this.props.model.signals.loaded;
  }

  /** A handoff can arrive while the Project Sessions list isn't being observed. */
  handoffTarget(sessionId: string) {
    const summary = this.find(sessionId)?.handoff;
    let currentSessionId = summary?.currentSessionId ?? sessionId;
    let currentIntegration = summary?.currentIntegration ?? "pi";
    const successors = this.props.model.signals.successors;
    for (let remaining = successors.size; remaining > 0; remaining--) {
      const next = successors.get(currentSessionId);
      if (!next) break;
      currentSessionId = next.sessionId;
      currentIntegration = next.integration ?? "pi";
    }
    return currentSessionId === sessionId ? undefined : { currentSessionId, currentIntegration };
  }

  hasSuccessor(sessionId: string) {
    return this.props.model.signals.successors.has(sessionId);
  }

  get integrations() {
    return ModelCatalogContext.consume(this)!.integrations;
  }

  /** What a session runs on, when that is not Pi, even before the Sessions list is opened. */
  integrationOf(sessionId: string) {
    return (
      this.find(sessionId)?.integration ?? this.props.model.signals.find(sessionId)?.integration
    );
  }

  /** The session's own web page. The Sessions list may never have been opened. */
  webUrlOf(sessionId: string) {
    return this.props.model.signals.find(sessionId)?.webUrl;
  }

  integrationUnavailable(sessionId: string, liveIntegration?: string) {
    const summary = this.find(sessionId);
    const integration = summary?.integration ?? liveIntegration;
    if (!integration || integration === "pi") return false;
    return this.integrations.unavailable(integration, summary?.integrationUnavailable);
  }

  /** The integration of a session that can be read but not continued. */
  readOnlyIntegration(sessionId: string, liveIntegration?: string) {
    if (!this.integrationUnavailable(sessionId, liveIntegration)) return undefined;
    const integration = this.find(sessionId)?.integration ?? liveIntegration;
    return this.integrations.readable(integration);
  }

  find(sessionId: string) {
    return this.props.model.find(sessionId) ?? this.pendingSessionIndex.get(sessionId);
  }

  @computed
  private get resolutionSessionIds() {
    return [
      ...new Set([
        ...this.authoritativeSessionIds,
        ...this.props.model.signals.resolvedSessionIds,
        ...this.pendingSessionIndex.keys(),
      ]),
    ];
  }

  isResolved(reference: string) {
    const identity = resolveSessionReference(reference, this.resolutionSessionIds);
    return (
      identity.ok &&
      (this.props.model.signals.isResolved(identity.sessionId) ||
        this.find(identity.sessionId)?.resolved === true)
    );
  }

  /** Unlike isResolved, an absent authority is unknown, not a live session. */
  resolutionState(sessionId: string): boolean | undefined {
    if (this.props.model.signals.isResolved(sessionId)) return true;
    if (this.props.model.signals.find(sessionId)) return false;
    return this.find(sessionId)?.resolved;
  }

  /** Reconcile one explicit identity without reloading the Project catalog or a transcript. */
  async lookup(sessionId: string) {
    const existing = this.find(sessionId);
    if (existing?.pending) return existing;
    const finish = this.props.model.beginLookup(sessionId);
    try {
      const session = await ClientContext.consume(this)!.projectSessions.lookup(
        { sessionId, ...(existing ? { workingDirectory: existing.workingDirectory } : null) },
        { signal: this.signal },
      );
      this.signal.throwIfAborted();
      if (!finish() || this.find(sessionId)?.pending) return this.find(sessionId);
      applySessionCatalogGroupUpdate(
        this.props.model,
        { projectPath: session.projectPath, resolved: session.resolved },
        { _tag: "Event", revision: 0, event: { _tag: "Upserted", session } },
      );
      return this.find(sessionId);
    } finally {
      finish();
    }
  }

  get sessionsById(): ReadonlyMap<string, SessionSummary | PendingSessionSummary> {
    return this.sessionIndex;
  }

  projectSessions(projectPath: string, resolved?: boolean) {
    const key = `${resolved === undefined ? "all" : resolved ? "resolved" : "active"}:${projectPath}`;
    let group = untracked(() => this.projectSessionGroups.get(key));
    if (!group) {
      group = computed(() => {
        // Read membership from the shared index, not the globally sorted list: metadata
        // changes in another Project must not invalidate this group's ordering.
        const sessions = resolved === false ? this.activeSessions : [...this.sessionIndex.values()];
        return sessions
          .filter(
            (session) =>
              session.projectPath === projectPath &&
              (resolved === undefined || session.resolved === resolved) &&
              (resolved !== false || this.visibleInSessionList(session.sessionId)),
          )
          .sort((left, right) => {
            if (left.resolved !== right.resolved) return left.resolved ? 1 : -1;
            return compareSessionSummariesForSidebar(left, right);
          });
      });
      this.projectSessionGroups.set(key, group);
    }
    return group.value;
  }

  hasMoreResolvedSessions(projectPath: string) {
    return this.props.model.resolvedHasMoreByProject[projectPath] === true;
  }

  /** Available from count-only and paged archive observations. */
  resolvedSessionTotal(projectPath: string): number | undefined {
    return this.props.model.resolvedTotalByProject[projectPath];
  }

  notePendingManagedWorktree(record: WorktreeRecord) {
    this.pendingManagedWorktrees.set(record.worktreePath, record);
  }

  managedWorktree(workingDirectory: string): WorktreeCatalogEntry | undefined {
    return (
      this.props.worktrees.find(workingDirectory) ??
      this.pendingManagedWorktrees.get(workingDirectory)
    );
  }

  projectPathFor(workingDirectory: string) {
    return this.managedWorktree(workingDirectory)?.projectPath ?? workingDirectory;
  }

  managedWorktreesForProject(projectPath: string) {
    return this.props.worktrees.forProject(projectPath);
  }

  resolvedWorktrees(projectPath: string) {
    // Candidates come from the Worktree catalog, not whichever archive page happens to be
    // loaded. Background membership excludes open sessions without list demand. Main decides.
    const activeDirectories = new Set(
      this.backgroundSessions
        .filter((session) => session.projectPath === projectPath)
        .map((session) => session.workingDirectory),
    );
    return this.managedWorktreesForProject(projectPath).filter(
      (record) => isOpenWorktree(record) && !activeDirectories.has(record.worktreePath),
    );
  }

  /** Sessions the catalog lists from their saved transcripts, not live runtime signals. */
  get listedSessionIds() {
    return this.props.model.sessions.map((session) => session.sessionId);
  }

  get authoritativeSessionIds() {
    return [
      ...new Set([
        ...this.props.model.signals.sessions.map((session) => session.sessionId),
        ...this.props.model.sessions.map((session) => session.sessionId),
      ]),
    ];
  }
}
