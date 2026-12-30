import { Store, child, computed, createStore, snapshot } from "r-state-tree";
import { formatRelativeSessionTime } from "../../utils/format-relative-session-time";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import { ClientContext } from "./context/ClientContext";
import type { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import { SessionManagementContext } from "./context/SessionManagementContext";
import { SessionRetirementContext } from "./context/SessionRetirementContext";
import { SessionRegistryContext } from "./context/SessionRegistryContext";
import { SidebarSessionListStore } from "./SidebarSessionListStore";
import { SessionSearchStore } from "./SessionSearchStore";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import type { SessionFastTrack } from "../../contracts/worktrees/fast-track";

export interface SidebarStoreProps {
  catalog: SessionCatalogStore;
  createAutomation?(projectPath: string): void;
  /** Resolves true when an installed custom integration can attach an existing session. */
  canAttachSession?(): Promise<boolean>;
  /** How the finished work of a session merges, if there is a choice. */
  fastTrack?(sessionId: string): SessionFastTrack | undefined;
  attachSession?(projectPath: string): void;
  openReview(sessionId: string): Promise<void>;
  cakeChat(): CakeChatCollectionStore;
  /** Whether another view names or offers sessions of every project. */
  namesEverySession?(): boolean;
  selectedConversation?(): { kind: "project-session" | "cake-chat"; sessionId: string } | undefined;
}

/** Owns sidebar visibility, sizing, and Project focus presentation. */
export class SidebarStore extends Store<SidebarStoreProps> {
  get electron() {
    return ClientContext.consume(this)!.electron;
  }

  private get sessions() {
    return SessionRegistryContext.consume(this)!;
  }

  @snapshot hidden = false;
  @snapshot width = 292;
  now = Date.now();

  constructor(props: SidebarStore["props"]) {
    super(props);
    this.effect(() => {
      const timer = setInterval(() => {
        this.now = Date.now();
      }, 60_000);
      return () => clearInterval(timer);
    });
  }

  @child
  get sessionListStore(): SidebarSessionListStore {
    return createStore(SidebarSessionListStore, {
      catalog: this.props.catalog,
      cakeChat: this.props.cakeChat,
      searchCatalogDemand: () =>
        this.sessionSearchStore.catalogDemand ??
        (this.props.namesEverySession?.() ? "active" : undefined),
      selectedConversation: this.props.selectedConversation,
    });
  }

  @child
  get sessionSearchStore(): SessionSearchStore {
    return createStore(SessionSearchStore, {
      catalog: this.props.catalog,
    });
  }

  get visible() {
    return !this.hidden;
  }

  integrationUnavailable(sessionId: string) {
    return this.props.catalog.integrationUnavailable(sessionId);
  }

  get integrations() {
    return this.props.catalog.integrations;
  }

  integrationOf(sessionId: string) {
    return this.props.catalog.integrationOf(sessionId);
  }

  managedWorktree(workingDirectory: string) {
    return this.props.catalog.managedWorktree(workingDirectory);
  }

  /** Focus is scope-owned, so its associations survive worker/tool navigation and pane closure. */
  @computed
  private get focusedTodos() {
    return WorkspaceNavigatorContext.consume(this)?.todos?.focusedItems;
  }

  /** Association cues are independent of navigation selection and attention. */
  isSessionAssociatedWithFocusedTodos(sessionId: string) {
    return (
      this.focusedTodos?.some((todo) =>
        todo.associations.some(
          (association) => association.kind === "session" && association.sessionId === sessionId,
        ),
      ) ?? false
    );
  }

  projectSessionCount(path: string) {
    return this.props.catalog.projectSessions(path).length;
  }

  toggle() {
    this.hidden = !this.hidden;
  }

  setWidth(width: number) {
    this.width = width;
  }

  async showSessionContextMenu(
    sessionId: string,
    x: number,
    y: number,
    resolved: boolean,
    unread?: boolean,
    familyChild?: boolean,
  ) {
    const session = this.props.catalog.find(sessionId);
    const historical = Boolean(this.props.catalog.handoffTarget(sessionId));
    const canReview = Boolean(!historical && session && !session.pending && !resolved);
    const track = historical || resolved ? undefined : this.props.fastTrack?.(sessionId);
    const result = await this.electron.showSessionContextMenu({
      sessionId,
      x,
      y,
      resolved,
      delegated: session?.purpose === "delegated",
      unread,
      familyChild,
      ...(canReview ? { canReview } : null),
      ...(track && !track.landing ? { fastTrack: track.enabled } : null),
      ...(historical ? { historical } : null),
    });
    // A handoff can complete while the native menu is open.
    if (historical || this.props.catalog.handoffTarget(sessionId)) return;
    if (result?.action === "fast-track") {
      if (track)
        await SessionManagementContext.consume(this)!.setFastTrack(sessionId, !track.enabled);
      return;
    }
    if (result?.action !== "review-branch") return result;
    if (canReview) await this.props.openReview(sessionId).catch(() => undefined);
  }

  async showProjectContextMenu(path: string, x: number, y: number, recent = false) {
    const action = await this.electron.showProjectContextMenu({
      path,
      x,
      y,
      resolvedWorktreeCount: this.props.catalog.resolvedWorktrees(path).length,
      sessionSort: this.sessionListStore.projectSessionSort(path),
      canAttachSession: (await this.props.canAttachSession?.()) ?? false,
      ...(recent ? { recent } : null),
    });
    if (action === "new-automation") this.props.createAutomation?.(path);
    if (action === "attach-session") this.props.attachSession?.(path);
    if (action === "sort-by-date") this.sessionListStore.setProjectSessionSort(path, "date");
    if (action === "sort-by-label") this.sessionListStore.setProjectSessionSort(path, "label");
    return action;
  }

  setSessionPurpose(sessionId: string, purpose: SessionPurpose) {
    return SessionManagementContext.consume(this)!.setSessionPurpose(sessionId, purpose);
  }

  renameSession(sessionId: string, name: string) {
    return SessionManagementContext.consume(this)!.renameSession(sessionId, name);
  }

  async setSessionResolved(sessionId: string, resolved: boolean) {
    await SessionRetirementContext.consume(this)!.setProjectSessionResolved(sessionId, resolved);
  }

  setSessionLabels(sessionId: string, labelIds: readonly string[]) {
    return SessionManagementContext.consume(this)!.setSessionLabels(sessionId, labelIds);
  }

  deleteSession(sessionId: string) {
    return SessionRetirementContext.consume(this)!.deleteProjectSession(sessionId);
  }

  setSessionUnread(sessionId: string, unread: boolean) {
    if (!unread) this.sessions.peekSession(sessionId)?.markRead();
    return SessionManagementContext.consume(this)!.setSessionUnread(sessionId, unread);
  }

  sessionActivityTime(modified: string) {
    return formatRelativeSessionTime(modified, this.now);
  }
}
