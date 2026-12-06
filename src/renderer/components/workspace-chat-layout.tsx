import {
  useContext,
  useLayoutEffect,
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
}) {
  const chrome = useContext(WorkspaceChromeContext);
  const workspaceRef = useRef<HTMLElement>(null);
  const companionRef = useRef<HTMLElement>(null);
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
  const sidebarClassName = "w-[var(--workspace-chat-sidebar-width)] shrink-0";
  const visibleChatSidebarWidth = Math.min(chatSidebarWidth, chatSidebarMax);
  const workspaceStyle: CSSProperties & Record<"--workspace-chat-sidebar-width", string> = {
    "--workspace-chat-sidebar-width": `${visibleChatSidebarWidth}px`,
  };

  return (
    <main
      ref={workspaceRef}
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
        <div
          className={cn("relative flex min-h-0 min-w-0 flex-1", inset && "gap-2 max-[700px]:gap-0")}
        >
          {/* Clip a very narrow tool surface so its toolbar never intercepts the companion's tabs. */}
          <section
            ref={workspaceHeader ? chrome?.setToolPane : undefined}
            className={cn(
              "flex min-w-0 flex-1 flex-col overflow-hidden",
              inset &&
                "rounded-[10px] border border-hairline bg-background shadow-[inset_0_1px_0_var(--surface-rim),var(--pane-shadow)] max-[700px]:rounded-none max-[700px]:border-0 max-[700px]:shadow-none",
            )}
            aria-label={workspaceLabel}
          >
            <PopoverBoundaryContext.Provider value={companionRef}>
              {workspaceHeader}
            </PopoverBoundaryContext.Provider>
            <div className="min-h-0 flex-1">{workspace}</div>
          </section>
          {chatSidebarVisible || chatSidebarReplacement ? (
            <>
              <ResizeHandle
                className={cn(
                  "right-[calc(var(--workspace-chat-sidebar-width)-5px)]",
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
                      ? "overflow-hidden rounded-[10px] border border-hairline max-[700px]:rounded-none max-[700px]:border-0"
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
