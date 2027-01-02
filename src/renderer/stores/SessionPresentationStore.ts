import { Store, child, createStore } from "r-state-tree";
import { ClientContext } from "./context/ClientContext";
import { WorkspaceNavigatorContext } from "./context/WorkspaceNavigatorContext";
import {
  workingDirectoryEditorLocation,
  type EditorLocation,
} from "../../contracts/editor/editor-location";
import {
  discussionAnchorFromEditorSelection,
  sourceAttachmentFromEditorSelection,
} from "../../utils/editor-selection";
import { reviewThreadAnnotations } from "../lib/review-thread-annotations";
import type { PreparedFileLocation } from "../../contracts/filesystem/file-location";
import {
  defaultAppFailureToast,
  isAbortError,
  openFileFailureToast,
  selectionHighlightWarningToast,
  shownInFinderToast,
} from "../lib/open-file-failure";
import { ToastContext } from "./context/ToastContext";
import type { LinkedFileOrigin } from "../components/inline-artifact-context";
import type { StoreEvent } from "../events/StoreEvent";
import { BrowserStore } from "./BrowserStore";
import { EmbeddedEditorStore } from "./EmbeddedEditorStore";
import type { ProjectSessionStore } from "./ProjectSessionStore";
import type { ReviewsStore } from "./ReviewsStore";

/** Presentation is shared by ordinary sessions and permanent chats. */
export type PresentationSession = Pick<
  ProjectSessionStore,
  | "sessionId"
  | "presentationMode"
  | "showPresentation"
  | "workspaceChatSidebarVisible"
  | "toggleWorkspaceChatSidebar"
  | "showWorkspaceChatSidebar"
  | "editorSelectionsStore"
  | "conversationSessionStore"
>;

export interface SessionPresentationStoreProps {
  browserHost?: boolean;
  editorAvailable: boolean;
  onBrowserUnavailable?(): void;
  activeSession(): PresentationSession | undefined;
  activeSessionId(): string | undefined;
  activeSessionResolved(): boolean;
  projectPath(): string | undefined;
  originatingDirectory(): string | undefined;
  reviews(): ReviewsStore;
  dismissCommandPane(): void;
  startCakeChat(prompt?: string): Promise<void>;
  toggleProjectSidebar(): void;
  projectSidebarWidth(): number;
}

export type PreparedFile = Exclude<PreparedFileLocation, { viewer: "vscode" }>;
export type UnshownFile = Extract<PreparedFile, { viewer: "external" }>;

/** Only a click may open another app, so agents get this as the error of their navigation. */
class NotShownInCake extends Error {
  constructor(readonly file: UnshownFile) {
    super("Cake can't show this file. The user can open it by clicking a link to it in the chat.");
  }
}

/** Coordinates Agent, embedded VS Code, and browser presentation for the active session. */
export class SessionPresentationStore extends Store<SessionPresentationStoreProps> {
  filePreview: (PreparedFile & { location: EditorLocation }) | undefined;
  /** The message with the link that opened it. */
  filePreviewOrigin: LinkedFileOrigin | undefined;

  /** Bottom edge of the open menu of the Code or Browser pane's header, which floats over it. */
  headerMenuBottom = 0;

  setHeaderMenuBottom(bottom: number) {
    this.headerMenuBottom = bottom;
  }

  closeFilePreview() {
    this.filePreview = undefined;
  }

  /** Another file that the same conversation links to. It never opens in VS Code. */
  async readLinkedFile(
    path: string,
    { workspacePath, sessionId }: { workspacePath?: string; sessionId?: string },
    signal: AbortSignal,
  ) {
    const prepared = await ClientContext.consume(this)!.filesystem.prepareFileLocation(
      {
        ...(workspacePath ? { originatingDirectory: workspacePath } : null),
        ...(sessionId ? { sessionId } : null),
        location: workingDirectoryEditorLocation({ path }),
      },
      { signal },
    );
    return prepared.viewer === "vscode" ? undefined : prepared;
  }

  private get linkedFiles() {
    return ClientContext.consume(this)!.linkedFiles;
  }
  get linkedFilesAreLocal() {
    return this.linkedFiles.local;
  }
  linkedFileAddress(token: string) {
    return this.linkedFiles.address(token);
  }

  async openInDefaultApp(file: Pick<UnshownFile, "path" | "token" | "folder">) {
    const toasts = ToastContext.consume(this);
    try {
      const shownIn = await this.linkedFiles.open(file.token, { signal: this.signal });
      if (shownIn === "finder") toasts?.show(shownInFinderToast(file.path, file.folder));
    } catch (error) {
      if (this.signal.aborted) return;
      toasts?.show(defaultAppFailureToast(file.path, error, () => this.showInFinder(file)));
    }
  }

