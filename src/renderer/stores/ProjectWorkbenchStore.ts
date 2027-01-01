import {
  Store,
  batch,
  child,
  createStore,
  effect as reactiveEffect,
  untracked,
} from "r-state-tree";
import type { StoreEvent } from "../events/StoreEvent";
import type {
  AgentAvailabilitySnapshot,
  AgentAvailabilityState,
} from "../../contracts/pi/agent-availability-data";
import type { ReviewsStore } from "./ReviewsStore";
import type { ExtensionUiStore } from "./ExtensionUiStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import { describeError } from "../lib/error-details";
import {
  beginSessionSwitchMeasurement,
  type SessionSwitchPhase,
} from "../lib/session-switch-performance";
import { ClientContext } from "./context/ClientContext";
import type { SubmitProblem } from "./SubmitProblem";
import { CommandPaneStore } from "./CommandPaneStore";
import { SessionManagementContext } from "./context/SessionManagementContext";
import { SessionRegistryContext } from "./context/SessionRegistryContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";
import { ProjectSessionCreationContext } from "./context/ProjectSessionCreationContext";
import { SessionContinuationStore } from "./SessionContinuationStore";
import { ProjectOpenStore, type ProjectOpenResult } from "./ProjectOpenStore";
import type { WorkingDirectoryRetirementWorkflow } from "./WorkingDirectoryRetirementStore";
import { SessionPresentationStore, type PresentationSession } from "./SessionPresentationStore";

export interface ProjectWorkbenchStoreProps {
  retirement: WorkingDirectoryRetirementWorkflow;
  operations: SessionOperationCoordinatorStore;
  reviews(): ReviewsStore;
  extensionUi(): ExtensionUiStore;
  catalog: SessionCatalogStore;
  startCakeChat(prompt?: string): Promise<void>;
  presentationSession(): PresentationSession | undefined;
  /** Startup may restore a saved workspace mode only while its surface is uncovered. */
  canRestorePresentation(): boolean;
  presentationProjectPath(): string | undefined;
  originatingDirectory(): string | undefined;
  browserHost?: boolean;
  editorAvailable: boolean;
  onBrowserUnavailable?(): void;
  /** Retires manually resolved worktree sessions without redirecting a later selection. */
  onWorktreeSessionsResolved(
    sessionIds: readonly string[],
    projectPath: string,
    viewedSessionId?: string,
  ): Promise<void>;
  reconcileForkPreview(previewId: string, sessionId: string): void;
  discardForkPreview(previewId: string): void;
  /** The Project Session retained by the application shell as its active conversation. */
  activeSessionId(): string | undefined;
  /** Restores the focused pane's retained unsent session for this Project, when present. */
  restoreStagedSession?(projectPath: string): string | undefined;
  /** Selects a Project Session in the application shell. */
  selectSession(sessionId: string): void;
  /** Announces every navigation before its destination loads. */
  onNavigationStart?(): void;
  toggleProjectSidebar(): void;
  projectSidebarWidth(): number;
}

/** Coordinates accepted Project opens with Project Session and workbench presentation. */
export class ProjectWorkbenchStore extends Store<ProjectWorkbenchStoreProps> {
  readonly process = "renderer" as const;

  get client() {
    return ClientContext.consume(this)!;
  }
  agentAvailability: AgentAvailabilityState = "available";
  agentAvailabilityReason: string | undefined;
  error: string | undefined;
  errorDetails: string | undefined;
  /** Session context the current error belongs to; context-free errors are undefined. */
  private errorSessionId: string | undefined;
  private sessionOpenRevision = 0;
  /** The existing open revision owned by a user navigation, rather than startup authorization. */
  private pendingNavigationRevision: number | undefined;

  constructor(props: ProjectWorkbenchStore["props"]) {
    super(props);
    this.effect(() => {
      const id = this.activeSessionId;
      if (id) return untracked(() => this.props.catalog.retainArchiveSummary(id));
    });
    // A turn that finishes while its session stays selected was seen, so clear the
    // backend's finished-turn unread mark; a reminder the user set stays. Selecting an
    // already-unread session acknowledges nothing until the user leaves it.
    this.reaction(
      () => {
        const sessionId = this.activeSessionId;
        return { sessionId, unread: !!sessionId && !!this.props.catalog.find(sessionId)?.unread };
      },
      (current, previous) => {
        if (current.sessionId && current.sessionId === previous.sessionId && !previous.unread)
          void SessionManagementContext.consume(this)?.acknowledgeVisit(current.sessionId);
      },
    );
  }
  /** Transient navigation intent; loading runs independently of transcript motion. */
  openingSession: { sessionId: string; sourceSessionId: string | undefined } | undefined;
  private reopenAfterAgentRestart = false;

