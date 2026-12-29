import {
  applySnapshot,
  untracked,
  Store,
  batch,
  child,
  computed,
  createStore,
  observable,
  snapshot,
  type StoreChildSnapshot,
} from "r-state-tree";
import type { ModelPreset } from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import type { ArtifactCatalog } from "../models/ArtifactCatalog";
import type { DiscussionCatalog } from "../models/DiscussionCatalog";
import type { SubagentCatalog } from "../models/SubagentCatalog";
import type { ScheduledMessageCatalog } from "../models/ScheduledMessageCatalog";
import type { ComposerDraftStore } from "./ComposerDraftStore";
import { ProjectPendingSessionsStore } from "./ProjectPendingSessionsStore";
import { ProjectSessionStore, type SessionTarget } from "./ProjectSessionStore";
import type { ReviewsStore } from "./ReviewsStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import { SessionObservationRetentionStore } from "./SessionObservationRetentionStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import type { WorktreeStoreProps } from "./WorktreeStore";
import type { WorktreeLandingOperation } from "../../contracts/worktrees/worktree-landing-data";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { projectSessionForkPreview } from "../lib/session-fork-preview";

export interface SessionRegistryStoreProps {
  catalog?: SessionCatalogStore;
  sessionModel(sessionId: string, workingDirectory: string): Conversation;
  discussionCatalog(sessionId: string): DiscussionCatalog;
  subagentCatalog(sessionId: string): SubagentCatalog;
  scheduledMessageCatalog(sessionId: string): ScheduledMessageCatalog;
  artifactModel: ArtifactCatalog;
  operations: SessionOperationCoordinatorStore;
  reviews(): ReviewsStore;
  selectedSessionId(): string | undefined;
  visibleSessionIds(): readonly string[];
  worktreeOperation(workspacePath: string): typeof WorktreeLandingOperation.Encoded | undefined;
  persistNow(): Promise<void>;
  modelPresets?(): readonly ModelPreset[];
  openModelPresetSettings?(): void;
  retirement: WorktreeStoreProps["retirement"];
}

/** The saved draft of a session whose Store is not mounted. Its shape is the draft Store's own. */
function parkedDraft(session: StoreChildSnapshot) {
  let store: StoreChildSnapshot | null | undefined = session;
  for (const name of ["conversationSessionStore", "composerStore", "draftStore"]) {
    const child: NonNullable<StoreChildSnapshot["children"]>[string] | undefined =
      store?.children?.[name];
    store = Array.isArray(child) ? undefined : child;
  }
  // SAFETY: ComposerDraftStore wrote these two fields; restoring the session reads them the same way.
  const draft = store?.state as
    | Partial<Pick<ComposerDraftStore, "text" | "attachments">>
    | undefined;
  return draft && { text: draft.text ?? "", attachments: draft.attachments ?? [] };
}

/** Owns restored Project Session identities and the keyed Stores opened in this window. */
export class SessionRegistryStore extends Store<SessionRegistryStoreProps> {
  @snapshot readonly targets: SessionTarget[] = observable([]);
  /** Snapshot data for identities whose ProjectSessionStore is not mounted yet. */
  @snapshot private parkedSessions?: readonly StoreChildSnapshot[];
  private readonly sessionsById = observable(new Map<string, ProjectSessionStore>());
  private readonly sessionDescriptors = observable(new Map<string, ProjectSessionStore>());
  private readonly silentWorktreeLandings = observable(new Set<string>());
  private readonly forkPreviews = observable(
    new Map<string, { title: string; sourceSessionId: string }>(),
  );

  private get projects() {
    return ProjectCatalogContext.consume(this)!;
  }

  @child
  get pendingSessions(): ProjectPendingSessionsStore {
    return createStore(ProjectPendingSessionsStore, {
      catalog: this.props.catalog,
      session: (sessionId) => this.findSession(sessionId),
      target: (sessionId) => this.findTarget(sessionId),
      prepareIdentity: (sessionId, workingDirectory) =>
        this.prepareIdentity(sessionId, workingDirectory),
      relocateIdentity: (sessionId, workingDirectory) =>
        this.relocateIdentity(sessionId, workingDirectory),
      materializeIdentity: (sessionId, workingDirectory) =>
        this.materializeIdentity(sessionId, workingDirectory),
      removeSession: (sessionId) => this.removeSession(sessionId),
      persistNow: this.props.persistNow,
      projectName: (workingDirectory) => this.projects.nameForPath(workingDirectory),
    });
  }