  async showInFinder({ path, token }: Pick<UnshownFile, "path" | "token">) {
    try {
      await this.linkedFiles.showInFinder(token, { signal: this.signal });
    } catch (error) {
      if (!this.signal.aborted) ToastContext.consume(this)?.show(openFileFailureToast(path, error));
    }
  }

  async downloadLinkedFile({ path, token }: Pick<UnshownFile, "path" | "token">) {
    try {
      await this.linkedFiles.download(token, { signal: this.signal });
    } catch (error) {
      if (!this.signal.aborted) ToastContext.consume(this)?.show(openFileFailureToast(path, error));
    }
  }

  /** Without it, nothing may offer VS Code, and files open in the read-only viewer. */
  get editorAvailable() {
    return this.props.editorAvailable;
  }

  /** For callers that asked for VS Code by name and need to hear why it can't open. */
  requireEditor() {
    if (!this.editorAvailable)
      throw new Error(
        "VS Code is not available in this browser, because Cake has no HTTPS address for it. vscode.open shows files in Cake's read-only viewer here.",
      );
  }

  private get session() {
    return this.props.activeSession();
  }
  private get reviews() {
    return this.props.reviews();
  }

  @child
  get embeddedEditorStore(): EmbeddedEditorStore {
    return createStore(EmbeddedEditorStore, {
      projectPath: this.props.projectPath,
      presentationMode: () => this.session?.presentationMode ?? "normal",
      setPresentationMode: (mode) => this.session?.showPresentation(mode),
      chatSidebarVisible: () => this.session?.workspaceChatSidebarVisible ?? true,
      toggleChatSidebar: () => this.session?.toggleWorkspaceChatSidebar(),
      showChatSidebar: () => this.session?.showWorkspaceChatSidebar(),
      chatSidebarWidth: () => WorkspaceNavigatorContext.consume(this)!.widthFor("vscode"),
      setChatSidebarWidth: (width) =>
        WorkspaceNavigatorContext.consume(this)!.setWidth("vscode", width),
      selectionHighlights: () => ({
        locations:
          this.session?.editorSelectionsStore.selections.map((selection) => selection.location) ??
          [],
      }),
      annotations: () => {
        const sessionId = this.props.activeSessionId();
        if (!sessionId) return undefined;
        return reviewThreadAnnotations(
          sessionId,
          this.reviews.codeThreadsForSession(sessionId),
          (threadId) => this.reviews.threadStreaming(threadId),
        );
      },
      startCakeChat: this.props.startCakeChat,
      projectSidebarWidth: this.props.projectSidebarWidth,
    });
  }

  @child
  get browserStore(): BrowserStore {
    return createStore(BrowserStore, {
      sessionId: this.props.activeSessionId,
      projectPath: this.props.projectPath,
      browserHost: this.props.browserHost,
      onBrowserUnavailable: this.props.onBrowserUnavailable,
      presentationMode: () => this.session?.presentationMode ?? "normal",
      setPresentationMode: (mode) => this.session?.showPresentation(mode),
      chatSidebarVisible: () => this.session?.workspaceChatSidebarVisible ?? true,
      chatSidebarWidth: () => WorkspaceNavigatorContext.consume(this)!.widthFor("browser"),
      setChatSidebarWidth: (width) =>
        WorkspaceNavigatorContext.consume(this)!.setWidth("browser", width),
      appendAttachment: (attachment) =>
        this.session?.conversationSessionStore.composerStore.draftStore.appendAttachments([
          attachment,
        ]),
    });
  }

  suspend({ preserveEditorContext = false } = {}) {
    if (!preserveEditorContext)
      this.session?.conversationSessionStore.composerStore.draftStore.setEditorContextAttachment(
        undefined,
      );
    this.filePreview = undefined;
    this.embeddedEditorStore.suspend();
    this.browserStore.suspend();
  }

  async backToAgent() {
    const session = this.session;
    session?.conversationSessionStore.composerStore.draftStore.setEditorContextAttachment(
      undefined,
    );
    this.embeddedEditorStore.suspend();
    this.browserStore.suspend();
    session?.showPresentation("normal");
    session?.conversationSessionStore.composerStore.draftStore.requestFocus();
  }

  restore() {
    if (this.props.activeSessionResolved() || !this.session) return;
    if (this.session.presentationMode === "vscode") void this.embeddedEditorStore.restore();
    else if (this.session.presentationMode === "browser") void this.browserStore.restore();
  }