  private get reviews() {
    return this.props.reviews();
  }
  private get extensionUi() {
    return this.props.extensionUi();
  }

  @child
  get projectOpenStore(): ProjectOpenStore {
    return createStore(ProjectOpenStore, {
      operations: this.props.operations,
      projects: ProjectCatalogContext.consume(this)!,
      onOpening: () => {
        this.sessionOpenRevision += 1;
        this.openingSession = undefined;
        this.extensionUi.clear();
      },
      onAccepted: (result) => this.acceptProjectOpen(result),
    });
  }

  @child
  get presentationStore(): SessionPresentationStore {
    return createStore(SessionPresentationStore, {
      browserHost: this.props.browserHost,
      editorAvailable: this.props.editorAvailable,
      onBrowserUnavailable: this.props.onBrowserUnavailable,
      activeSession: this.props.presentationSession,
      activeSessionId: () => this.props.presentationSession()?.sessionId,
      activeSessionResolved: () => this.activeSessionResolved,
      projectPath: this.props.presentationProjectPath,
      originatingDirectory: this.props.originatingDirectory,
      reviews: this.props.reviews,
      dismissCommandPane: () => this.commandPaneStore.dismiss(),
      startCakeChat: this.props.startCakeChat,
      toggleProjectSidebar: this.props.toggleProjectSidebar,
      projectSidebarWidth: this.props.projectSidebarWidth,
    });
  }

  @child
  get commandPaneStore(): CommandPaneStore {
    return createStore(CommandPaneStore, {
      operations: this.props.operations,
      editorText: (entryId) =>
        this.session?.tree.find((entry) => entry.piId === entryId)?.editorText,
      setDraft: (value) =>
        this.activeSession?.conversationSessionStore.composerStore.draftStore.setText(value),
      requestComposerFocus: () =>
        this.activeSession?.conversationSessionStore.composerStore.draftStore.requestFocus(),
      reportError: (error) => this.setError(error),
    });
  }

  @child
  get sessionContinuationStore(): SessionContinuationStore {
    return createStore(SessionContinuationStore, {
      operations: this.props.operations,
      sessionContext: () => this.sessionContext(),
      sessionTitle: () => this.sessionTitle,
      closeCommandPane: () => this.commandPaneStore.close(),
      showPreview: (sessionId) => this.activateLoadedSession(sessionId),
      openSession: (previewId, sessionId, workingDirectory, isCurrent) =>
        this.openForkedSession(previewId, sessionId, workingDirectory, isCurrent),
      discardPreview: (previewId, sourceSessionId) => {
        if (this.activeSessionId === previewId) this.activateLoadedSession(sourceSessionId);
        this.props.discardForkPreview(previewId);
        this.sessionRegistry.removeSession(previewId);
      },
      reportError: (error) => this.setError(error),
    });
  }

  get isBusy() {
    return this.activeOperations.length > 0;
  }
  get activeOperations() {
    return this.props.operations.active("project-workbench");
  }

  get sessionRegistry() {
    return SessionRegistryContext.consume(this)!;
  }

  get activeSessionId() {
    return this.props.activeSessionId();
  }

  get activeSession() {
    return this.activeSessionId
      ? this.sessionRegistry.findSession(this.activeSessionId)
      : undefined;
  }

  get activeSessionResolved() {
    return this.activeSessionId
      ? this.props.catalog.find(this.activeSessionId)?.resolved === true
      : false;
  }

  get session() {
    return this.activeSession?.model;
  }

  /** False for an unsent session; Pi lists it only after its first message. */
  get activeSessionExists(): boolean {
    const sessionId = this.activeSessionId;
    return sessionId !== undefined && !this.sessionRegistry.pendingSessions.isTemporary(sessionId);
  }

  get sessionTitle() {
    const previewTitle =
      this.activeSessionId && this.sessionRegistry.forkPreviewTitle(this.activeSessionId);
    if (previewTitle) return previewTitle;
    const sessionId = this.sessionContext()?.sessionId;
    if (!sessionId) return "New chat";
    // The catalog doesn't list an unsent session, but it can already have a name.
    return (
      this.props.catalog.find(sessionId)?.title ??
      this.sessionRegistry.pendingSessions.conversation(sessionId)?.title ??
      "New chat"
    );
  }

  /** A Working Directory awaiting authorization must not materialize executable resources. */
  canObserveWorkingDirectory(workingDirectory: string) {
    return workingDirectory !== this.projectOpenStore.pendingAuthorizationPath;
  }

