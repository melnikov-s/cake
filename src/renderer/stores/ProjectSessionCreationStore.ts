import type { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { Store, child, createStore, effect as reactiveEffect, observable } from "r-state-tree";
import type { ProjectSessionStartInput } from "../../contracts/project-sessions/project-session-data";
import type { Attachment, ChatConfiguration } from "../../contracts/conversations/session-contract";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import type { ComposerDeliveryInput } from "./ConversationComposerStore";
import { isPiSelection } from "../../contracts/model-presets/cake-model-selection";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { integrationOff } from "../lib/integration-off";
import { ClientContext } from "./context/ClientContext";
import { ProjectPendingSessionsContext } from "./context/ProjectPendingSessionsContext";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionOperationCoordinatorStore } from "./SessionOperationCoordinatorStore";
import { SessionRegistryContext } from "./context/SessionRegistryContext";
import { ProjectSessionNavigationContext } from "./context/ProjectSessionNavigationContext";
import { ProjectOpenContext } from "./context/ProjectOpenContext";
import { WorktreeCreationStore, type WorktreeDraftChoice } from "./WorktreeCreationStore";

function firstSkillCommand(text: string) {
  return /^\s*\/(skill:[^\s]+)/.exec(text)?.[1];
}

/** A start also waits for the Project's setup command, which can take minutes. */
const GIT_CHECK_HOLD_LIMIT_MS = 5_000;

export interface CreatePromptedProjectSessionInput {
  purpose?: SessionPurpose;
  todoId?: string;
  inputRefs?: readonly string[];
  workspacePath: string;
  name: string;
  initialPrompt: string;
  model?: ChatConfiguration;
  worktreeName?: string;
  markdown?: boolean;
}

export interface CreateDraftProjectSessionInput {
  workspacePath: string;
  name: string;
  initialPrompt: string;
  model?: ChatConfiguration;
}

export interface ProjectSessionCreationResult {
  workspacePath: string;
  sessionId: string;
  managedWorktree?: WorktreeRecord;
}

export interface ProjectSessionCreationStoreProps {
  operations: SessionOperationCoordinatorStore;
  catalog: SessionCatalogStore;
  defaultConfiguration?(): ChatConfiguration | undefined;
  /** Why the default's integration refused it, and how to ask again. */
  defaultProblem?(): string | undefined;
  checkDefault?(): Promise<void>;
  reportError(error: unknown): void;
}

/** Owns staged activation and background Project Session creation policy. */
export class ProjectSessionCreationStore extends Store<ProjectSessionCreationStoreProps> {
  private get client() {
    return ClientContext.consume(this)!;
  }

  private get registry() {
    return SessionRegistryContext.consume(this)!;
  }

  private get pending() {
    return ProjectPendingSessionsContext.consume(this)!;
  }

  @child
  get worktrees(): WorktreeCreationStore {
    return createStore(WorktreeCreationStore, {
      operations: this.props.operations,
      catalog: this.props.catalog,
      relocateTemporarySession: (sessionId, workspacePath) => {
        this.holdGitChecks(sessionId);
        this.pending.relocate(sessionId, workspacePath);
        if (ProjectSessionNavigationContext.consume(this)!.activeSessionId === sessionId)
          ProjectOpenContext.consume(this)!.activate(workspacePath);
      },
      onSelectionChanged: (sessionId) => void this.loadStagedCommands(sessionId),
      reportError: this.props.reportError,
    });
  }

  /** Continuation forks can open their checkout before background setup finishes. */
  async createContinuationWorktree(projectPath: string, name: string, baseWorktreePath?: string) {
    const record = await this.worktrees.create(projectPath, {
      name,
      baseWorktreePath,
      backgroundSetup: true,
    });
    return record.worktreePath;
  }