  async openWorkspaceChanges() {
    if (!this.editorAvailable || !this.canOpen()) return false;
    this.props.dismissCommandPane();
    this.reviews.clearActiveThread();
    return this.embeddedEditorStore.showSourceControl();
  }

  async openReviewThread(threadId: string) {
    if (!this.canOpen()) return;
    const thread = this.reviews.threads.find((item) => item.id === threadId);
    if (!thread || thread.anchor.view !== "file") return;
    this.reviews.selectThread(thread.id);
    await this.openFile(
      workingDirectoryEditorLocation({
        path: thread.anchor.path,
        range: {
          start: {
            line:
              (thread.anchor.start.newLine ??
                thread.anchor.start.oldLine ??
                thread.anchor.start.diffLine + 1) - 1,
            column: thread.anchor.start.column,
          },
          end: {
            line:
              (thread.anchor.end.newLine ??
                thread.anchor.end.oldLine ??
                thread.anchor.end.diffLine + 1) - 1,
            column: thread.anchor.end.column,
          },
        },
      }),
    );
  }

  async openIde() {
    if (!this.editorAvailable || !this.canOpen()) return;
    this.session?.showWorkspaceChatSidebar();
    this.props.dismissCommandPane();
    this.reviews.clearActiveThread();
    this.browserStore.suspend();
    await this.embeddedEditorStore.show();
  }

  async openBrowser() {
    if (this.props.activeSessionResolved() || !this.session) return;
    if (this.props.browserHost) {
      await this.browserStore.show();
      return;
    }
    this.props.dismissCommandPane();
    this.reviews.clearActiveThread();
    this.embeddedEditorStore.suspend();
    await this.browserStore.show();
  }

  async toggleIde() {
    if (this.embeddedEditorStore.visible) await this.backToAgent();
    else await this.openIde();
  }

  async toggleWorkspaceChanges() {
    if (this.embeddedEditorStore.visible) await this.backToAgent();
    else await this.openWorkspaceChanges();
  }

  async toggleBrowser() {
    if (this.browserStore.visible) await this.backToAgent();
    else await this.openBrowser();
  }

  /** User navigation from links and lists; a failure becomes a dismissible toast. */
  async openFile(location: EditorLocation, from?: LinkedFileOrigin): Promise<void> {
    try {
      const session = this.session;
      if (!session || this.props.activeSessionResolved())
        throw new Error("Select an active conversation to open files.");
      this.props.dismissCommandPane();
      this.browserStore.suspend();
      const { warning } = await session.editorSelectionsStore.open(location);
      if (this.filePreview) this.filePreviewOrigin = from;
      if (warning) ToastContext.consume(this)?.show(selectionHighlightWarningToast(warning));
    } catch (error) {
      if (this.signal.aborted || isAbortError(error)) return;
      if (error instanceof NotShownInCake) {
        // Another device shows what it can do, and nothing opens unseen on the computer.
        if (!this.linkedFilesAreLocal) this.showFilePreview({ ...error.file, location }, from);
        else {
          void this.browserStore.restore();
          await this.openInDefaultApp(error.file);
        }
        return;
      }
      // A failed editor launch already shows its own error card with recovery actions.
      const editor = this.embeddedEditorStore;
      if (editor.visible && editor.error) return;
      ToastContext.consume(this)?.show(openFileFailureToast(location.path, error));
    }
  }

  private showFilePreview(
    preview: NonNullable<SessionPresentationStore["filePreview"]>,
    from?: LinkedFileOrigin,
  ) {
    this.embeddedEditorStore.suspend();
    this.browserStore.suspend();
    this.session?.showPresentation("normal");
    this.filePreview = preview;
    this.filePreviewOrigin = from;
  }