  integrationUnavailable(sessionId: string) {
    return this.props.catalog.integrationUnavailable(
      sessionId,
      this.sessionRegistry.peekSession(sessionId)?.model.integration,
    );
  }

  readOnlyIntegration(sessionId: string) {
    return this.props.catalog.readOnlyIntegration(
      sessionId,
      this.sessionRegistry.peekSession(sessionId)?.model.integration,
    );
  }

  /** `unselected`: the message was sent here before the person opened another session. */
  submitProblem(sessionId: string, unselected = false): SubmitProblem | undefined {
    if (this.integrationUnavailable(sessionId))
      return {
        message: "This session's integration is unavailable.",
        shown: this.readOnlyIntegration(sessionId) !== undefined,
      };
    if (!unselected && !this.isActiveSession(sessionId))
      // Using this pane selects it, so the message would only flash.
      return { message: "Select this session to send.", shown: true };
    if (this.sessionRegistry.isForkPreview(sessionId))
      return { message: "This fork is still being created.", shown: true };
    const session = this.sessionRegistry.findSession(sessionId);
    if (!session) return { message: "This session is still loading." };
    if (this.sessionRegistry.pendingSessions.isTemporary(sessionId)) return undefined;
    const command = session.conversationSessionStore.composerStore.draftStore.text
      .trim()
      .toLocaleLowerCase();
    const local = command === "/tree" || command === "/resources" || command === "/changelog";
    if (local || this.agentAvailability === "available") return undefined;
    return {
      message:
        this.agentAvailabilityReason ??
        (this.agentAvailability === "reloading"
          ? "The coding agent is restarting."
          : "The coding agent is unavailable."),
      // AgentAvailabilityNotice shows it with a way to restart the agent.
      shown: this.agentAvailability === "unavailable",
    };
  }

  /**
   * Reading settles when the user leaves a session, never on arrival, so the row they
   * clicked keeps its unread look and sidebar position while they read it.
   */
  changeSelectedSession(current: string | undefined, previous: string | undefined) {
    const management = SessionManagementContext.consume(this)!;
    if (previous) {
      this.sessionRegistry.peekSession(previous)?.depart();
      void management.acknowledgeVisit(previous);
    }
    if (current) management.beginVisit(current);
  }

  /** Closing the window ends the current visit too. */
  async acknowledgeSelectedSession() {
    const sessionId = this.activeSessionId;
    if (sessionId) await SessionManagementContext.consume(this)!.acknowledgeVisit(sessionId);
  }

  startOperation() {
    const operationId = this.props.operations.start("project-workbench");
    this.error = undefined;
    this.errorDetails = undefined;
    return operationId;
  }

  finishOperation(operationId: string) {
    this.props.operations.finish(operationId);
  }

  setError(error: unknown, context?: string, sessionId = this.activeSessionId) {
    const described = describeError(error, context);
    this.error = described.message;
    this.errorDetails = described.details;
    this.errorSessionId = sessionId;
  }

  /**
   * The workbench error as seen from one session context: an error raised while a
   * session was displayed belongs to that session only, and context-free errors
   * (project picking, startup) surface only where no session is displayed.
   */
  contextError(
    sessionId: string | undefined,
  ): { message: string; details: string | undefined } | undefined {
    if (!this.error || this.errorSessionId !== sessionId) return undefined;
    return { message: this.error, details: this.errorDetails };
  }

  /** Validate the saved layout cursor before exposing its composer or observing its transcript. */
  async restoreDesktopSession(sessionId: string) {
    const options = { signal: this.signal };
    const registry = this.sessionRegistry;
    let workingDirectory: string;
    if (registry.pendingSessions.isTemporary(sessionId)) {
      // Unsent drafts have no backend session. Their project must still be registered.
      const target = registry.findTarget(sessionId);
      if (!target) return false;
      const { projects } = await this.client.application.getState(options);
      if (!projects.some(({ path }) => path === target.workspacePath)) return false;
      workingDirectory = target.workspacePath;
    } else {
      const summary = await this.props.catalog.lookup(sessionId);
      if (!summary || summary.sessionId !== sessionId) return false;
      workingDirectory = summary.workingDirectory;
      if (!this.integrationUnavailable(sessionId))
        await this.client.projectSessions.open({ sessionId, workingDirectory }, options);
    }
    registry.load(sessionId, workingDirectory).showPresentation("normal");
    this.projectOpenStore.activate(workingDirectory);
    return true;
  }