  /** Creates a cataloged renderer draft without acquiring a Pi runtime. */
  async createDraftSession(input: CreateDraftProjectSessionInput) {
    const sessionId = await this.createDraft(
      input.workspacePath,
      input.name,
      input.initialPrompt,
      input.model,
    );
    return { workspacePath: input.workspacePath, sessionId };
  }

  /**
   * Owns the managed-checkout-then-session-start sequence used by application controls.
   * A requested checkout must succeed before session creation; it never falls back to the Project
   * root. Main owns rollback of failed checkout creation, while this Store owns pending renderer
   * cleanup when session start fails.
   */
  async createPromptedSession(
    input: CreatePromptedProjectSessionInput,
  ): Promise<ProjectSessionCreationResult> {
    const integration = input.model?.integration;
    if (input.worktreeName && integration && integration !== "pi") {
      // A cloud workspace never gets a local checkout, even an unused one.
      const integrations = ModelCatalogContext.consume(this)!.integrations;
      if (!integrations.loaded) await integrations.load();
      if (integrations.available(integration)?.capabilities?.remoteWorkspace)
        throw new Error(`${integration} runs in a cloud workspace; omit worktreeName.`);
    }
    const managedWorktree = input.worktreeName
      ? await this.worktrees.create(input.workspacePath, {
          name: input.worktreeName,
          backgroundSetup: true,
        })
      : undefined;
    const workspacePath = managedWorktree?.worktreePath ?? input.workspacePath;
    const sessionId = await this.createPrompted(
      workspacePath,
      input.name,
      input.initialPrompt,
      input.model,
      input.markdown !== false,
      input.inputRefs,
      input.todoId,
      input.purpose ?? "delegated",
    );
    return managedWorktree
      ? { workspacePath, sessionId, managedWorktree }
      : { workspacePath, sessionId };
  }

  async createDraft(
    path: string,
    name: string,
    initialPrompt: string,
    configuration?: ChatConfiguration,
    attachments: Attachment[] = [],
  ) {
    const sessionId = crypto.randomUUID();
    this.pending.prepare(path, sessionId);
    const conversation = this.pending.conversation(sessionId)!;
    conversation.setName(name);
    if (configuration) conversation.setConfiguration(configuration);
    try {
      await this.pending.createDraft(sessionId, initialPrompt, attachments);
      this.signal.throwIfAborted();
      return sessionId;
    } catch (error) {
      if (!this.signal.aborted) this.registry.removeSession(sessionId);
      throw error;
    }
  }

  async createPrompted(
    path: string,
    name: string,
    initialPrompt: string,
    configuration?: ChatConfiguration,
    renderUserMessageAsMarkdown = true,
    inputRefs: readonly string[] = [],
    todoId?: string,
    purpose: SessionPurpose = "user",
  ) {
    const sessionId = crypto.randomUUID();
    this.pending.prepare(path, sessionId);
    const conversation = this.pending.conversation(sessionId)!;
    conversation.setName(name);
    if (configuration) conversation.setConfiguration(configuration);
    const input: ProjectSessionStartInput = {
      purpose,
      ...(todoId ? { todoId } : null),
      sessionId,
      workingDirectory: path,
      text: initialPrompt,
      renderUserMessageAsMarkdown,
      attachments: inputRefs.map((reference) => ({
        kind: "forwarded-input",
        name: "Attachment",
        reference,
      })),
      name,
      ...(configuration ? { configuration } : null),
    };
    this.pending.projectSubmission(sessionId, name);
    try {
      await this.client.projectSessions.start(input, { signal: this.signal });
      this.signal.throwIfAborted();
      this.pending.materialize(sessionId, path);
      return sessionId;
    } catch (error) {
      if (!this.signal.aborted) this.registry.removeSession(sessionId);
      throw error;
    }
  }

  configureDraftActivation(sessionId: string, choice: WorktreeDraftChoice) {
    this.worktrees.select(sessionId, choice);
  }

  choice(sessionId: string) {
    return this.worktrees.choice(sessionId);
  }

