import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cn } from "../lib/utils";
import { MIN_WORKSPACE_PANEL_WIDTH } from "../lib/workspace-panel-geometry";
import { ResizeHandle } from "./ui/resize-handle";
import { WorkspaceNavigator } from "./workspace-navigator";
import { PopoverBoundaryContext } from "./ui/popover";
import { TooltipPlacementContext } from "./ui/icon-button";
import { WorkspaceChromeContext } from "./ui/workspace-header";

/** Primary tool surface and its authoritative same-conversation companion. */
export function WorkspaceChatLayout({
  workspace,
  workspaceHeader,
  className,
  workspaceLabel,
  chatSidebar,
  chatSidebarVisible,
  chatSidebarReplacement,
  dedicatedChatSidebar,
  chatSidebarWidth,
  onChatSidebarWidthChange,
  terminalDock,
  onHeaderMenu,
}: {
  workspace: ReactNode;
  workspaceHeader?: ReactNode;
  className?: string;
  workspaceLabel: string;
  chatSidebar: ReactNode;
  chatSidebarVisible: boolean;
  /** Temporarily occupies the companion's layout space without changing its saved visibility. */
  chatSidebarReplacement?: ReactNode;
  /** A surface-owned conversation, without the workbench's navigation tabs or toggle. */
  dedicatedChatSidebar?: { label: string; minWorkspaceWidth: number };
  chatSidebarWidth: number;
  onChatSidebarWidthChange(width: number): void;
  terminalDock?: ReactNode;
  /** A menu of the workspace header covers the native view down to here; 0 once it closes. */
  onHeaderMenu?(bottom: number): void;
}) {
  const chrome = useContext(WorkspaceChromeContext);
  const workspaceRef = useRef<HTMLElement>(null);
  const companionRef = useRef<HTMLElement>(null);
  const popoverBoundary = useMemo(
    () => ({ pane: companionRef, onCoverNativeView: onHeaderMenu }),
    [onHeaderMenu],
  );
  const [resizing, setResizing] = useState(false);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = workspaceRef.current;
    if (!element) return;
    const measure = () => setWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const inset = Boolean(chrome && workspaceHeader && !dedicatedChatSidebar);
  // Tool modes can prioritize the companion, leaving only the gap and room for
  // the splitter. Reading surfaces can reserve more without changing the preferred width.
  const primaryReserve = dedicatedChatSidebar?.minWorkspaceWidth ?? (inset ? 13 : 5);
  const chatSidebarMax = Math.max(0, width - primaryReserve);
  // A phone shows the tool or its companion, never a slice of each.
  const sidebarClassName = cn(
    "w-[var(--workspace-chat-sidebar-width)] shrink-0 phone:absolute phone:inset-0 phone:z-20 phone:w-full",
    chrome?.tabs && !dedicatedChatSidebar && "absolute inset-0 z-20 w-full",
  );
  const visibleChatSidebarWidth = Math.min(chatSidebarWidth, chatSidebarMax);
  const workspaceStyle: CSSProperties & Record<"--workspace-chat-sidebar-width", string> = {
    "--workspace-chat-sidebar-width": `${visibleChatSidebarWidth}px`,
  };

  return (
    <main
      ref={workspaceRef}
      data-resizing={resizing || undefined}
      className={cn(
        "relative flex h-full min-h-0 w-full overflow-hidden text-foreground",
        inset ? "bg-chassis" : "bg-background",
        // Cross-origin widget frames otherwise swallow drag events even after
        // pointer capture. Restore their interaction as soon as resizing ends.
        resizing && "cursor-col-resize select-none [&_iframe]:pointer-events-none",
        className,
      )}
      style={workspaceStyle}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className={cn("relative flex min-h-0 min-w-0 flex-1", inset && "gap-2 narrow:gap-0")}>
          {/* Clip a very narrow tool surface so its toolbar never intercepts the companion's tabs. */}
          <section
            className={cn(
              "flex min-w-0 flex-1 flex-col overflow-hidden",
              inset &&
                "rounded-[10px] border border-hairline bg-background shadow-[inset_0_1px_0_var(--surface-rim),var(--pane-shadow)] narrow:rounded-none narrow:border-0 narrow:shadow-none",
            )}
            aria-label={workspaceLabel}
          >
            <PopoverBoundaryContext.Provider value={popoverBoundary}>
              <TooltipPlacementContext value={onHeaderMenu && "above"}>
                <div className="contents" data-tooltip-placement={onHeaderMenu && "above"}>
                  {workspaceHeader}
                </div>
              </TooltipPlacementContext>
            </PopoverBoundaryContext.Provider>
            <div className="min-h-0 flex-1">{workspace}</div>
          </section>
          {(chatSidebarVisible && !(chrome?.tabs && !dedicatedChatSidebar)) ||
          chatSidebarReplacement ? (
            <>
              <ResizeHandle
                className={cn(
                  "right-[calc(var(--workspace-chat-sidebar-width)-5px)] phone:hidden",
                  inset && "min-[701px]:right-[calc(var(--workspace-chat-sidebar-width)-1px)]",
                )}
                label={
                  dedicatedChatSidebar
                    ? `Resize ${dedicatedChatSidebar.label}`
                    : "Resize current session sidebar"
                }
                value={visibleChatSidebarWidth}
                min={Math.min(MIN_WORKSPACE_PANEL_WIDTH, chatSidebarMax)}
                max={chatSidebarMax}
                edge="right"
                onChange={onChatSidebarWidthChange}
                onDrag={(width) =>
                  workspaceRef.current?.style.setProperty(
                    "--workspace-chat-sidebar-width",
                    `${width}px`,
                  )
                }
                onResizeStart={() => setResizing(true)}
                onResizeEnd={() => setResizing(false)}
              />
              {chatSidebarReplacement || dedicatedChatSidebar ? (
                <aside
                  id={dedicatedChatSidebar ? undefined : "workspace-companion"}
                  ref={companionRef}
                  data-popover-boundary
                  aria-label={dedicatedChatSidebar?.label ?? "Current conversation companion"}
                  className={cn(
                    "@container/session-pane flex min-w-0 flex-col bg-background",
                    sidebarClassName,
                    inset
                      ? "overflow-hidden rounded-[10px] border border-hairline narrow:rounded-none narrow:border-0"
                      : "border-l border-hairline",
                  )}
                >
                  {chatSidebarReplacement ?? chatSidebar}
                </aside>
              ) : (
                <WorkspaceNavigator
                  ref={companionRef}
                  className={cn("@container/session-pane", sidebarClassName)}
                  companionChat={chatSidebar}
                />
              )}
            </>
          ) : null}
        </div>
        {terminalDock}
      </div>
    </main>
  );
}