  /** Restore history without authorizing its checkout as a new Project. */
  async initialize(selection?: { workspacePath: string; sessionId: string }) {
    if (selection) {
      this.projectOpenStore.activate(selection.workspacePath);
      if (!this.sessionRegistry.findSession(selection.sessionId))
        this.sessionRegistry.load(selection.sessionId, selection.workspacePath);
      else this.sessionRegistry.observationRetention.retain(selection.sessionId);
    }
    const path = this.projectOpenStore.projectPath;
    if (!path) return;
    const sessionId = this.activeSessionId;
    const temporary = sessionId
      ? this.sessionRegistry.pendingSessions.isTemporary(sessionId)
      : true;
    if (sessionId && !temporary) {
      const revision = ++this.sessionOpenRevision;
      try {
        const summary = await this.props.catalog.lookup(sessionId);
        if (this.signal.aborted || revision !== this.sessionOpenRevision) return;
        if (!summary) throw new Error(`Cake could not find session ${sessionId}`);
        // Resolved history needs no runtime. Live acquisition opens through the owning
        // Project rather than registering the checkout as a new Project.
        if (summary.resolved) await this.openSessionTarget(sessionId, false, true);
        else
          await this.projectOpenStore.inspectPath(summary.projectPath, {
            sessionId,
            restoring: true,
          });
      } catch (error) {
        if (!this.signal.aborted && revision === this.sessionOpenRevision)
          this.setError(error, "Opening Project Session", sessionId);
      }
      return;
    }
    await this.projectOpenStore.initialize({
      path,
      newSession: temporary,
      sessionId,
      stagedSession: temporary && sessionId !== undefined,
    });
  }