  candidates(sessionId: string) {
    const session = this.registry.findSession(sessionId);
    if (!session) return [];
    const projectPath = this.props.catalog.projectPathFor(session.workspacePath);
    return this.worktrees.candidates(projectPath);
  }

  loadStagedCommands(sessionId: string) {
    const session = this.registry.findSession(sessionId);
    if (!session || !this.pending.isTemporary(sessionId)) return;
    const request = this.request(sessionId);
    if (request?.needsModelSelection || (request?.configuration?.integration ?? "pi") !== "pi")
      return;
    const choice = this.choice(sessionId);
    const candidate =
      choice.kind === "reuse"
        ? choice.worktreePath
        : choice.kind === "new"
          ? choice.baseWorktreePath
          : undefined;
    const path =
      candidate && this.candidates(sessionId).some((record) => record.worktreePath === candidate)
        ? candidate
        : session.workspacePath;
    return session.stagedCommandStore.load(path);
  }

  private async prepare(sessionId: string, firstUserMessage: string) {
    const session = this.registry.findSession(sessionId);
    if (!session || !this.pending.isTemporary(sessionId)) return true;
    // A cloud workspace never gets a local checkout; only the Draft choice still applies.
    if (session.remoteWorkspace) return this.worktrees.choice(sessionId).kind !== "draft";
    const projectPath = this.props.catalog.projectPathFor(session.workspacePath);
    return this.worktrees.prepare(
      sessionId,
      projectPath,
      firstUserMessage,
      this.pending.savedRecord(sessionId)?.title ?? this.pending.conversation(sessionId)?.name,
    );
  }

  private async validateFirstSkill(sessionId: string, path: string, command: string) {
    const session = this.registry.findSession(sessionId);
    if (!session) return false;
    await session.stagedCommandStore.load(path);
    if (session.signal.aborted || !this.pending.isTemporary(sessionId)) return false;
    session.stagedCommandStore.requireSkill(path, command);
    return true;
  }

  async activateSavedDraft(sessionId: string, choice?: WorktreeDraftChoice) {
    const saved = this.pending.savedRecord(sessionId);
    if (saved?.status !== "saved") return false;
    if (choice?.kind === "draft") return false;
    if (choice) this.configureDraftActivation(sessionId, choice);
    try {
      if (!(await this.prepare(sessionId, saved.text)) || this.signal.aborted) return false;
      const prepared = this.request(sessionId);
      if (!prepared || prepared.needsModelSelection) return false;
      const skill = firstSkillCommand(saved.text);
      if (skill) {
        try {
          if (!(await this.validateFirstSkill(sessionId, prepared.path, skill))) return false;
        } catch (error) {
          this.registry
            .findSession(sessionId)
            ?.conversationSessionStore.composerStore.reportError(error);
          return false;
        }
      }
      const activated = await this.client.savedDrafts.activate(
        {
          sessionId,
          expectedRevision: saved.revision,
          workingDirectory: prepared.path,
        },
        { signal: this.signal },
      );
      if (this.signal.aborted) return false;
      this.pending.markActivated(activated.record);
      return true;
    } finally {
      this.releaseGitChecks(sessionId);
    }
  }

  private readonly preparing = observable(new Map<string, Promise<boolean>>());
  /** How many messages are starting each session. */
  private readonly starting = observable(new Map<string, number>());
  private readonly gitCheckHolds = observable(new Map<string, ReturnType<typeof setTimeout>>());

  /**
   * Whether a session that moved to its checkout is still starting there. Reading that
   * checkout's changes and landing status runs dozens of Git processes, which would slow the
   * start several times over.
   */
  holdsGitChecks(sessionId: string) {
    return this.gitCheckHolds.has(sessionId);
  }

  private holdGitChecks(sessionId: string) {
    this.releaseGitChecks(sessionId);
    this.gitCheckHolds.set(
      sessionId,
      setTimeout(() => this.releaseGitChecks(sessionId), GIT_CHECK_HOLD_LIMIT_MS),
    );
  }

