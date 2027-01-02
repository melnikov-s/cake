import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";
import { observer, useStore } from "r-state-tree/react";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { CommandPane } from "@/components/command-pane";
import { QuakeTerminal } from "@/components/quake-terminal";
import { cn } from "@/lib/utils";
import { RootStore } from "../stores/RootStore";
import { ActivityHistoryDialog } from "./activity-history-dialog";
import { ProjectRail } from "./project-rail";
import { usePhoneLayout, useTouchLayout } from "../lib/phone-layout";
import { IconButton } from "./ui/icon-button";
import { MenuIcon } from "./ui/icons";
import { SourceUpdateButton } from "./source-update-button";
import { SourceUpdateDialog } from "./source-update-dialog";
import { SidebarNavigationControls } from "./sidebar-navigation-controls";
import { WidgetTabHost } from "./widget-tab-host";
import { WorkspaceNavigator } from "./workspace-navigator";
import { AppSurfaceHeader } from "./app-surface-header";
import { ConversationFocusContext } from "../lib/conversation-focus-context";
import { FullscreenViewportContext } from "./fullscreen-viewport-context";
import { WorkspaceChromeContext } from "./ui/workspace-header";
import { WorkspaceModeControls } from "./workspace-mode-controls";
import { WorkspaceTabBar } from "./workspace-tab-bar";
import { isMacPlatform, nativeWindowControlsInset } from "../lib/platform";
import {
  MIN_WORKSPACE_PANEL_WIDTH,
  mainWorkspacePanelMaxWidth,
} from "../lib/workspace-panel-geometry";

/** Every pane, also one that the widget host lays over the shell, presents in the same viewport. */
export function AppShellLayout(
  props: Omit<ComponentProps<typeof AppShellPanes>, "fullscreenViewportRef">,
) {
  const [fullscreenViewport, setFullscreenViewport] = useState<HTMLDivElement | null>(null);
  return (
    <FullscreenViewportContext value={fullscreenViewport}>
      <WidgetTabHost>
        <AppShellPanes {...props} fullscreenViewportRef={setFullscreenViewport} />
      </WidgetTabHost>
    </FullscreenViewportContext>
  );
}