  async renameProject(path: string, name: string) {
    try {
      await this.client.workspaces.renameProject(path, name, { signal: this.signal });
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  /** What Delete Resolved Worktrees would delete now, and what it would keep and why. */
  inspectResolvedWorktrees(path: string) {
    return this.client.managedWorktrees.inspectResolvedForProject(path, { signal: this.signal });
  }

  async deleteResolvedWorktrees(path: string) {
    try {
      const plan = await this.inspectResolvedWorktrees(path);
      if (this.signal.aborted || !(await this.props.retirement.prepare(plan.workingDirectories)))
        return false;
      const result = await this.client.managedWorktrees.discardResolvedForProject(path, {
        signal: this.signal,
      });
      if (this.signal.aborted) return false;
      // The confirmation already showed what is kept. Report only what changed since.
      const shown = new Map(plan.retained.map((kept) => [kept.workingDirectory, kept.message]));
      const failures = result.failures.filter(
        (failure) => shown.get(failure.workingDirectory) !== failure.message,
      );
      if (failures.length > 0) {
        this.setError(
          new Error(
            failures
              .map(({ kind, workingDirectory, message }) => {
                const label =
                  kind === "protected"
                    ? "Protected"
                    : kind === "ambiguous"
                      ? "Needs verification"
                      : "Retry cleanup";
                return `${label} — ${workingDirectory}: ${message}`;
              })
              .join("\n"),
          ),
          "Deleting resolved worktrees",
        );
        return false;
      }
      return true;
    } catch (error) {
      if (!this.signal.aborted) this.setError(error, "Deleting resolved worktrees");
      return false;
    }
  }

  openSubjectSession(path: string, sessionId: string) {
    this.showTemporarySession(path, sessionId, true);
  }

  async startNewSession(path = this.projectOpenStore.projectPath) {
    if (
      this.activeSession &&
      this.activeSession.workspacePath === path &&
      !this.sessionRegistry.pendingSessions.subject(this.activeSession.sessionId) &&
      this.sessionRegistry.pendingSessions.isStaged(this.activeSession.sessionId)
    ) {
      this.activeSession.conversationSessionStore.composerStore.draftStore.requestFocus();
      return;
    }
    if (!path) {
      await this.projectOpenStore.chooseProject();
      return;
    }
    const stagedSessionId = this.props.restoreStagedSession?.(path);
    if (stagedSessionId) {
      this.projectOpenStore.cancelPending();
      this.props.selectSession(stagedSessionId);
      this.showLoadedSession(stagedSessionId);
      return;
    }
    const sessionId = crypto.randomUUID();
    if (path === this.projectOpenStore.projectPath)
      this.showTemporarySession(path, sessionId, true);
    else
      await this.projectOpenStore.inspectPath(path, {
        newSession: true,
        sessionId,
        stagedSession: true,
      });
  }

  async resolveWorktreeWorkspace(
    workspacePath: string,
    options: { initiatingSessionId: string; workingDirectoryRetired?: boolean },
  ) {
    const viewedSessionId = this.props.activeSessionId();
    if (!options.workingDirectoryRetired && !(await this.props.retirement.prepare([workspacePath])))
      return;
    try {
      const result = await this.client.projectSessions.resolveWorkingDirectory(
        { workingDirectory: workspacePath },
        { signal: this.signal },
      );
      if (this.signal.aborted) return;
      // Resolving a Working Directory can archive several sessions. Only replace the
      // visible conversation when the session whose action started this workflow is
      // still focused; a sibling selected while resolution was in flight must stay put.
      if (
        viewedSessionId === options.initiatingSessionId &&
        this.props.activeSessionId() === viewedSessionId
      )
        await this.props.onWorktreeSessionsResolved(
          result.resolvedSessionIds,
          result.projectPath,
          viewedSessionId,
        );
      if (this.signal.aborted) return;
      const messages = [
        ...result.failures.map((failure) => failure.message),
        ...result.cleanupFailures.flatMap((failure) =>
          failure.cleanupFailures.map(
            (cleanup) =>
              `Sessions resolved; Cake kept ${cleanup.workingDirectory}: ${cleanup.message}`,
          ),
        ),
      ];
      if (messages.length > 0)
        this.setError(new Error(messages.join("\n")), "Resolving Working Directory");
    } catch (error) {
      if (!this.signal.aborted) this.setError(error, "Resolving Working Directory");
    }
  }

  /** Switches a session to VS Code without changing the window's focused conversation. */
  async showSessionEditor(sessionId: string) {
    const session = this.sessionRegistry.findSession(sessionId);
    if (!session || this.props.catalog.find(sessionId)?.resolved)
      throw new Error("Cake could not open VS Code for that Project Session");
    this.presentationStore.requireEditor();
    if (this.activeSessionId === sessionId) {
      await this.presentationStore.openIde();
      return;
    }
    session.showWorkspaceChatSidebar();
    session.showPresentation("vscode");
  }

  private showTemporarySession(
    path: string,
    sessionId: string,
    staged = false,
    acceptedProjectOpen = false,
  ) {
    this.sessionOpenRevision += 1;
    this.openingSession = undefined;
    if (!acceptedProjectOpen) this.projectOpenStore.cancelPending();
    const session = staged
      ? this.sessionRegistry.pendingSessions.prepareStaged(path, sessionId)
      : this.sessionRegistry.pendingSessions.prepare(path, sessionId);
    this.presentationStore.suspend();
    this.projectOpenStore.activate(path);
    this.props.selectSession(sessionId);
    this.extensionUi.clear();
    this.commandPaneStore.dismiss();
    session.conversationSessionStore.composerStore.draftStore.requestFocus();
    void ProjectSessionCreationContext.consume(this)!.loadStagedCommands(sessionId);
  }

  openSession(sessionId: string) {
    return this.openSessionTarget(sessionId, false);
  }

  /** Promote the fork after validation; its visible pane then attaches its transcript. */
  async openForkedSession(
    previewId: string,
    sessionId: string,
    workingDirectory: string,
    isCurrent: () => boolean,
  ) {
    const session = this.sessionRegistry.load(sessionId, workingDirectory);
    await Promise.all([
      this.client.projectSessions.open({ sessionId, workingDirectory }, { signal: this.signal }),
      this.props.catalog.lookup(sessionId),
    ]);
    if (!isCurrent() || this.signal.aborted) return;
    const preview = this.sessionRegistry.findSession(previewId);
    if (!preview) return;
    const draft = preview.conversationSessionStore.composerStore.draftStore;
    batch(() => {
      session.conversationSessionStore.composerStore.draftStore.restore(
        draft.text,
        draft.submissionAttachments,
      );
      session.transcriptContinuityKey = previewId;
      session.replacesForkPreview = true;
      session.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition(
        preview.conversationSessionStore.chatStore.transcriptInteraction.transcriptScrollPosition,
      );
      this.props.reconcileForkPreview(previewId, sessionId);
      this.sessionRegistry.removeSession(previewId);
      if (this.activeSessionId === sessionId) this.showLoadedSession(sessionId);
    });
  }

  private async openSessionTarget(
    sessionId: string,
    acceptedProjectOpen: boolean,
    restoring = false,
  ) {
    const revision = ++this.sessionOpenRevision;
    this.pendingNavigationRevision = restoring ? undefined : revision;
    const release = this.props.catalog.retainArchiveSummary(sessionId);
    const phase = beginSessionSwitchMeasurement(
      sessionId,
      revision,
      acceptedProjectOpen ? "project-open" : "navigation",
    );
    try {
      return await this.loadSessionTarget(
        sessionId,
        acceptedProjectOpen,
        revision,
        phase,
        restoring,
      );
    } catch (error) {
      phase("failed");
      // Warm navigation is already visible while its metadata request completes.
      if (this.signal.aborted || revision !== this.sessionOpenRevision) return false;
      if (
        this.activeSessionId === sessionId &&
        this.sessionRegistry.peekSession(sessionId)?.model.sessionFile
      ) {
        this.setError(error, "Opening Project Session", sessionId);
        return false;
      }
      throw error;
    } finally {
      release();
      if (this.pendingNavigationRevision === revision) this.pendingNavigationRevision = undefined;
      phase(
        this.signal.aborted || revision !== this.sessionOpenRevision ? "superseded" : "finished",
      );
    }
  }

  private async loadSessionTarget(
    sessionId: string,
    acceptedProjectOpen: boolean,
    revision: number,
    phase: (phase: SessionSwitchPhase) => void,
    restoring: boolean,
  ) {
    const sourceSessionId = this.activeSessionId;
    this.openingSession = undefined;
    if (!acceptedProjectOpen) this.projectOpenStore.cancelPending();
    const existingSession = this.sessionRegistry.findSession(sessionId);
    if (existingSession?.isForkPreview) {
      this.activateLoadedSession(sessionId);
      phase("selected");
      return true;
    }
    if (existingSession) existingSession.model.observationError = undefined;
    const hydrated = Boolean(existingSession?.model.sessionFile);
    const alreadyActive = this.activeSessionId === sessionId;
    this.error = undefined;
    this.errorDetails = undefined;
    this.errorSessionId = undefined;
    // A retained transcript needs no metadata round trip before it can be read
    // or edited. Keep authoritative lookup and backend validation below.
    if (hydrated && !alreadyActive) {
      // Native pointer focus can run after microtasks. Select at the next frame
      // so it cannot overwrite the destination composer's mount-time autofocus.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (this.signal.aborted || revision !== this.sessionOpenRevision) return false;
      this.activateLoadedSession(sessionId);
      phase("selected");
    }
    if (
      !existingSession ||
      (!this.sessionRegistry.pendingSessions.isTemporary(sessionId) &&
        !this.sessionRegistry.pendingSessions.canCreateRuntime(sessionId))
    ) {
      phase("lookup-start");
      await this.props.catalog.lookup(sessionId);
      phase("lookup-end");
      if (this.signal.aborted || revision !== this.sessionOpenRevision) return false;
    }
    const summary = this.props.catalog.find(sessionId);
    const workspacePath = summary?.workingDirectory ?? existingSession?.workspacePath;
    if (!workspacePath) throw new Error(`Cake could not find session ${sessionId}`);
    if (
      alreadyActive &&
      workspacePath === this.projectOpenStore.projectPath &&
      sessionId === this.session?.sessionId &&
      (this.sessionRegistry.pendingSessions.isTemporary(sessionId) ||
        Boolean(existingSession?.model.sessionFile))
    ) {
      const preserveEditor = this.hasCurrentVisibleEditor(sessionId, workspacePath);
      if (!restoring) {
        this.props.selectSession(sessionId);
        if (!preserveEditor) this.presentationStore.restore();
      }
      phase("selected");
      return;
    }
    if (existingSession && this.sessionRegistry.pendingSessions.isTemporary(sessionId)) {
      this.activateLoadedSession(sessionId);
      phase("selected");
      return;
    }
    if (this.integrationUnavailable(sessionId)) {
      if (!existingSession) this.sessionRegistry.load(sessionId, workspacePath);
      if (!restoring) this.activateLoadedSession(sessionId);
      phase("selected");
      return true;
    }
    if (!hydrated && existingSession) this.sessionRegistry.observationRetention.retain(sessionId);
    this.openingSession = { sessionId, sourceSessionId };
    try {
      // An evicted command-only identity has no transcript for main to validate.
      // Its new observation must recreate/retain the empty runtime before open.
      if (
        existingSession &&
        !hydrated &&
        this.sessionRegistry.pendingSessions.canCreateRuntime(sessionId)
      ) {
        phase("hydration-start");
        const ready = await this.waitForCommandOnlyRuntime(sessionId, revision);
        phase("hydration-end");
        if (!ready || this.signal.aborted || revision !== this.sessionOpenRevision) return;
      }
      phase("validation-start");
      await this.client.projectSessions.open(
        { sessionId, workingDirectory: workspacePath },
        { signal: this.signal },
      );
      phase("validation-end");
      if (this.signal.aborted || revision !== this.sessionOpenRevision) return;
      if (!existingSession) this.sessionRegistry.load(sessionId, workspacePath);
      if (!hydrated) {
        if (!restoring) this.activateLoadedSession(sessionId);
        phase("selected");
      }
      ProjectCatalogContext.consume(this)!.register(
        this.props.catalog.projectPathFor(workspacePath),
      );
    } catch (error) {
      phase("failed");
      if (!this.signal.aborted && revision === this.sessionOpenRevision)
        this.setError(error, "Opening Project Session", this.activeSessionId ?? sessionId);
      return false;
    } finally {
      if (revision === this.sessionOpenRevision) this.openingSession = undefined;
    }
  }

  private hasCurrentVisibleEditor(sessionId: string, workingDirectory: string) {
    return (
      this.activeSessionId === sessionId &&
      this.projectOpenStore.projectPath === workingDirectory &&
      this.activeSession?.presentationMode === "vscode" &&
      this.presentationStore.embeddedEditorStore.visible
    );
  }

  private activateLoadedSession(sessionId: string) {
    const session = this.sessionRegistry.findSession(sessionId);
    // Capture the source identity before selection makes the target appear current.
    const preserveEditor =
      session !== undefined && this.hasCurrentVisibleEditor(sessionId, session.workspacePath);
    batch(() => {
      this.props.selectSession(sessionId);
      this.showLoadedSessionTarget(sessionId, true, preserveEditor);
    });
  }

  /** A command-only identity needs an empty runtime before main can validate its ID. */
  private waitForCommandOnlyRuntime(sessionId: string, revision: number): Promise<boolean> {
    const model = this.sessionRegistry.peekSession(sessionId)?.model;
    if (model?.readyForCommands) return Promise.resolve(true);
    if (model?.lifecycleError) return Promise.reject(new Error(model.lifecycleError));
    if (this.signal.aborted) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (ready: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        this.signal.removeEventListener("abort", abort);
        dispose();
        if (error) reject(new Error(error));
        else resolve(ready);
      };
      const abort = () => finish(false);
      this.signal.addEventListener("abort", abort, { once: true });
      const dispose = reactiveEffect(() => {
        const current = this.sessionRegistry.peekSession(sessionId)?.model;
        if (revision !== this.sessionOpenRevision) queueMicrotask(() => finish(false));
        else if (current?.readyForCommands) queueMicrotask(() => finish(true));
        else if (current?.lifecycleError)
          queueMicrotask(() => finish(false, current.lifecycleError));
      });
    });
  }