  private releaseGitChecks(sessionId: string) {
    clearTimeout(this.gitCheckHolds.get(sessionId));
    this.gitCheckHolds.delete(sessionId);
  }

  async start(sessionId: string, input: ComposerDeliveryInput) {
    if (this.pending.savedRecord(sessionId)?.status === "activating")
      throw new Error("This saved Draft is already starting; check the transcript before retrying");
    if (this.pending.isDraft(sessionId))
      throw new Error("Activate this saved Draft before sending a new message");
    const pending = this.request(sessionId);
    if (!pending || pending.needsModelSelection) return false;
    this.pending.projectSubmission(sessionId, input.text);
    this.starting.set(sessionId, (this.starting.get(sessionId) ?? 0) + 1);
    // This submission owns one transient request. Pi remains the durable title authority.
    // Start before checkout preparation, and never await naming on the prompt's critical path.
    const namingController = new AbortController();
    const namingSignal = AbortSignal.any([this.signal, namingController.signal]);
    const titleWork =
      !pending.name && input.text.trim() && !input.text.startsWith("/")
        ? Promise.resolve()
            .then(() =>
              this.client.workspaces.generateSessionTitle(input.text, { signal: namingSignal }),
            )
            .then((title) => {
              if (!title || namingSignal.aborted) return undefined;
              const conversation = this.pending.conversation(sessionId);
              if (conversation && !conversation.name) conversation.setFallbackTitle(title);
              return title;
            })
            // Main logs exhausted naming failures; they must not block the first prompt.
            .catch(() => undefined)
        : undefined;
    /** Ends this submission without a session. Another message may still be starting it. */
    const stop = () => {
      namingController.abort();
      if (!this.signal.aborted && this.starting.get(sessionId) === 1)
        this.pending.cancelSubmission(sessionId);
      return false as const;
    };
    try {
      // A second message waits for the checkout that the first one is creating.
      const preparing = this.preparing.get(sessionId) ?? this.prepare(sessionId, input.text);
      this.preparing.set(sessionId, preparing);
      const ready = await preparing.finally(() => this.preparing.delete(sessionId));
      if (this.signal.aborted || input.signal?.aborted || !ready) return stop();
      const prepared = this.request(sessionId);
      if (!prepared || prepared.needsModelSelection) return stop();
      const labelIds = this.pending.conversation(sessionId)?.labelIds ?? [];
      const startInput: ProjectSessionStartInput = {
        sessionId,
        workingDirectory: prepared.path,
        text: input.text,
        renderUserMessageAsMarkdown: input.renderUserMessageAsMarkdown,
        attachments: input.attachments,
        ...(input.clientId === undefined ? null : { clientId: input.clientId }),
        ...(titleWork ? { automaticTitle: false } : null),
        ...(input.presentationMode !== undefined
          ? { presentationMode: input.presentationMode }
          : null),
        ...(prepared.configuration !== undefined
          ? { configuration: prepared.configuration }
          : null),
        ...(prepared.name !== undefined ? { name: prepared.name } : null),
        ...(labelIds.length > 0 ? { labelIds } : null),
      };
      const pi = (prepared.configuration?.integration ?? "pi") === "pi";
      const skill = pi && firstSkillCommand(input.text);
      if (skill && !(await this.validateFirstSkill(sessionId, prepared.path, skill))) return stop();
      // Pi extension commands can complete without ever writing a transcript.
      // Attach the scoped observation first, rather than relying on the turn's
      // temporary lease to survive the start RPC / renderer promotion handoff.
      // A skill is prompt input; start acquires Pi and sends it in the same operation.
      if (pi && input.text.startsWith("/") && !skill) {
        this.registry.observationRetention.materialize(sessionId);
        const runtimeReady = await this.waitForRuntime(sessionId);
        if (!runtimeReady) {
          if (!this.signal.aborted) this.registry.observationRetention.remove(sessionId);
          return stop();
        }
      }
      await this.client.projectSessions.start(startInput, {
        signal: input.signal ? AbortSignal.any([this.signal, input.signal]) : this.signal,
      });
      if (this.signal.aborted) return stop();
      const latestName = this.pending.conversation(sessionId)?.name;
      // Another message that waited with this one may have started the session already.
      if (this.pending.isTemporary(sessionId))
        this.pending.materialize(sessionId, prepared.path, prepared.configuration);
      void (async () => {
        // A manual name entered while start was in flight must reach Pi before the utility result.
        if (latestName && latestName !== startInput.name)
          await this.client.projectSessions.rename(
            { sessionId, name: latestName },
            { signal: namingSignal },
          );
        const title = await titleWork;
        if (!title || namingSignal.aborted || !this.registry.findSession(sessionId)) return;
        await this.client.projectSessions.rename(
          { sessionId, name: title, onlyIfUnnamed: true },
          { signal: namingSignal },
        );
      })().catch((error) => {
        if (!namingSignal.aborted) this.props.reportError(error);
      });
      return true;
    } catch (error) {
      stop();
      if (!this.signal.aborted && this.pending.isTemporary(sessionId))
        this.registry.observationRetention.remove(sessionId);
      throw error;
    } finally {
      this.releaseGitChecks(sessionId);
      this.starting.set(sessionId, this.starting.get(sessionId)! - 1);
    }
  }

