import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { CommandPane } from "@/components/command-pane";
import { QuakeTerminal } from "@/components/quake-terminal";
import { cn } from "@/lib/utils";
import { RootStore } from "../stores/RootStore";
import { ActivityHistoryDialog } from "./activity-history-dialog";
import { ProjectRail } from "./project-rail";
import { SidebarNavigationControls } from "./sidebar-navigation-controls";
import { WorkspaceNavigator } from "./workspace-navigator";
import { AppSurfaceHeader } from "./app-surface-header";
import { ConversationFocusContext } from "../lib/conversation-focus-context";
import { FullscreenViewportContext } from "./fullscreen-viewport-context";
import { ProjectConversationLink } from "./conversation-breadcrumb";
import { isProjectChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { SessionChatHomeButton } from "./session-chat-home-button";
import { WorkspaceChromeContext } from "./ui/workspace-header";
import { isMacPlatform, nativeWindowControlsInset } from "../lib/platform";
import {
  MIN_WORKSPACE_PANEL_WIDTH,
  mainWorkspacePanelMaxWidth,
} from "../lib/workspace-panel-geometry";

export const AppShellLayout = observer(function AppShellLayout({
  children,
  overlays,
  workspaceMode,
  commandPaneWidth,
  onCommandPaneWidthChange,
}: {
  children: ReactNode;
  overlays: ReactNode;
  workspaceMode?: "browser" | "vscode" | "canvas";
  commandPaneWidth: number;
  onCommandPaneWidthChange(width: number): void;
}) {
  const root = useStore(RootStore);
  const toolbar = root.settingsStore.appearance.leftToolbar.preferences;
  const autoHideRail = toolbar.autoHide;
  const nativeWindowControls = isMacPlatform && !root.props.browserHost;
  const store = root.projectWorkbenchStore;
  const shell = root.appShellStore;
  const navigator = root.workspaceNavigatorStore;
  const terminal = root.terminalStore;
  const session = root.workspaceSession;
  const conversationPaneVisible = Boolean(session) && !shell.applicationSurface;
  const titleBarProjectPath =
    conversationPaneVisible && workspaceMode !== "canvas" && !root.props.browserHost
      ? root.workspaceProjectPath
      : undefined;
  const projectIdentityInTitleBar = Boolean(titleBarProjectPath);
  const navigatorVisible = navigator.visible && !navigator.inCompanion && !shell.applicationSurface;
  const applicationView = shell.surface === "settings" || shell.surface === "automations";
  const shellRef = useRef<HTMLElement>(null);
  const [resizingPanel, setResizingPanel] = useState(false);
  const [modeTarget, setModeTarget] = useState<HTMLDivElement | null>(null);
  const [actionTarget, setActionTarget] = useState<HTMLDivElement | null>(null);
  const [toolPane, setToolPane] = useState<HTMLElement | null>(null);
  const mainPane = useRef<HTMLDivElement>(null);
  const safeInsetRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = (workspaceMode && toolPane) || mainPane.current;
    const safeInset = safeInsetRef.current;
    const header = modeTarget?.parentElement;
    if (!pane || !safeInset || !header || !modeTarget) return;
    const align = () => {
      const bounds = header.getBoundingClientRect();
      const primary = pane.getBoundingClientRect();
      const halfModes = modeTarget.getBoundingClientRect().width / 2;
      const center = (primary.left + primary.right) / 2;
      const safeStart = safeInset.getBoundingClientRect().right;
      // Keep the modes centered over the primary pane when possible. At tight splits,
      // reserve room for the project icon and an abbreviated name before the modes.
      const preferredCenter = Math.max(
        center,
        safeStart + halfModes + (projectIdentityInTitleBar ? 72 : 0),
      );
      const safeCenter =
        projectIdentityInTitleBar && actionTarget
          ? Math.max(
              safeStart + halfModes,
              Math.min(
                preferredCenter,
                actionTarget.getBoundingClientRect().right - halfModes - 36,
              ),
            )
          : preferredCenter;
      header.style.setProperty("--modes-start", `${safeCenter - halfModes - bounds.left}px`);
      header.style.setProperty("--modes-center", `${safeCenter - bounds.left}px`);
      header.style.setProperty("--modes-end", `${safeCenter + halfModes - bounds.left}px`);
    };
    align();
    const observer = new ResizeObserver(align);
    for (const element of [pane, safeInset, header, modeTarget]) observer.observe(element);
    return () => observer.disconnect();
  }, [actionTarget, modeTarget, projectIdentityInTitleBar, toolPane, workspaceMode]);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fullscreenViewport, setFullscreenViewport] = useState<HTMLDivElement | null>(null);
  const commandVisible = Boolean(store.commandPaneStore.pane) && !shell.applicationSurface;
  // This row spans the center and accessory, excluding the actual rail width.
  // Protect readable chat with full/slim/hidden rails without changing the saved preference.
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  useLayoutEffect(() => {
    const element = measureRef.current;
    if (!element) return;
    const measure = () => setWorkspaceWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const commandReserve = commandVisible
    ? Math.min(
        commandPaneWidth,
        Math.max(320, workspaceWidth - (navigatorVisible ? MIN_WORKSPACE_PANEL_WIDTH : 0) - 360),
      )
    : 0;
  const accessoryMax = mainWorkspacePanelMaxWidth(workspaceWidth - commandReserve);
  const accessoryWidth = Math.min(navigator.widthFor("normal"), accessoryMax);
  const commandMax = Math.max(320, workspaceWidth - (navigatorVisible ? accessoryWidth : 0) - 360);
  const shellStyle: CSSProperties & Record<"--navigator-width" | "--command-width", string> = {
    "--navigator-width": navigatorVisible ? `${accessoryWidth}px` : "0px",
    "--command-width": commandVisible ? `${Math.min(commandPaneWidth, commandMax)}px` : "0px",
  };
  return (
    <WorkspaceChromeContext
      value={{ mode: modeTarget, actions: actionTarget, projectIdentityInTitleBar, setToolPane }}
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
          "relative grid h-full w-full max-w-[100vw] grid-rows-[auto_minmax(0,1fr)] grid-cols-[var(--project-rail-width)_minmax(0,1fr)_var(--navigator-width)_var(--command-width)] overflow-hidden text-foreground [--project-rail-width:54px] max-[700px]:grid-cols-[var(--project-rail-width)_minmax(0,1fr)_0px_0px] max-[700px]:[--project-rail-width:44px]",
          applicationView ? "bg-background" : "bg-chassis",
          applicationView &&
            "grid-cols-[0px_minmax(0,1fr)_0px_var(--command-width)] [--project-rail-width:0px] max-[700px]:grid-cols-[0px_minmax(0,1fr)_0px_0px] max-[700px]:[--project-rail-width:0px]",
          !applicationView &&
            !autoHideRail &&
            toolbar.layout === "full" &&
            "[--project-rail-width:15rem] max-[700px]:[--project-rail-width:15rem]",
          autoHideRail && "[--project-rail-width:0px] max-[700px]:[--project-rail-width:0px]",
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
        <div ref={measureRef} aria-hidden="true" className="col-start-2 col-end-5 row-start-1" />
        {conversationPaneVisible && (
          <div
            data-slot="workspace-native-header"
            className="relative col-span-full row-start-1 flex h-[calc(var(--title-bar-height)+1px)] items-center border-b border-transparent [app-region:drag]"
          >
            <div className="flex min-w-0 max-w-[var(--modes-start,50%)] items-center">
              <div
                ref={safeInsetRef}
                data-slot="header-safe-inset"
                className="flex shrink-0 pl-[max(0.5rem,var(--window-controls-width,0px))]"
              />
              {titleBarProjectPath && (
                <nav
                  aria-label="Project identity"
                  data-slot="window-project-identity"
                  className="flex min-w-0 items-center overflow-hidden pr-2"
                >
                  <ProjectConversationLink
                    projectPath={titleBarProjectPath}
                    current={session && isProjectChatSessionId(session.sessionId)}
                    className="min-w-0 max-w-full focus-visible:ring-inset focus-visible:ring-offset-0"
                  />
                </nav>
              )}
            </div>
            <div
              ref={setModeTarget}
              data-slot="workspace-mode"
              className="absolute left-[var(--modes-center,50%)] flex w-max -translate-x-1/2 items-center [app-region:no-drag]"
            />
            <div
              ref={setActionTarget}
              className="absolute inset-y-0 right-14 left-[var(--modes-end,50%)] flex min-w-0 items-center justify-end pl-2"
            />
          </div>
        )}
        <section
          data-slot="workspace"
          data-tool-workspace={workspaceMode ? "" : undefined}
          className={cn(
            "relative col-start-2 row-start-2 grid h-full min-h-0 min-w-0 overflow-hidden [contain:inline-size]",
            conversationPaneVisible
              ? "grid-rows-[minmax(0,1fr)_auto]"
              : "grid-rows-[auto_minmax(0,1fr)_auto]",
            !applicationView &&
              cn(
                "bg-chassis pb-2 max-[700px]:p-0",
                autoHideRail ? "pl-2" : "pl-0.5",
                navigatorVisible || commandVisible ? "pr-1" : "pr-2",
              ),
          )}
          data-session-id={shell.activeConversation?.sessionId}
        >
          {!conversationPaneVisible && <AppSurfaceHeader />}
          <FullscreenViewportContext value={fullscreenViewport}>
            <ConversationFocusContext.Provider value={true}>
              <div
                ref={mainPane}
                data-slot="workspace-surface"
                className={cn(
                  "flex h-full min-h-0 min-w-0 flex-col",
                  !applicationView &&
                    !workspaceMode &&
                    "overflow-hidden rounded-[10px] border border-hairline bg-background shadow-[inset_0_1px_0_var(--surface-rim),var(--pane-shadow)] max-[700px]:rounded-none max-[700px]:border-0 max-[700px]:shadow-none",
                )}
              >
                <div className="min-h-0 min-w-0 flex-1">{children}</div>
                {!conversationPaneVisible && <SessionChatHomeButton floating />}
              </div>
            </ConversationFocusContext.Provider>
          </FullscreenViewportContext>
          {terminal.docked && (
            <QuakeTerminal store={terminal} retirement={root.workingDirectoryRetirementStore} />
          )}
        </section>
        {navigatorVisible && (
          <div className="col-start-3 row-start-2 min-h-0 min-w-0 max-[700px]:absolute max-[700px]:col-auto max-[700px]:row-auto max-[700px]:bottom-0 max-[700px]:top-[calc(var(--title-bar-height)+1px)] max-[700px]:left-[var(--project-rail-width)] max-[700px]:right-0 max-[700px]:z-30">
            <WorkspaceNavigator />
          </div>
        )}
        {navigatorVisible && (
          <ResizeHandle
            className={cn(
              "right-[calc(var(--command-width)+var(--navigator-width)-5px)] max-[700px]:hidden",
              conversationPaneVisible && "top-[calc(var(--title-bar-height)+1px)]",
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
              "right-[calc(var(--command-width)-5px)] max-[700px]:hidden",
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
        {!applicationView && !shell.applicationSurface && (
          <div
            data-slot="shell-workspace-controls"
            className="absolute right-2 top-0 z-40 flex h-title-bar items-center gap-1 [app-region:no-drag]"
          >
            <span
              aria-hidden="true"
              data-slot="workspace-tools-divider"
              className="mx-1 h-4 w-px shrink-0 bg-hairline"
            />
            <SidebarNavigationControls />
          </div>
        )}
        {/* Use the shell's real grid tracks, including a hidden or narrow rail.
          Expanded navigation labels remain an overlay in ordinary workspaces,
          but presentations must also fit to their currently visible edge. */}
        <div
          ref={setFullscreenViewport}
          data-slot="fullscreen-viewport"
          className="pointer-events-none absolute inset-0 col-start-2 col-end-5 row-start-1 row-end-3 z-45 [&>*]:pointer-events-auto"
          style={{
            marginLeft: applicationView
              ? 0
              : `max(0px, calc(${root.projectRailStore.overlayRight}px - var(--project-rail-width)))`,
          }}
        />
        <FullscreenViewportContext value={fullscreenViewport}>{overlays}</FullscreenViewportContext>
      </main>
    </WorkspaceChromeContext>
  );
});