  showLoadedSession(sessionId: string) {
    // Explicit pane navigation supersedes an earlier async open, including bootstrap.
    this.sessionOpenRevision += 1;
    this.openingSession = undefined;
    return this.showLoadedSessionTarget(sessionId, false, false);
  }

  private showLoadedSessionTarget(
    sessionId: string,
    acceptedProjectOpen: boolean,
    preserveEditor: boolean,
  ) {
    const session = this.sessionRegistry.findSession(sessionId);
    // An identity-only registry entry must not replace the visible session.
    if (!session) return false;
    if (!acceptedProjectOpen) this.projectOpenStore.cancelPending();
    this.sessionRegistry.observationRetention.retain(sessionId);
    if (!preserveEditor) this.presentationStore.suspend();
    this.projectOpenStore.activate(session.workspacePath);
    if (!preserveEditor) this.presentationStore.restore();
    this.extensionUi.clear();
    this.commandPaneStore.dismiss();
    session.conversationSessionStore.composerStore.draftStore.requestFocus();
    void ProjectSessionCreationContext.consume(this)!.loadStagedCommands(sessionId);
    return true;
  }

  private async acceptProjectOpen(result: ProjectOpenResult) {
    if (this.signal.aborted) return;
    if (result.restoring) {
      // Startup authorizes the retained conversation; it is not a new visit.
      // In particular it must not dismiss Settings opened while inspection ran.
      const session = result.sessionId && this.sessionRegistry.findSession(result.sessionId);
      if (!session || result.sessionId !== this.activeSessionId) return;
      if (result.kind === "new-session")
        await ProjectSessionCreationContext.consume(this)!.loadStagedCommands(session.sessionId);
      else await this.openSessionTarget(session.sessionId, true, true);
      if (
        this.props.canRestorePresentation() &&
        !this.presentationStore.embeddedEditorStore.visible &&
        !this.presentationStore.browserStore.visible
      )
        this.presentationStore.restore();
      return;
    }
    this.commandPaneStore.dismiss();
    const targetSessionId =
      result.kind === "project"
        ? (result.sessionId ??
          this.props.catalog.projectSessions(result.path).find((session) => !session.resolved)
            ?.sessionId)
        : undefined;
    // Reauthorizing the retained target must not cancel an editor the user already opened.
    if (!targetSessionId || !this.hasCurrentVisibleEditor(targetSessionId, result.path))
      this.presentationStore.suspend();
    if (result.kind === "new-session") {
      this.showTemporarySession(
        result.path,
        result.sessionId ?? crypto.randomUUID(),
        result.stagedSession,
        true,
      );
      return;
    }
    if (targetSessionId) await this.openSessionTarget(targetSessionId, true);
    else this.showTemporarySession(result.path, crypto.randomUUID(), true, true);
  }