  @child
  get observationRetention(): SessionObservationRetentionStore {
    return createStore(SessionObservationRetentionStore, {
      findSession: (sessionId) => this.findSession(sessionId),
      activeSessions: () => this.activeSessions,
      selectedSessionId: this.props.selectedSessionId,
      visibleSessionIds: this.props.visibleSessionIds,
    });
  }

  @child
  get sessions(): ProjectSessionStore[] {
    return [...this.sessionDescriptors.values()];
  }

  private sessionDescriptor(target: SessionTarget) {
    return createStore(ProjectSessionStore, {
      key: target.sessionId,
      ...target,
      model: this.props.sessionModel(target.sessionId, target.workspacePath),
      isForkPreview: () => this.isForkPreview(target.sessionId),
      integration: () => this.props.catalog?.find(target.sessionId)?.integration,
      canHandoff: () => {
        const summary = this.props.catalog?.find(target.sessionId);
        return Boolean(
          // A started session can still have a pending catalog summary. The configuration
          // store excludes unsent drafts using isTemporary, not catalog arrival.
          summary &&
          !summary.running &&
          !summary.resolved &&
          !this.props.catalog?.integrationUnavailable(target.sessionId) &&
          (!summary.handoff || summary.handoff.currentSessionId === target.sessionId),
        );
      },
      remoteWorkspace: () => this.props.catalog?.find(target.sessionId)?.remoteWorkspace === true,
      discussionCatalog: this.props.discussionCatalog(target.sessionId),
      subagentCatalog: this.props.subagentCatalog(target.sessionId),
      scheduledMessageCatalog: this.props.scheduledMessageCatalog(target.sessionId),
      artifactModel: this.props.artifactModel,
      operations: this.props.operations,
      reviews: this.props.reviews,
      isActive: () => this.props.selectedSessionId() === target.sessionId,
      worktreeOperation: () => this.props.worktreeOperation(target.workspacePath),
      projectName: () => this.projects.nameForPath(target.workspacePath),
      familyId: () =>
        this.props.catalog?.find(target.sessionId)?.familyId ??
        this.pendingSessions.familyId(target.sessionId),
      modelPresets: () => this.props.modelPresets?.() ?? [],
      openModelPresetSettings: () => this.props.openModelPresetSettings?.(),
      retirement: this.props.retirement,
    });
  }

  /** Passive activity readers only need live Stores; unopened identities use catalog signals. */
  @computed
  get activeSessions(): readonly ProjectSessionStore[] {
    return [...this.sessionsById.values()].filter(({ sessionId }) => {
      const summary = this.props.catalog?.find(sessionId);
      return summary ? !summary.resolved : this.pendingSessions.isTemporary(sessionId);
    });
  }

  /** Parents whose Discussion sidecars this window currently observes and renders. */
  @computed
  get discussionSessionDemand(): readonly ProjectSessionStore[] {
    const demand = new Map(
      this.observationRetention.sessions.map((session) => [session.sessionId, session]),
    );
    for (const session of this.activeSessions)
      if (this.pendingSessions.isTemporary(session.sessionId))
        demand.set(session.sessionId, session);
    return [...demand.values()];
  }

  /** Shared by every observer of an explicitly clicked Merge & resolve operation. */
  silenceWorktreeLanding(operationId: string) {
    this.silentWorktreeLandings.add(operationId);
  }

  isWorktreeLandingSilent(operationId: string) {
    return this.silentWorktreeLandings.has(operationId);
  }

  @computed
  private get targetsById(): ReadonlyMap<string, SessionTarget> {
    return new Map(this.targets.map((target) => [target.sessionId, target]));
  }

  findTarget(sessionId: string) {
    return this.targetsById.get(sessionId);
  }

  peekSession(sessionId: string) {
    return this.sessionsById.get(sessionId);
  }

  /** Explicit Store demand; metadata readers use findTarget or peekSession instead. */
  findSession(sessionId: string) {
    const existing = this.peekSession(sessionId);
    if (existing) return existing;
    const target = this.findTarget(sessionId);
    if (!target) return undefined;
    return untracked(() =>
      batch(() => {
        this.sessionDescriptors.set(sessionId, this.sessionDescriptor(target));
        const session = this.sessions.find((candidate) => candidate.sessionId === sessionId)!;
        const parked = this.parkedSessions?.find((saved) => saved.key === sessionId);
        if (parked) {
          applySnapshot(session, parked);
          this.removeParkedSession(sessionId);
        }
        this.sessionsById.set(sessionId, session);
        return session;
      }),
    );
  }

  isForkPreview(sessionId: string) {
    return this.forkPreviews.has(sessionId);
  }

