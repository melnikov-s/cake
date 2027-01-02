import { PromptPostProcessingContext } from "./context/PromptPostProcessingContext";
import {
  DEFAULT_CAPTURE_ANNOTATION_COLOR,
  type CaptureAnnotationColor,
} from "../../utils/capture-annotation-colors";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { speechRecognitionSettings } from "../../utils/speech-input-settings";
import type { DictationStore } from "./DictationStore";
import type { ArtifactPresentationContext } from "../../contracts/artifacts/artifact-presentation-context";
import type { FullscreenSurfaceStore } from "./FullscreenSurfaceStore";
import { ClientContext } from "./context/ClientContext";
import { Store, batch, snapshot } from "r-state-tree";
import {
  DEFAULT_CAPTURE_MAX_DIMENSION,
  DEFAULT_CAPTURE_SHORTCUT,
  DEFAULT_TALK_AND_DRAW_SHORTCUT,
  type CaptureAttachmentRequest,
  type CaptureDestination,
  type CaptureResult,
  type CapturePreferences,
  type CaptureSessionOption,
} from "../../contracts/desktop/screen-capture-data";
import type { IntegrationIdentity } from "../../contracts/integrations/icons";
import type { Client } from "../client/Client";
import type { AppShellStore, WindowConversationSelection } from "./AppShellStore";
import type { AppearanceSettingsStore } from "./AppearanceSettingsStore";
import type { CakeChatCatalog } from "../models/CakeChatCatalog";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import type { NavigationStore } from "./NavigationStore";
import type { ProjectCatalogStore } from "./ProjectCatalogStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionMetadataStore } from "./SessionMetadataStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";
import type { SidebarStore } from "./SidebarStore";
import { nextCaptureMark } from "./ComposerDraftStore";
import { closeUpText } from "../screen-capture/capture-narration";
import { ToastContext } from "./context/ToastContext";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";

interface ActiveCapture {
  artifact: ArtifactPresentationContext | null;
  accepted?: CaptureResult;
}

function sameDestination(left: CaptureDestination, right: CaptureDestination) {
  return left.kind === right.kind && left.sessionId === right.sessionId;
}

/** Window-scoped capture preferences and batch routing. A batch advances only after a draft
 * accepts its image and notes. Neither navigation nor canceling a shot ends the batch.
 */