  /** Restores input focus without exposing the active session's composer implementation. */
  requestComposerFocus() {
    this.activeSession?.conversationSessionStore.composerStore.draftStore.requestFocus();
  }

  /** Keeps an open that has not landed from replacing a later choice. */
  cancelPendingNavigation() {
    if (this.pendingNavigationRevision !== this.sessionOpenRevision) return;
    this.sessionOpenRevision += 1;
    this.pendingNavigationRevision = undefined;
    this.openingSession = undefined;
  }

  dismissSecondarySurfaces(options?: { preserveEditorContext?: boolean }) {
    this.props.onNavigationStart?.();
    this.cancelPendingNavigation();
    this.sessionContinuationStore.cancelPrompt();
    this.commandPaneStore.dismiss();
    this.presentationStore.suspend(options);
  }

  sessionContext() {
    if (!this.projectOpenStore.projectPath || !this.session || this.activeSession?.isForkPreview)
      return undefined;
    const summary = this.props.catalog.find(this.session.sessionId);
    const managedWorktree = this.props.catalog.managedWorktree(this.projectOpenStore.projectPath);
    return {
      workspacePath: this.projectOpenStore.projectPath,
      projectPath:
        summary?.projectPath ??
        managedWorktree?.projectPath ??
        this.props.catalog.projectPathFor(this.projectOpenStore.projectPath),
      sessionId: this.session.sessionId,
      canBranchFromCurrentWorktree:
        managedWorktree !== undefined &&
        ["active", "landed"].includes(managedWorktree.state ?? "active"),
    };
  }