  get forkPreviewSources(): ReadonlyMap<string, string> {
    return new Map([...this.forkPreviews].map(([id, preview]) => [id, preview.sourceSessionId]));
  }

  forkPreviewTitle(sessionId: string) {
    return this.forkPreviews.get(sessionId)?.title;
  }

  prepareForkPreview(sourceSessionId: string, entryId: string, title: string) {
    const source = this.findSession(sourceSessionId);
    if (!source) throw new Error("Cake could not find the source session");
    const sessionId = crypto.randomUUID();
    this.forkPreviews.set(sessionId, { sourceSessionId, title: `Fork of ${title}` });
    const preview = this.prepareIdentity(sessionId, source.workspacePath);
    projectSessionForkPreview(source.model, preview.model, entryId);
    return preview;
  }

  load(sessionId: string, workingDirectory: string) {
    const session = this.prepareIdentity(sessionId, workingDirectory);
    this.observationRetention.materialize(sessionId);
    return session;
  }

  /** Makes a main-created family child visible until the disk-backed catalog catches up. */
  loadUnlistedFamilySession(
    sessionId: string,
    workingDirectory: string,
    title: string,
    family: {
      familyId: string;
      parentSessionId: string;
      childOrder: number;
      depth: number;
    },
  ) {
    return batch(() => {
      const session = this.load(sessionId, workingDirectory);
      this.pendingSessions.trackFamilyParent(family.parentSessionId, family.familyId);
      this.pendingSessions.trackUnlistedFamilySession(sessionId, title, family);
      return session;
    });
  }

  removeSession(sessionId: string) {
    batch(() => {
      const index = this.targets.findIndex((target) => target.sessionId === sessionId);
      if (index >= 0) this.targets.splice(index, 1);
      this.removeParkedSession(sessionId);
      this.sessionsById.delete(sessionId);
      this.sessionDescriptors.delete(sessionId);
      this.forkPreviews.delete(sessionId);
      this.pendingSessions.remove(sessionId);
      this.observationRetention.remove(sessionId);
    });
  }

  /** The draft of a session, also of one that this window has not opened yet. */
  peekDraft(sessionId: string): Pick<ComposerDraftStore, "text" | "attachments"> | undefined {
    const mounted = this.peekSession(sessionId)?.conversationSessionStore.composerStore.draftStore;
    if (mounted) return mounted;
    const parked = this.parkedSessions?.find((saved) => saved.key === sessionId);
    return parked && parkedDraft(parked);
  }

  private removeParkedSession(sessionId: string) {
    const remaining = this.parkedSessions?.filter((saved) => saved.key !== sessionId);
    if (remaining?.length !== this.parkedSessions?.length)
      this.parkedSessions = remaining?.length ? remaining : undefined;
  }

  private registerIdentity(sessionId: string, workingDirectory: string) {
    const target = this.findTarget(sessionId);
    const prior = target?.workspacePath ?? this.props.catalog?.find(sessionId)?.workingDirectory;
    if (prior && prior !== workingDirectory)
      throw new Error(`Session ID collision detected: ${sessionId}`);
    if (!target) this.targets.push({ sessionId, workspacePath: workingDirectory });
  }

  private prepareIdentity(sessionId: string, workingDirectory: string) {
    this.registerIdentity(sessionId, workingDirectory);
    return this.findSession(sessionId)!;
  }

  private materializeIdentity(sessionId: string, workingDirectory: string) {
    // The pending workflow may have been activated in another window. Its
    // temporary target is allowed to move, but a disk-backed identity is not.
    const cataloged = this.props.catalog?.find(sessionId);
    if (cataloged && !cataloged.pending && cataloged.workingDirectory !== workingDirectory)
      throw new Error(`Session ID collision detected: ${sessionId}`);
    const session = this.relocateIdentity(sessionId, workingDirectory);
    this.observationRetention.materialize(sessionId);
    return session;
  }

  private relocateIdentity(sessionId: string, workingDirectory: string) {
    const session = this.findSession(sessionId);
    const index = this.targets.findIndex((target) => target.sessionId === sessionId);
    if (!session || index < 0) throw new Error("Cake could not find that unsent session.");
    if (session.workspacePath === workingDirectory) return session;
    const target = { sessionId, workspacePath: workingDirectory };
    return batch(() => {
      this.targets.splice(index, 1, target);
      this.sessionDescriptors.set(sessionId, this.sessionDescriptor(target));
      // Reconcile props before returning the same mounted session to the pending workflow.
      return this.sessions.find((candidate) => candidate.sessionId === sessionId)!;
    });
  }
}
