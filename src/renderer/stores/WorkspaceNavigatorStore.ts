import type { ListPlace } from "../hooks/use-list-place";
import { isCakeChatTodoScope } from "../../contracts/projects/project-todos";
import { isPhoneLayout, workspaceAccessoryOverlays } from "../lib/phone-layout";
import { Store, snapshot } from "r-state-tree";
import { MIN_WORKSPACE_PANEL_WIDTH } from "../lib/workspace-panel-geometry";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type { ProjectWidget } from "../../contracts/artifacts/artifact-lineage";
import type { WidgetDirectoryStore } from "./WidgetDirectoryStore";
import type { WidgetAttachmentStore } from "./WidgetAttachmentStore";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";

import {
  DEFAULT_TODO_LIST_LAYOUT,
  type TodoListLayout,
} from "../../contracts/application/application-data";
import type { WorkspaceNavigatorMode } from "../../contracts/application/workspace-navigator-mode";

/** Owns the one right-hand navigation accessory across chat and real tool surfaces. */
export class WorkspaceNavigatorStore extends Store<{
  widgets(): WidgetAttachmentStore;
  directory(): WidgetDirectoryStore;
  projectPath(): string | undefined;
  hasMySessions(): boolean;
  activeSessionId(): string | undefined;
  /** Shows the conversation again that a form took the place of. */
  leaveForm(): void;
  cakeChat(): CakeChatCollectionStore;
  todoLayout?(): TodoListLayout;
  continueOpenSubject(chatId: string, subject: { id: string; title: string }): void;
  openProjectTodo(scope: string, id: string): Promise<boolean>;
  attachTodoContext(scope: string, id: string, name: string, text: string): Promise<void>;
  companionSession():
    | {
        presentationMode: ProjectSessionPresentationMode;
        workspaceChatSidebarVisible: boolean;
        showWorkspaceChatSidebar(): void;
        toggleWorkspaceChatSidebar(): void;
      }
    | undefined;
  /** Shows the session's chat in place of Code or Browser. */
  leaveTool(): void;
}> {
  /** Whether the accessory is open in Main, remembered separately for an upright and a wide window. */
  @snapshot verticalAccessoryVisible = true;
  @snapshot horizontalAccessoryVisible = true;
  private orientation: "vertical" | "horizontal" = "horizontal";
  touch = false;
  /** One surface at a time, chosen in the top bar: a phone or tablet held upright. */
  tabs = false;
  @snapshot companionTab: "chat" | WorkspaceNavigatorMode = "chat";
  @snapshot panelMode: WorkspaceNavigatorMode = "todos";
  /** What a touch screen held upright chose, so turning it finds the panel as it was left. */
  @snapshot uprightMode: WorkspaceNavigatorMode = "todos";
  /** The widget the tab is bound to; it outlives switches to other tabs. */
  @snapshot widgetId: string | null = null;
  /** Whether the widget tab, rather than `mode`, fills the pane. */
  private panelWidget = false;
  private uprightWidget = false;
  private unpinning?: string;
  /** Scroll positions by list, for this page only. Nothing renders from them. */
  readonly listPlaces = new Map<string, ListPlace>();

  private get upright() {
    return this.touch && this.orientation === "vertical";
  }

  get mode() {
    return this.upright ? this.uprightMode : this.panelMode;
  }

  private get widgetActive() {
    return this.upright ? this.uprightWidget : this.panelWidget;
  }

  private setWidgetActive(active: boolean) {
    if (this.upright) this.uprightWidget = active;
    else this.panelWidget = active;
  }

  /** The tool's chat and lists stand beside it, except where each of them is a tab of its own. */
  private get companion() {
    return this.tabs ? undefined : this.props.companionSession();
  }

  async unpinWidget(id: string) {
    if (this.showingWidget && this.selectedWidget?.id === id) this.unpinning = id;
    try {
      await this.props.widgets().detach(id);
    } catch (error) {
      if (this.unpinning === id) this.unpinning = undefined;
      throw error;
    }
  }

  /** Undefined when nothing is picked or the picked widget is no longer a tab. */
  get selectedWidget() {
    return this.props.widgets().availableTabWidgets.find((entry) => entry.id === this.widgetId);
  }

  get showingWidget() {
    return this.widgetActive && (this.widgetId === null || Boolean(this.selectedWidget));
  }

  showWidget(id = this.widgetId) {
    if (!this.props.widgets().availableTabWidgets.some((entry) => entry.id === id)) return;
    this.props.directory().choose();
    this.widgetId = id;
    this.activateWidgets();
  }

  showWidgetDirectory(widget?: ProjectWidget, inline = false) {
    this.widgetId = null;
    this.props.directory().choose(widget, inline);
    this.activateWidgets();
  }

  openWidgets() {
    if (this.selectedWidget) this.showWidget(this.selectedWidget.id);
    else if (this.widgetId) this.showWidgetDirectory();
    else this.activateWidgets();
  }

  private activateWidgets() {
    this.setWidgetActive(true);
    this.setAccessoryVisible(true);
    this.companion?.showWorkspaceChatSidebar();
  }

  /** Unbinds the widget tab and returns the pane to the built-in view. */
  clearWidget() {
    this.props.directory().choose();
    this.widgetId = null;
    this.setWidgetActive(false);
  }
  /** Preferred widths by presentation; layout clamps never overwrite them. */
  @snapshot chatWidth = 320;
  @snapshot vscodeWidth = 320;
  @snapshot browserWidth = 320;

  constructor(props: WorkspaceNavigatorStore["props"]) {
    super(props);
    // Default to Chat on conversation or tool-mode entry, not on refreshes or tab changes.
    this.reaction(
      () => ({
        sessionId: this.props.activeSessionId(),
        mode: this.props.companionSession()?.presentationMode,
      }),
      (current, previous) => {
        if (
          current.sessionId &&
          current.mode &&
          current.mode !== "normal" &&
          (current.sessionId !== previous?.sessionId || current.mode !== previous?.mode)
        )
          this.enterCompanion();
      },
    );
    // My Sessions has no tab while it is empty. Move the selection rather than derive it,
    // so the tab's return does not take the pane back from the list the user is reading.
    this.effect(() => {
      if (![this.panelMode, this.uprightMode, this.companionTab].includes("my-sessions")) return;
      if (this.hasMySessions) return;
      if (this.panelMode === "my-sessions") this.panelMode = "sessions";
      if (this.uprightMode === "my-sessions") this.uprightMode = "sessions";
      if (this.companionTab === "my-sessions") this.companionTab = "sessions";
    });
    // Pinning promotes the open view to its long-lived tab as soon as the placement arrives.
    this.reaction(
      () => {
        if (!this.widgetActive || this.widgetId) return;
        const id = this.props.directory().chosenLineageId;
        return (
          id && this.props.widgets().availableTabWidgets.find((tab) => tab.lineageId === id)?.id
        );
      },
      (id) => {
        if (id) {
          this.props.directory().choose();
          this.widgetId = id;
        }
      },
    );
    // A detached widget leaves the built-in view showing, even if it later returns.
    // Hidden widgets retain their header/options so Show remains reachable.
    // The binding itself is kept: attachments load after startup hydration.
    this.reaction(
      () => this.props.widgets().tabWidgets.find((entry) => entry.id === this.widgetId),
      (present, previous) => {
        if (!previous || present) return;
        // Unpin keeps the linked widget in front. Wait for the authoritative removal,
        // which can arrive on either side of the detach command's reply.
        if (previous.id === this.unpinning) {
          this.unpinning = undefined;
          if (this.widgetId === previous.id) {
            this.widgetId = null;
            this.props.directory().choose(this.props.directory().find(previous.lineageId));
          }
        } else if (this.widgetId !== null) {
          this.panelWidget = false;
          this.uprightWidget = false;
        }
      },
    );
  }

  get hasMySessions() {
    return this.props.hasMySessions();
  }

  get todoLayout() {
    return this.props.todoLayout?.() ?? DEFAULT_TODO_LIST_LAYOUT;
  }

  get inCompanion() {
    return Boolean(this.companion);
  }

  /** Whether a tool mode shows its chat, rather than another companion tab or no companion. */
  get companionChatShown() {
    return Boolean(
      this.companion?.workspaceChatSidebarVisible &&
      this.companionTab === "chat" &&
      !this.showingWidget,
    );
  }

  get visible() {
    const session = this.companion;
    return session
      ? session.workspaceChatSidebarVisible && (this.companionTab !== "chat" || this.showingWidget)
      : this.accessoryVisible;
  }

  setLayout(layout: { orientation: "vertical" | "horizontal"; touch: boolean; tabs: boolean }) {
    this.orientation = layout.orientation;
    this.touch = layout.touch;
    this.tabs = layout.tabs;
  }

  /** Returns a touch screen to its Chat tab, also while it is held sideways. */
  closeTab() {
    if (this.touch) this.verticalAccessoryVisible = false;
  }

  /** Whether the open accessory covers the conversation instead of sitting beside it. */
  get coversChat() {
    return this.tabs || workspaceAccessoryOverlays();
  }

  /** Something chosen outside the tabs, such as in the menu, opens in the Chat tab. */
  showChatTab() {
    if (this.tabs) this.showChat();
  }

  /** Gets a list out of the way of the chat that something in it opened. */
  uncoverChat() {
    if (this.tabs) this.showChat();
    else if (workspaceAccessoryOverlays()) this.close();
  }

  /** Shows the current conversation where a list or a tool may cover it. */
  revealChat() {
    if (this.inCompanion) this.showChat();
    else this.uncoverChat();
  }

  get accessoryVisible() {
    return this.orientation === "vertical"
      ? this.verticalAccessoryVisible
      : this.horizontalAccessoryVisible;
  }

  private setAccessoryVisible(visible: boolean) {
    if (this.orientation === "vertical") this.verticalAccessoryVisible = visible;
    else this.horizontalAccessoryVisible = visible;
  }

  /** Only a visible built-in session tab demands list data. */
  get sessionListMode() {
    const { mode } = this;
    return this.visible && !this.showingWidget && (mode === "sessions" || mode === "my-sessions")
      ? mode
      : undefined;
  }

  get automationsShown() {
    return this.visible && !this.showingWidget && this.mode === "automations";
  }

  /** The shell toggle owns the whole companion in tool modes, only the accessory in Main. */
  get paneVisible() {
    return this.companion?.workspaceChatSidebarVisible ?? this.accessoryVisible;
  }

  togglePane() {
    const session = this.companion;
    if (session) session.toggleWorkspaceChatSidebar();
    else this.setAccessoryVisible(!this.accessoryVisible);
  }

  /** Selects the companion's Chat tab without opening the pane or forgetting its widget. */
  selectCompanionChat() {
    this.setWidgetActive(false);
    this.companionTab = "chat";
  }

  private enterCompanion() {
    if (this.tabs) {
      this.companionTab = "chat";
      return this.setAccessoryVisible(false);
    }
    if (!isPhoneLayout()) return this.showChat();
    // On a phone the companion would cover the tool that was just opened.
    this.selectCompanionChat();
    const session = this.props.companionSession();
    if (session?.workspaceChatSidebarVisible) session.toggleWorkspaceChatSidebar();
  }

  showChat() {
    if (this.tabs) {
      this.setAccessoryVisible(false);
      if (this.props.companionSession()) this.props.leaveTool();
      return;
    }
    this.selectCompanionChat();
    this.companion?.showWorkspaceChatSidebar();
  }

  get projectPath() {
    return this.props.projectPath();
  }

  get todoSessionId() {
    return this.projectPath
      ? this.props.cakeChat().projectChat(this.projectPath)?.sessionId
      : CAKE_CHAT_SESSION_ID;
  }

  get todos() {
    const id = this.todoSessionId;
    return id ? this.props.cakeChat().registry.load(id).todos : undefined;
  }

  show(mode: WorkspaceNavigatorMode) {
    this.setWidgetActive(false);
    if (this.upright) this.uprightMode = mode;
    else this.panelMode = mode;
    this.setAccessoryVisible(true);
    if (this.tabs) return;
    this.companionTab = mode;
    this.companion?.showWorkspaceChatSidebar();
  }

  toggle(mode?: WorkspaceNavigatorMode) {
    if (mode && (this.showingWidget || this.mode !== mode || !this.visible)) this.show(mode);
    else if (this.visible) this.close();
    else this.show(mode ?? this.mode);
  }

  close() {
    if (this.inCompanion) this.selectCompanionChat();
    else this.setAccessoryVisible(false);
  }

  widthFor(mode: ProjectSessionPresentationMode) {
    if (mode === "vscode") return this.vscodeWidth;
    if (mode === "browser") return this.browserWidth;
    return this.chatWidth;
  }

  setWidth(mode: ProjectSessionPresentationMode, width: number) {
    const preferred = Math.max(MIN_WORKSPACE_PANEL_WIDTH, width);
    if (mode === "vscode") this.vscodeWidth = preferred;
    else if (mode === "browser") this.browserWidth = preferred;
    else this.chatWidth = preferred;
  }

  attachTodoContext(scope: string, id: string, name: string, text: string) {
    return this.props.attachTodoContext(scope, id, name, text);
  }

  continueOpenSubject(chatId: string, subject: { id: string; title: string }) {
    this.props.continueOpenSubject(chatId, subject);
  }

  /** Beside a Project Session, open the owning chat. In Cake Chat, keep Focus local. */
  openTodoOwner(scope: string, id: string, conversationId?: string) {
    this.props.leaveForm();
    const active = this.props.activeSessionId();
    if (!isCakeChatTodoScope(scope) && active && active !== conversationId) {
      void this.props.openProjectTodo(scope, id);
      return true;
    }
    this.revealChat();
    return false;
  }

  todoPane(sessionId: string) {
    return {
      visible:
        this.visible &&
        !this.showingWidget &&
        this.mode === "todos" &&
        this.todoSessionId === sessionId,
      open: () => {
        if (this.todoSessionId === sessionId) this.show("todos");
      },
      close: () => this.close(),
    };
  }
}