  async restartPi() {
    if (!this.projectOpenStore.projectPath) return;
    try {
      await this.client.workspaces.restartPi(this.projectOpenStore.projectPath, {
        signal: this.signal,
      });
    } catch (error) {
      if (!this.signal.aborted) this.setError(error);
    }
  }

  isActiveSession(sessionId: string) {
    return this.activeSessionId === sessionId;
  }

  receive(event: StoreEvent) {
    this.projectOpenStore.receive(event);
    this.presentationStore.receive(event);
    if (event.type === "agent-availability-changed") {
      if (
        event.workingDirectory &&
        event.workingDirectory !== this.projectOpenStore.projectPath &&
        event.workingDirectory !== this.projectOpenStore.pendingAuthorizationPath
      )
        return;
      this.agentAvailability = event.availability.state;
      this.agentAvailabilityReason = event.availability.reason;
      if (event.availability.state === "unavailable") {
        this.sessionOpenRevision += 1;
        this.openingSession = undefined;
        this.reopenAfterAgentRestart = Boolean(
          this.projectOpenStore.projectPath &&
          this.session &&
          !this.activeSession?.isForkPreview &&
          !this.sessionRegistry.pendingSessions.isTemporary(this.session.sessionId),
        );
        this.projectOpenStore.cancelPending();
        this.props.operations.reset();
        this.sessionContinuationStore.reset();
      }
      if (
        event.availability.state === "available" &&
        this.reopenAfterAgentRestart &&
        this.projectOpenStore.projectPath &&
        this.session
      ) {
        this.reopenAfterAgentRestart = false;
        void this.initialize();
      }
      return;
    }
    if (event.type === "interview-requested") return;
    if (event.type === "changelog-received") {
      return;
    }
    if (event.type === "ui-requested") return;
    if (event.type === "operation-completed") {
      if (this.activeOperations.includes(event.operationId)) {
        this.finishOperation(event.operationId);
      }
      return;
    }
    if (event.type === "operation-failed") {
      if (!event.operationId || !this.activeOperations.includes(event.operationId)) return;
      this.finishOperation(event.operationId);
      this.error = event.message;
      this.errorDetails = event.details ?? event.message;
      this.errorSessionId = this.activeSessionId;
    }
  }

  applyAgentAvailability(snapshot: AgentAvailabilitySnapshot) {
    const workingDirectory =
      this.projectOpenStore.projectPath ?? this.projectOpenStore.pendingAuthorizationPath;
    const availability =
      snapshot.workingDirectories.find((entry) => entry.workingDirectory === workingDirectory)
        ?.availability ?? snapshot.global;
    const event = {
      type: "agent-availability-changed",
      availability,
      ...(workingDirectory ? { workingDirectory } : null),
    } as const;
    this.extensionUi.receive(event);
    this.activeSession?.receive(event);
    this.receive(event);
  }
}