const AppShellPanes = observer(function AppShellPanes({
  fullscreenViewportRef,
  children,
  overlays,
  workspaceMode,
  commandPaneWidth,
  onCommandPaneWidthChange,
}: {
  fullscreenViewportRef(element: HTMLDivElement | null): void;
  children: ReactNode;
  overlays: ReactNode;
  workspaceMode?: "browser" | "vscode";
  commandPaneWidth: number;
  onCommandPaneWidthChange(width: number): void;
}) {
  const root = useStore(RootStore);
  const toolbar = root.settingsStore.appearance.leftToolbar.preferences;
  const phone = usePhoneLayout();
  // On touch screens the rail is a drawer, whatever the saved toolbar preference.
  const railDrawer = useTouchLayout();
  const autoHideRail = railDrawer || toolbar.autoHide;
  const nativeWindowControls = isMacPlatform && !root.props.browserHost;
  const store = root.projectWorkbenchStore;
  const shell = root.appShellStore;
  const navigator = root.workspaceNavigatorStore;
  const terminal = root.terminalStore;
  const session = root.workspaceSession;
  const conversationPaneVisible = Boolean(session) && !shell.applicationSurface;
  const tabs = navigator.tabs && !shell.applicationSurface;
  const navigatorVisible = navigator.visible && !navigator.inCompanion && !shell.applicationSurface;
  const applicationView = shell.coversLeftBar;
  const shellRef = useRef<HTMLElement>(null);
  const [resizingPanel, setResizingPanel] = useState(false);
  const [actionTarget, setActionTarget] = useState<HTMLDivElement | null>(null);
  const [titleTarget, setTitleTarget] = useState<HTMLDivElement | null>(null);
  // Measured, because the iOS keyboard shrinks the shell without changing any media query.
  const [low, setLow] = useState(false);
  // The switcher's row has nothing else to show in a browser that can only show the chat.
  const modeless = root.props.browserHost && !store.presentationStore.editorAvailable;
  const titleInBar = conversationPaneVisible && !tabs && (phone ? low : modeless);
  // Above a phone's keyboard, tabs leave no height for a second row. VS Code has its own.
  const titleHidden = tabs && (Boolean(workspaceMode) || (phone && low));
  const titleInChat = conversationPaneVisible && (tabs ? !titleHidden : !root.props.browserHost);
  const measureRef = useRef<HTMLDivElement>(null);
  const commandVisible = Boolean(store.commandPaneStore.pane) && !shell.applicationSurface;
  // This row spans the center and accessory, excluding the actual rail width.
  // Protect readable chat with full/slim/hidden rails without changing the saved preference.
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  useLayoutEffect(() => {
    const element = measureRef.current;
    if (!element) return;
    const measure = () => {
      setWorkspaceWidth(element.getBoundingClientRect().width);
      setLow((shellRef.current?.clientHeight ?? Infinity) < 500);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (shellRef.current) observer.observe(shellRef.current);
    return () => observer.disconnect();
  }, []);
  const commandReserve = commandVisible
    ? Math.min(
        commandPaneWidth,
        Math.max(320, workspaceWidth - (navigatorVisible ? MIN_WORKSPACE_PANEL_WIDTH : 0) - 360),
      )
    : 0;
  // Above a keyboard the title needs the room of a narrow bar more.
  const updateInBar = !(titleInBar && workspaceWidth < 480);
  const updateShown = root.sourceUpdateStore.update.status !== "none";
  // Touch screens have it next to the menu button.
  const updateAtRight = updateShown && !railDrawer;
  const accessoryMax = mainWorkspacePanelMaxWidth(workspaceWidth - commandReserve);
  const accessoryWidth = Math.min(navigator.widthFor("normal"), accessoryMax);
  const commandMax = Math.max(320, workspaceWidth - (navigatorVisible ? accessoryWidth : 0) - 360);
  const shellStyle: CSSProperties &
    Record<
      | "--navigator-width"
      | "--command-width"
      | "--shell-navigation-width"
      | "--source-update-width"
      | "--shell-controls-width",
      string
    > & {
      "--conversation-header-height"?: string;
    } = {
    ...((titleInBar || titleHidden) && { "--conversation-header-height": "0px" }),
    // What the buttons over a touch screen's title bar take from it.
    "--shell-navigation-width": updateInBar && updateShown ? "6rem" : "3.25rem",
    "--source-update-width": "5rem",
    // What the buttons at the right end of the title bar take from it.
    "--shell-controls-width": updateAtRight
      ? "calc(2.75rem + var(--source-update-width))"
      : "2.75rem",
    "--navigator-width": navigatorVisible ? `${accessoryWidth}px` : "0px",
    "--command-width": commandVisible ? `${Math.min(commandPaneWidth, commandMax)}px` : "0px",
  };
  return (
    <WorkspaceChromeContext
      value={{
        titleInChat,
        tabs,
        titleBar: titleInBar
          ? { title: titleTarget, actions: actionTarget }
          : titleHidden
            ? { title: null, actions: null }
            : undefined,
      }}
    >
      <main
        ref={shellRef}
        onMouseUp={(event) => {
          if (
            event.defaultPrevented ||
            root.props.browserHost ||
            workspaceMode === "browser" ||
            (event.button !== 3 && event.button !== 4)
          )
            return;
          event.preventDefault();
          root.commands.execute(event.button === 3 ? "history-back" : "history-forward");
        }}
        className={cn(
          "relative grid h-full w-full max-w-[100vw] grid-rows-[auto_minmax(0,1fr)] grid-cols-[var(--project-rail-width)_minmax(0,1fr)_var(--navigator-width)_var(--command-width)] overflow-hidden text-foreground [--project-rail-width:54px] narrow:grid-cols-[var(--project-rail-width)_minmax(0,1fr)_0px_0px] narrow:[--project-rail-width:44px]",
          applicationView ? "bg-background" : "bg-chassis",
          applicationView &&
            "grid-cols-[0px_minmax(0,1fr)_0px_var(--command-width)] [--project-rail-width:0px] narrow:grid-cols-[0px_minmax(0,1fr)_0px_0px] narrow:[--project-rail-width:0px]",
          !applicationView &&
            !autoHideRail &&
            toolbar.layout === "full" &&
            "[--project-rail-width:15rem] narrow:[--project-rail-width:15rem]",
          autoHideRail && "[--project-rail-width:0px] narrow:[--project-rail-width:0px]",
          nativeWindowControls && nativeWindowControlsInset,
          resizingPanel && "cursor-col-resize select-none",
        )}
        style={shellStyle}
      >
        <div
          aria-hidden="true"
          data-slot="window-controls-drag-region"
          className="absolute left-0 top-0 z-40 h-title-bar w-[var(--window-controls-width,0px)] [app-region:drag]"
        />
        {!applicationView && <ProjectRail autoHide={autoHideRail} />}
        <ActivityHistoryDialog />
        <SourceUpdateDialog />
        <div ref={measureRef} aria-hidden="true" className="col-start-2 col-end-5 row-start-1" />
        {tabs && (
          <div
            data-slot="workspace-native-header"
            className="safe-x relative col-span-full row-start-1 h-[calc(var(--title-bar-height)+1px)] border-b border-hairline-subtle"
          >
            <div className="flex h-full items-center pr-0.5 pl-[calc(var(--shell-navigation-width)-0.25rem)]">
              <WorkspaceTabBar workspaceMode={workspaceMode} />
            </div>
          </div>
        )}
        {conversationPaneVisible && !tabs && (
          <div
            data-slot="workspace-native-header"
            data-tooltip-placement={workspaceMode && "above"}
            // The mode switcher is centered on the window until a side needs the room.
            className={cn(
              "safe-x relative col-span-full row-start-1 grid h-[calc(var(--title-bar-height)+1px)] phone:grid-cols-[minmax(0,1fr)_max-content_max-content] items-center border-b border-transparent [app-region:drag]",
              titleInBar
                ? "grid-cols-[minmax(0,1fr)_max-content_max-content]"
                : "grid-cols-[minmax(min-content,1fr)_max-content_minmax(min-content,1fr)]",
            )}
          >
            <div
              data-slot="header-safe-inset"
              ref={setTitleTarget}
              className={cn(
                "phone:@container/shell-title phone:flex phone:h-full phone:w-full phone:min-w-0 phone:items-center phone:pl-[var(--shell-navigation-width)]",
                titleInBar
                  ? "@container/shell-title flex h-full w-full min-w-0 items-center pl-2 touch:pl-[var(--shell-navigation-width)]"
                  : "w-[max(0.5rem,var(--window-controls-width,0px))] touch:w-[var(--shell-navigation-width)]",
              )}
            />
            <div
              data-slot="workspace-mode"
              className="flex w-max items-center [app-region:no-drag]"
            >
              <WorkspaceModeControls mode={workspaceMode ?? "normal"} />
            </div>
            <div
              ref={setActionTarget}
              // Keeps the modes clear of the shell's buttons. The chat's buttons go here with its title.
              className="flex h-full min-w-0 items-center justify-end pr-(--shell-controls-width) touch:pr-13 phone:pr-13"
            />
          </div>
        )}
        <section
          data-slot="workspace"
          data-tool-workspace={workspaceMode ? "" : undefined}
          className={cn(
            "relative col-start-2 row-start-2 grid h-full min-h-0 min-w-0 overflow-hidden [contain:inline-size]",
            conversationPaneVisible || tabs
              ? "grid-rows-[minmax(0,1fr)_auto]"
              : "grid-rows-[auto_minmax(0,1fr)_auto]",
            !applicationView &&
              cn(
                "bg-chassis pb-2 narrow:p-0",
                autoHideRail ? "pl-2" : "pl-0.5",
                navigatorVisible || commandVisible ? "pr-1" : "pr-2",
              ),
          )}
          data-session-id={shell.activeConversation?.sessionId}
        >
          {!conversationPaneVisible && !tabs && <AppSurfaceHeader />}
          <ConversationFocusContext.Provider value={true}>
            <div
              data-slot="workspace-surface"
              // Stays laid out behind another tab, so the chat keeps its place and what it runs.
              inert={tabs && navigatorVisible}
              className={cn(
                tabs && navigatorVisible && "invisible",
                "safe-x flex h-full min-h-0 min-w-0 flex-col",
                !applicationView &&
                  !workspaceMode &&
                  "overflow-hidden rounded-[10px] border border-hairline bg-background shadow-[inset_0_1px_0_var(--surface-rim),var(--pane-shadow)] narrow:rounded-none narrow:border-0 narrow:shadow-none",
              )}
            >
              <div className="min-h-0 min-w-0 flex-1">{children}</div>
            </div>
          </ConversationFocusContext.Provider>
          {terminal.docked && (
            <QuakeTerminal
              store={terminal}
              retirement={root.workingDirectoryRetirementStore}
              phone={tabs}
            />
          )}
        </section>
        {navigatorVisible && (
          <div
            style={tabs ? { bottom: terminal.dockHeight } : undefined}
            className={cn(
              "col-start-3 row-start-2 min-h-0 min-w-0 narrow:absolute narrow:col-auto narrow:row-auto narrow:bottom-0 narrow:top-[calc(var(--title-bar-height)+1px)] narrow:left-[var(--project-rail-width)] narrow:right-0 narrow:z-30",
              // Without a bar across the window, the shell's buttons still need their row above it.
              !conversationPaneVisible &&
                !tabs &&
                "pt-[calc(var(--title-bar-height)+1px)] narrow:pt-0",
            )}
          >
            <WorkspaceNavigator />
          </div>
        )}
        {navigatorVisible && (
          <ResizeHandle
            className={cn(
              "right-[calc(var(--command-width)+var(--navigator-width)-5px)] top-[calc(var(--title-bar-height)+1px)] narrow:hidden",
            )}
            label="Resize Workspace"
            value={accessoryWidth}
            min={Math.min(MIN_WORKSPACE_PANEL_WIDTH, accessoryMax)}
            max={accessoryMax}
            edge="right"
            onChange={(width) => navigator.setWidth("normal", width)}
            onDrag={(width) =>
              shellRef.current?.style.setProperty("--navigator-width", `${width}px`)
            }
            onResizeStart={() => setResizingPanel(true)}
            onResizeEnd={() => setResizingPanel(false)}
          />
        )}
        {!shell.applicationSurface && (
          <div className="col-start-4 row-start-2 min-h-0 min-w-0">
            <CommandPane store={store} extensionUi={root.extensionUiStore} />
          </div>
        )}
        {commandVisible && (
          <ResizeHandle
            className={cn(
              "right-[calc(var(--command-width)-5px)] narrow:hidden",
              conversationPaneVisible && "top-[calc(var(--title-bar-height)+1px)]",
            )}
            label="Resize command pane"
            value={commandPaneWidth}
            min={320}
            max={commandMax}
            edge="right"
            onChange={onCommandPaneWidthChange}
            onResizeStart={() => setResizingPanel(true)}
            onResizeEnd={() => setResizingPanel(false)}
          />
        )}
        {railDrawer && !applicationView && (
          <div
            data-slot="shell-navigation-controls"
            className={cn(
              "absolute left-[calc(0.25rem+var(--safe-left))] top-0 z-40 flex h-title-bar items-center",
              // An open tablet drawer leaves the button in place to close it again, also while it
              // slides away. Otherwise full-screen views and dialogs cover it. A phone's drawer does too.
              root.projectRailStore.revealed
                ? "z-51 phone:z-40"
                : "transition-[z-index] delay-200 duration-0",
            )}
          >
            <IconButton
              data-slot="shell-navigation-toggle"
              tooltip={root.projectRailStore.revealed ? "Close navigation" : "Open navigation"}
              aria-expanded={root.projectRailStore.revealed}
              onClick={() => root.projectRailStore.setRevealed(!root.projectRailStore.revealed)}
            >
              <MenuIcon />
            </IconButton>
            {updateInBar && <SourceUpdateButton />}
          </div>
        )}
        {!applicationView && (updateAtRight || !shell.applicationSurface) && (
          <div
            data-slot="shell-workspace-controls"
            className={cn(
              "absolute right-2 top-0 z-40 flex h-title-bar items-center gap-1 phone:right-[calc(0.25rem+var(--safe-right))] [app-region:no-drag]",
              // The artifact library has no Workspace. Update keeps its place there.
              shell.applicationSurface && "right-10",
            )}
          >
            {updateAtRight && <SourceUpdateButton labelled />}
            {!shell.applicationSurface && !tabs && <SidebarNavigationControls />}
          </div>
        )}
        {/* Use the shell's real grid tracks, including a hidden or narrow rail.
          Expanded navigation labels remain an overlay in ordinary workspaces,
          but presentations must also fit to their currently visible edge. */}
        <div
          ref={fullscreenViewportRef}
          data-slot="fullscreen-viewport"
          className="pointer-events-none absolute inset-0 col-start-2 col-end-5 row-start-1 row-end-3 z-45 [&>*]:pointer-events-auto"
          style={{
            marginLeft: applicationView
              ? 0
              : `max(0px, calc(${root.projectRailStore.overlayRight}px - var(--project-rail-width)))`,
          }}
        />
        {/* Overlays have their own headers and are not panes of this window's chrome. */}
        <WorkspaceChromeContext value={undefined}>{overlays}</WorkspaceChromeContext>
      </main>
    </WorkspaceChromeContext>
  );
});
