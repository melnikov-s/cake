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
import { WorkspaceCompanion } from "./workspace-companion";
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
  // No tool-side reading-width cap; keep only 5px so the splitter stays inside the workspace.
  // Clamp only the rendered width, retaining the preference when the window narrows.
  const chatSidebarMax = Math.max(0, width - 5);
  const visibleChatSidebarWidth = Math.min(chatSidebarWidth, chatSidebarMax);
  const workspaceStyle: CSSProperties & Record<"--workspace-chat-sidebar-width", string> = {
    "--workspace-chat-sidebar-width": `${visibleChatSidebarWidth}px`,
  };

  return (
    <main
      ref={workspaceRef}
      className={cn(
        "relative flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground",
        // Cross-origin widget frames otherwise swallow drag events even after
        // pointer capture. Restore their interaction as soon as resizing ends.
        resizing && "cursor-col-resize select-none [&_iframe]:pointer-events-none",
        className,
      )}
      style={workspaceStyle}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 min-w-0 flex-1">
          {/* The companion may take all but 5px; clip the tool surface so its toolbar never
              spills over the companion's tabs and intercepts their clicks. */}
          <section
            ref={workspaceHeader ? chrome?.setToolPane : undefined}
            className="flex min-w-0 flex-1 flex-col overflow-hidden"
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
                className="right-[calc(var(--workspace-chat-sidebar-width)-5px)]"
                label="Resize current session sidebar"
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
              <aside
                id="workspace-companion"
                ref={companionRef}
                data-popover-boundary
                aria-label="Current conversation companion"
                className="@container/session-pane flex w-[var(--workspace-chat-sidebar-width)] min-w-0 shrink-0 flex-col border-l border-hairline bg-background"
              >
                {chatSidebarReplacement ?? <WorkspaceCompanion>{chatSidebar}</WorkspaceCompanion>}
              </aside>
            </>
          ) : null}
        </div>
        {terminalDock}
      </div>
    </main>
  );
}