  /** Tool navigation uses the VS Code server's workspace path policy. Only a window without VS Code
   * shows its files in the link viewer. */
  async openSelectionLocation(
    sessionId: string,
    location: EditorLocation,
    signal: AbortSignal,
    editorWorkspace?: string,
  ) {
    signal.throwIfAborted();
    const session = this.session;
    if (
      !session ||
      this.props.activeSessionId() !== sessionId ||
      this.props.activeSessionResolved()
    )
      throw new Error("VSCODE_MODE_REQUIRED: Select the calling session before opening code.");
    const projectPath = this.props.projectPath();
    if (editorWorkspace !== undefined && projectPath !== editorWorkspace)
      throw new Error("The calling session's VS Code workspace is not active");
    if (editorWorkspace !== undefined && this.editorAvailable) {
      this.closeFilePreview();
      if (session.presentationMode !== "vscode" || !this.embeddedEditorStore.nativeViewReady)
        await this.openIde();
    } else {
      const originatingDirectory = this.props.originatingDirectory();
      const prepared = await ClientContext.consume(this)!.filesystem.prepareFileLocation(
        {
          // Files of this folder open in VS Code, all others in the read-only viewer.
          ...(projectPath && this.editorAvailable ? { workspacePath: projectPath } : null),
          ...(originatingDirectory ? { originatingDirectory } : null),
          sessionId,
          location,
        },
        { signal },
      );
      signal.throwIfAborted();
      if (
        this.session !== session ||
        this.props.activeSessionId() !== sessionId ||
        this.props.projectPath() !== projectPath ||
        this.props.originatingDirectory() !== originatingDirectory ||
        this.props.activeSessionResolved()
      )
        throw new Error("The active file context changed before navigation completed");
      if (prepared.viewer === "external") throw new NotShownInCake(prepared);
      if (prepared.viewer !== "vscode") {
        this.showFilePreview({ ...prepared, location });
        return {
          outcome: { view: "file" as const, fallback: "external-file" as const },
          locations: [],
        };
      }
      location = prepared.location;
      this.closeFilePreview();
      await this.embeddedEditorStore.show();
    }
    signal.throwIfAborted();
    if (
      this.session !== session ||
      this.props.activeSessionId() !== sessionId ||
      this.props.projectPath() !== projectPath ||
      !this.canOpen()
    )
      throw new Error("The active session changed before VS Code navigation completed");
    const result = await this.embeddedEditorStore.reveal(location);
    signal.throwIfAborted();
    if (
      this.session !== session ||
      this.props.activeSessionId() !== sessionId ||
      this.props.projectPath() !== projectPath ||
      !this.canOpen()
    )
      throw new Error("The active session changed before VS Code navigation completed");
    return result;
  }

  /** Reprojects the active session's selection locations, including while its editor is hidden. */
  refreshEditorHighlights() {
    return this.embeddedEditorStore.syncSelectionHighlights();
  }

  private canOpen() {
    return !this.props.activeSessionResolved() && Boolean(this.session && this.props.projectPath());
  }

  receive(event: StoreEvent) {
    if (event.type === "browser-state-changed" || event.type === "browser-element-selected")
      this.browserStore.receive(event);
    if (
      event.type === "embedded-editor-selection" ||
      event.type === "embedded-editor-selection-cleared"
    ) {
      this.embeddedEditorStore.receive(event);
      if (event.workspacePath === this.props.projectPath())
        this.session?.conversationSessionStore.composerStore.draftStore.setEditorContextAttachment(
          this.embeddedEditorStore.visible
            ? this.embeddedEditorStore.activeContextAttachment
            : undefined,
        );
      return;
    }
    if (event.type === "embedded-editor-back-to-agent") {
      if (event.workspacePath === this.props.projectPath()) void this.backToAgent();
      return;
    }
    if (event.type === "embedded-editor-annotation-opened") {
      if (
        event.workspacePath === this.props.projectPath() &&
        event.sessionId === this.props.activeSessionId() &&
        this.reviews.trySelectThread(event.threadId)
      ) {
        this.reviews.cancelDraft();
        this.embeddedEditorStore.showChatSidebar();
      }
      return;
    }
    if (event.type === "embedded-editor-toggle-chat") {
      if (event.workspacePath === this.props.projectPath())
        this.embeddedEditorStore.toggleChatSidebar();
      return;
    }
    if (event.type === "embedded-editor-toggle-sidebar") {
      if (event.workspacePath === this.props.projectPath()) this.props.toggleProjectSidebar();
      return;
    }
    if (event.type === "browser-entered") {
      if (event.sessionId === this.props.activeSessionId()) {
        this.embeddedEditorStore.suspend();
        this.browserStore.showAgentBrowser();
      }
      return;
    }
    if (event.type === "embedded-editor-side-chat-requested") {
      if (event.workspacePath !== this.props.projectPath() || !this.session) return;
      this.reviews.clearActiveThread();
      this.reviews.prepareDraft(discussionAnchorFromEditorSelection(event));
      this.embeddedEditorStore.showChatSidebar();
      return;
    }
    if (event.type === "embedded-editor-annotation-requested") {
      if (event.workspacePath !== this.props.projectPath() || !this.session) return;
      this.reviews.cancelDraft();
      this.reviews.clearActiveThread();
      this.session.conversationSessionStore.composerStore.draftStore.addSourceAttachment(
        sourceAttachmentFromEditorSelection(event, event.comment),
      );
      this.embeddedEditorStore.showChatSidebar();
    }
  }
}