export class ScreenCaptureAttachmentStore extends Store<{
  client: Client["electron"];
  shell: AppShellStore;
  projects: ProjectCatalogStore;
  catalog: SessionCatalogStore;
  registry: SessionRegistryStore;
  sidebar(): SidebarStore;
  metadata(): SessionMetadataStore;
  settings(): AppearanceSettingsStore;
  dictation(): DictationStore;
  cakeChat(): CakeChatCollectionStore;
  cakeChatCatalog: CakeChatCatalog;
  navigation(): NavigationStore;
  fullscreen(): FullscreenSurfaceStore;
  capturedArtifact(): ArtifactPresentationContext | null;
}> {
  @snapshot annotationColor: CaptureAnnotationColor = DEFAULT_CAPTURE_ANNOTATION_COLOR;
  @snapshot autoOpenNote = true;
  private batch: CapturePreferences["batch"];
  private active: ActiveCapture | undefined;
  @snapshot shortcut = DEFAULT_CAPTURE_SHORTCUT;
  @snapshot talkAndDrawShortcut = DEFAULT_TALK_AND_DRAW_SHORTCUT;
  @snapshot autoPlaceTalkAndDraw = true;
  /** Marks `shortcut` as saved after Mod+Shift+6 stopped being the default. */
  @snapshot readonly shortcutVersion = 2;
  @snapshot maxDimension = DEFAULT_CAPTURE_MAX_DIMENSION;
  busy = false;
  /** The drop-down Cake Chat attaches captures only to the Cake Chat it shows. */
  cakeChatOnly = false;
  private recordingShortcut = false;
  error: string | undefined;
  private configurationQueue: Promise<void> = Promise.resolve();

  private isAvailable(target: WindowConversationSelection): target is CaptureDestination {
    if (target.kind === "automation-session") return false;
    if (target.kind === "cake-chat")
      return (
        this.props.cakeChat().summaries.find((session) => session.sessionId === target.sessionId)
          ?.resolved === false
      );
    const summary = this.props.catalog.find(target.sessionId);
    return summary
      ? !summary.resolved
      : this.props.registry.pendingSessions.isTemporary(target.sessionId);
  }

  get currentDestination() {
    const target = this.cakeChatOnly
      ? this.props.shell.activeConversation
      : this.props.shell.lastInteractedConversation;
    return target && this.isAvailable(target) ? target : undefined;
  }

  /** The next free mark number of every draft that already holds marks. Drafts own the numbers. */
  private get nextMarks() {
    const drafts = [
      ...this.props.registry.targets.map(
        ({ sessionId }) => [sessionId, this.props.registry.peekDraft(sessionId)] as const,
      ),
      ...this.props
        .cakeChat()
        .registry.sessions.map(
          ({ sessionId, conversationSessionStore }) =>
            [sessionId, conversationSessionStore.composerStore.draftStore] as const,
        ),
    ];
    return Object.fromEntries(
      drafts.flatMap(([sessionId, draft]) => {
        const next = draft ? nextCaptureMark(draft.text, draft.attachments) : 1;
        return next > 1 ? [[sessionId, next] as const] : [];
      }),
    );
  }

  /** Shared destination presentation used by capture and quick Cake Chat. */
  get destinations(): Omit<CapturePreferences, "defaultDestination"> {
    const sidebar = this.props.sidebar();
    const settings = this.props.settings();
    const customTheme = settings.activeCustomTheme;
    const dictation = this.props.dictation();
    const speech = dictation.props.preferences.values;
    const integrations: Record<string, IntegrationIdentity> = {};
    return {
      annotationColor: this.annotationColor,
      integrations,
      appearance: {
        theme: customTheme?.type ?? settings.theme,
        importedTheme: customTheme,
        projectAvatarsEnabled: settings.projectAvatarsEnabled,
        sessionAvatarsEnabled: settings.sessionAvatarsEnabled,
        sidebarCharactersEnabled: settings.sidebarCharactersEnabled,
      },
      dictation: {
        enabled: dictation.enabled,
        muted: dictation.muted,
        deviceId: dictation.deviceId,
        // The message that takes the notes is cleaned up when it is sent.
        textProcessingMode: PromptPostProcessingContext.consume(this)?.()
          ? "raw"
          : dictation.textProcessingMode,
        recognition: speechRecognitionSettings(speech),
        voiceIds: speech.dictationVoiceIds,
        discardFilters: speech.dictationDiscardFilters,
      },
      projects: this.props.projects.orderedProjectPaths.map((path) => {
        // Preserve sidebar ordering, including collapsed descendants. Unsent pane
        // identities are valid destinations but intentionally not sidebar rows.
        const listed = sidebar.sessionListStore.projectSessions(path);
        const unsent = this.props.registry.targets
          .filter(
            (target) =>
              this.props.registry.pendingSessions.isTemporary(target.sessionId) &&
              !listed.some((session) => session.sessionId === target.sessionId) &&
              (this.props.catalog.projectPathFor(target.workspacePath) ?? target.workspacePath) ===
                path,
          )
          .map((target) => ({
            sessionId: target.sessionId,
            title: "New chat",
            modifiedAt: "",
            workingDirectory: target.workspacePath,
          }));
        const project: CapturePreferences["projects"][number] = {
          path,
          name: this.props.projects.nameForPath(path),
          sessions: [...listed, ...unsent].map((session) => {
            const worktree = sidebar.managedWorktree(session.workingDirectory);
            const activity = this.props.metadata().sessionActivity(session.sessionId);
            const worktreeName = "worktreeName" in session ? session.worktreeName : undefined;
            const option: CaptureSessionOption = {
              sessionId: session.sessionId,
              title: session.title || "New chat",
              modifiedAt: session.modifiedAt,
              activityTime: sidebar.sessionActivityTime(session.modifiedAt),
              labels: this.props.metadata().sessionLabels(session.sessionId),
            };
            if (activity !== undefined) Object.assign(option, { activity });
            if (worktreeName !== undefined) Object.assign(option, { worktreeName });
            const integration = this.props.catalog.integrationOf(session.sessionId);
            const identity = this.props.catalog.integrations.identity(integration);
            if (integration !== undefined && identity) {
              Object.assign(option, { integration });
              integrations[integration] = {
                name: identity.name,
                ...(identity.icon ? { icon: identity.icon } : null),
              };
            }
            if ("familyParentSessionId" in session && session.familyParentSessionId !== undefined)
              Object.assign(option, { familyParentSessionId: session.familyParentSessionId });
            if ("familyChildSessionIds" in session && session.familyChildSessionIds !== undefined)
              Object.assign(option, { familyChildSessionIds: session.familyChildSessionIds });
            if ("familyDepth" in session && session.familyDepth !== undefined)
              Object.assign(option, { familyDepth: session.familyDepth });
            if (worktree)
              Object.assign(option, {
                managedWorktree: {
                  branch: worktree.branch,
                  baseBranch: worktree.baseBranch,
                  defaultBranch: worktree.defaultBranch,
                  parentWorktreePath: worktree.parentWorktreePath,
                  state: worktree.state,
                },
              });
            return option;
          }),
        };
        const chat = this.props.cakeChat().projectChat(path);
        if (chat && !chat.resolved) Object.assign(project, { chatSessionId: chat.sessionId });
        const icon = this.props.projects.find(path)?.settings?.icon;
        if (icon) Object.assign(project, { icon });
        return project;
      }),
      cakeChats: sidebar.sessionListStore.cakeChatSessions().map((session) => {
        const option: CaptureSessionOption = {
          sessionId: session.sessionId,
          title: session.title,
          modifiedAt: session.modifiedAt,
          activityTime: sidebar.sessionActivityTime(session.modifiedAt),
          labels: [],
        };
        if (this.props.cakeChat().registry.find(session.sessionId)?.streaming)
          Object.assign(option, { activity: "running" });
        else if (session.sessionId === CAKE_CHAT_SESSION_ID && session.unread)
          Object.assign(option, { activity: "unread" });
        return option;
      }),
    };
  }

  private async prepareDestination(destination: CaptureDestination): Promise<CaptureDestination> {
    if (!this.isAvailable(destination))
      throw new Error("The destination chat is no longer editable.");
    if (destination.kind === "project-session") {
      if (this.props.catalog.find(destination.sessionId)?.resolved)
        throw new Error("The destination chat is no longer editable.");
      const loaded = this.props.registry.findSession(destination.sessionId);
      if (
        !loaded?.model.sessionFile &&
        !this.props.registry.pendingSessions.isTemporary(destination.sessionId)
      ) {
        const summary = this.props.catalog.find(destination.sessionId)!;
        await ClientContext.consume(this)!.projectSessions.open(
          { sessionId: destination.sessionId, workingDirectory: summary.workingDirectory },
          { signal: this.signal },
        );
        const session = this.props.registry.load(destination.sessionId, summary.workingDirectory);
        if (!(await session.conversationSessionStore.prepareForCommand()))
          throw new Error("Cake could not open the destination session.");
      }
    } else {
      if (this.props.cakeChatCatalog.find(destination.sessionId)?.resolved)
        throw new Error("The destination chat is no longer editable.");
      const registry = this.props.cakeChat().registry;
      const session = registry.load(destination.sessionId);
      if (!session.model.observedSnapshotRevision)
        await ClientContext.consume(this)!.cakeChats.open(registry.target(destination.sessionId), {
          signal: this.signal,
        });
    }
    return destination;
  }

  private findDraft(target: WindowConversationSelection) {
    if (target.kind === "project-session") {
      if (this.props.metadata().isResolved(target.sessionId)) return undefined;
      return this.props.registry.findSession(target.sessionId)?.conversationSessionStore
        .composerStore.draftStore;
    }
    if (this.props.cakeChatCatalog.find(target.sessionId)?.resolved) return undefined;
    return this.props.cakeChat().registry.find(target.sessionId)?.conversationSessionStore
      .composerStore.draftStore;
  }

  private get toast() {
    return ToastContext.consume(this)!;
  }

  private reportError(message: string) {
    this.toast.show({ tone: "error", title: "Screen capture", message });
  }

  configure() {
    const settings = {
      shortcut: this.recordingShortcut ? "" : this.shortcut,
      talkAndDrawShortcut: this.recordingShortcut ? "" : this.talkAndDrawShortcut,
      autoPlaceTalkAndDraw: this.autoPlaceTalkAndDraw,
      maxDimension: this.maxDimension,
    };
    this.configurationQueue = this.configurationQueue.then(async () => {
      if (this.signal.aborted) return;
      try {
        await this.props.client.configureScreenCapture(settings, { signal: this.signal });
        if (!this.signal.aborted) this.error = undefined;
      } catch (error) {
        if (!this.signal.aborted) {
          this.error = error instanceof Error ? error.message : String(error);
          this.reportError(this.error);
        }
      }
    });
    return this.configurationQueue;
  }

  setRecordingShortcut(recording: boolean) {
    if (this.recordingShortcut === recording) return;
    this.recordingShortcut = recording;
    void this.configure();
  }

  async setShortcut(value: string, key: "shortcut" | "talkAndDrawShortcut" = "shortcut") {
    // Both global bindings are suspended while the recorder listens. Restore the
    // previous pair on conflict rather than leaving either action unbound.
    this.recordingShortcut = false;
    if (value && value === this[key === "shortcut" ? "talkAndDrawShortcut" : "shortcut"]) {
      await this.configure();
      this.error = "Screen capture and Talk & Draw need different shortcuts.";
      return;
    }
    const previous = this[key];
    this[key] = value;
    await this.configure();
    if (this.error && this[key] === value && !this.signal.aborted) {
      const error = this.error;
      this[key] = previous;
      await this.configure();
      this.error ??= error;
    }
  }

  setAutoPlaceTalkAndDraw(enabled: boolean) {
    this.autoPlaceTalkAndDraw = enabled;
    return this.configure();
  }

  setMaxDimension(value: number) {
    if (!Number.isInteger(value) || value < 256 || value > 8192) return;
    this.maxDimension = value;
    void this.configure();
  }

  async capture(talkAndDraw?: true) {
    if (this.busy || this.recordingShortcut) return;
    const destinations = this.destinations;
    const choices = this.cakeChatOnly
      ? {
          ...destinations,
          projects: [],
          cakeChats: destinations.cakeChats.filter(
            (session) => session.sessionId === this.currentDestination?.sessionId,
          ),
        }
      : destinations;
    const remembered = this.currentDestination;
    const available =
      remembered &&
      (remembered.kind === "cake-chat"
        ? choices.cakeChats.some((session) => session.sessionId === remembered.sessionId)
        : choices.projects.some((project) =>
            project.sessions.some((session) => session.sessionId === remembered.sessionId),
          ));
    const recentSession = choices.projects.flatMap((project) => project.sessions)[0];
    const defaultDestination: CaptureDestination | undefined = available
      ? remembered
      : recentSession
        ? { kind: "project-session", sessionId: recentSession.sessionId }
        : choices.cakeChats[0]
          ? { kind: "cake-chat", sessionId: choices.cakeChats[0].sessionId }
          : undefined;
    // Keep the exact captured revision before selection or fullscreen cleanup changes it.
    const capture: ActiveCapture = { artifact: this.props.capturedArtifact() };
    this.active = capture;
    this.busy = true;
    try {
      const destination = this.batch?.destination ?? defaultDestination;
      const preferences: CapturePreferences = {
        ...choices,
        ...(talkAndDraw && { talkAndDraw }),
        autoOpenNote: this.autoOpenNote,
        nextMarks: this.nextMarks,
      };
      if (destination) Object.assign(preferences, { defaultDestination: destination });
      if (this.batch) Object.assign(preferences, { batch: this.batch });
      const completion = await this.props.client.startScreenCapture(preferences, {
        signal: this.signal,
      });
      if (this.signal.aborted) return;
      this.annotationColor = completion.annotationColor;
      this.autoOpenNote = completion.autoOpenNote ?? this.autoOpenNote;
      if (completion.endBatch) this.batch = undefined;
      const result = capture.accepted;
      if (!result || result.next) return;
      const target = result.destination;
      const draft = this.findDraft(target);
      if (!draft) return;
      // Pixels and draft handoff are complete. Never dismiss captured content on failure/cancel.
      this.props.fullscreen().closeAll();
      // Reveal the destination before deciding whether its accessory hides the composer.
      // A visible Side Chat is not an obstacle and must not be dismissed by capture.
      const session =
        target.kind === "project-session"
          ? this.props.registry.findSession(target.sessionId)
          : this.props.cakeChat().registry.find(target.sessionId);
      const active = this.props.shell.activeConversation;
      if (active?.kind !== target.kind || active.sessionId !== target.sessionId) {
        const navigation = this.props.navigation();
        if (target.kind === "project-session")
          navigation.showLoadedProjectSession(target.sessionId);
        else await navigation.openCakeChat(target.sessionId);
      }
      WorkspaceNavigatorContext.consume(this)!.showChat();
      // Let navigation, responsive layout and fullscreen focus restoration settle first.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (this.signal.aborted) return;
      const sideChat = session?.conversationSessionStore.sideChatStore;
      if (sideChat?.target && !sideChat.primaryChatVisible) {
        sideChat.close();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      if (!this.signal.aborted) draft.requestFocus({ explicit: true });
    } catch (error) {
      if (!this.signal.aborted)
        this.reportError(error instanceof Error ? error.message : String(error));
    } finally {
      this.active = undefined;
      this.busy = false;
    }
  }

  async attach({ requestId, result }: CaptureAttachmentRequest) {
    const active = this.active;
    if (!active || this.signal.aborted) return;
    let error: string | undefined;
    try {
      if (active.accepted) throw new Error("This screenshot was already attached.");
      if (this.batch && !sameDestination(this.batch.destination, result.destination))
        throw new Error("End the screenshot batch before choosing a different destination.");
      const target = await this.prepareDestination(result.destination);
      if (this.signal.aborted || this.active !== active) return;
      const draft = this.isAvailable(target) ? this.findDraft(target) : undefined;
      if (!draft) throw new Error("The destination chat is no longer editable.");
      if (draft.attachments.length >= 20)
        throw new Error("The destination draft already has 20 attachments.");

      // Names identify annotations within this draft; durable storage keeps its UUID keys.
      const occupiedNames = new Set(
        draft.attachments.flatMap((attachment) => ("name" in attachment ? [attachment.name] : [])),
      );
      let name: string;
      do {
        name = `${Math.floor(Math.random() * 36 ** 3)
          .toString(36)
          .padStart(3, "0")}.png`;
      } while (occupiedNames.has(name));
      const artifact = active.artifact;
      const capture = { screenshot: name, lastMark: result.lastMark ?? 0 };
      // A full draft keeps the screenshot and drops the close-ups that no longer fit.
      const closeUps = (result.closeUps ?? [])
        .slice(0, 19 - draft.attachments.length)
        .map(({ marks, data }, index) => ({
          marks,
          data,
          name: name.replace(".png", `-close-up${index ? `-${index + 1}` : ""}.png`),
        }));
      // The images reach the model in this order and without their names.
      const context = [
        artifact ? `Snapshot of cake://artifact/${artifact.artifactId}@r${artifact.revision}` : "",
        result.annotationText,
        closeUps.length
          ? `Next ${closeUps.length === 1 ? "image" : "images"}: ${closeUps.map((sheet) => closeUpText(sheet.name, sheet.marks)).join("; ")}.`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      batch(() => {
        draft.appendAttachments(
          [{ name, data: result.data }, ...closeUps].map((image) => ({
            kind: "image" as const,
            name: image.name,
            mimeType: "image/png",
            data: image.data,
            capture,
          })),
        );
        if (context)
          draft.setText([draft.text, `${name}\n${context}`].filter(Boolean).join("\n\n"));
        active.accepted = result;
        this.batch = result.next
          ? {
              destination: target,
              label: this.batch?.label ?? this.destinationLabel(target),
              recording: result.next === "recording",
            }
          : undefined;
      });
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    try {
      await this.props.client.respondScreenCaptureAttachment(
        error === undefined ? { requestId } : { requestId, error },
        { signal: this.signal },
      );
    } catch (failure) {
      if (!this.signal.aborted)
        this.reportError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  private destinationLabel(target: CaptureDestination) {
    return target.kind === "project-session"
      ? this.props.catalog.find(target.sessionId)?.title || "New chat"
      : this.props.cakeChat().summaries.find((session) => session.sessionId === target.sessionId)
          ?.title || "Cake Chat";
  }
}