  checkDefault() {
    return this.props.checkDefault?.() ?? Promise.resolve();
  }

  private waitForRuntime(sessionId: string): Promise<boolean> {
    if (this.signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        this.signal.removeEventListener("abort", abort);
        dispose();
        resolve(ready);
      };
      const abort = () => finish(false);
      this.signal.addEventListener("abort", abort, { once: true });
      const dispose = reactiveEffect(() => {
        const session = this.registry.findSession(sessionId);
        if (!session || !this.pending.isTemporary(sessionId)) queueMicrotask(() => finish(false));
        else if (session.model.readyForCommands) queueMicrotask(() => finish(true));
        else if (session.model.lifecycleError) queueMicrotask(() => finish(false));
      });
    });
  }

  request(sessionId: string) {
    const session = this.registry.findSession(sessionId);
    if (!session || !this.pending.isTemporary(sessionId)) return undefined;
    const explicit =
      this.pending.savedRecord(sessionId)?.configuration ??
      this.pending.conversation(sessionId)?.configuration;
    const configuration = explicit ?? this.props.defaultConfiguration?.();
    const inherited = explicit || isPiSelection(configuration) ? undefined : configuration;
    const { integrations } = ModelCatalogContext.consume(this)!;
    const missing = !!inherited?.integration && !integrations.available(inherited.integration);
    const refusal = inherited && this.props.defaultProblem?.();
    // The default this draft was blocked on may start once it works again; another may not.
    const blocked = session.blockedDefault;
    const changed =
      !explicit &&
      session.requiresExplicitModel === true &&
      !(
        blocked &&
        blocked.presetId === inherited?.preset?.id &&
        blocked.integration === inherited.integration
      );
    // A missing inherited choice isn't a binding, but omission would start Pi.
    // Leave the draft unconfigured until its owner is verified or the user chooses.
    const needsModelSelection = changed || missing || refusal !== undefined;
    return {
      path: session.workspacePath,
      needsModelSelection,
      /** The integration default this draft follows, even while it cannot be used. */
      inherited,
      modelProblem:
        refusal ??
        (missing
          ? integrations.loaded
            ? integrationOff(integrations, inherited.integration, "The last model you used")
            : undefined
          : changed
            ? "The default model changed after this draft was opened. Choose a model to continue."
            : undefined),
      configuration: needsModelSelection ? undefined : configuration,
      name:
        this.pending.savedRecord(sessionId)?.title ?? this.pending.conversation(sessionId)?.name,
    };
  }
}
