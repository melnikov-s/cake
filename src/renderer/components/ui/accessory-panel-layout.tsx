import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { cn } from "@/lib/utils";
import { TranscriptVisibilityContext } from "../transcript-visibility-context";
import { ChatActionsContext } from "./workspace-header";

const SIDE_BY_SIDE_MIN_WIDTH = 860;
const MIN_PANEL_WIDTH = 320;

/** Responsive parent-surface accessory: right-hand panel when wide, replacement when narrow. */
export function AccessoryPanelLayout({
  open,
  width,
  resizeLabel,
  children,
  panel,
  replacementHeader,
  onWidthChange,
  registerPrimaryVisibility,
  dataSlot = "accessory-panel-layout",
}: {
  open: boolean;
  width: number;
  resizeLabel: string;
  children: ReactNode;
  panel: ReactNode;
  /**
   * Shown above the panel, with the chat's actions, while it replaces the parent surface and that
   * surface's own header.
   */
  replacementHeader?: ReactNode;
  onWidthChange(width: number): void;
  registerPrimaryVisibility?(isVisible: () => boolean): () => void;
  dataSlot?: string;
}) {
  const layoutRef = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    const update = () => setAvailableWidth(layout.getBoundingClientRect().width);
    update();
    if (!("ResizeObserver" in globalThis)) return;
    const resizeObserver = new globalThis.ResizeObserver(update);
    resizeObserver.observe(layout);
    return () => resizeObserver.disconnect();
  }, []);

  const chatActions = useContext(ChatActionsContext);
  const ancestorVisible = useContext(TranscriptVisibilityContext);
  const sideBySide = open && availableWidth >= SIDE_BY_SIDE_MIN_WIDTH;
  useLayoutEffect(
    () =>
      registerPrimaryVisibility?.(
        // Read current geometry: revealing a hidden companion precedes ResizeObserver delivery.
        () => {
          const layout = layoutRef.current;
          return Boolean(
            layout && (!open || layout.getBoundingClientRect().width >= SIDE_BY_SIDE_MIN_WIDTH),
          );
        },
      ),
    [registerPrimaryVisibility, open],
  );
  const maximumWidth = Math.max(MIN_PANEL_WIDTH, availableWidth * 0.6);
  const panelWidth = Math.min(maximumWidth, Math.max(MIN_PANEL_WIDTH, width));
  const style: CSSProperties &
    Record<"--accessory-panel-width" | "--accessory-divider-width", string> = {
    "--accessory-panel-width": sideBySide ? `${panelWidth}px` : "0px",
    "--accessory-divider-width": sideBySide ? "9px" : "0px",
  };

  return (
    <div
      ref={layoutRef}
      data-slot={dataSlot}
      data-presentation={open ? (sideBySide ? "side-by-side" : "replacement") : "closed"}
      className={cn(
        "grid h-full min-h-0 min-w-0 overflow-hidden",
        sideBySide
          ? "grid-cols-[minmax(0,1fr)_var(--accessory-divider-width)_var(--accessory-panel-width)]"
          : "grid-cols-1 grid-rows-1",
      )}
      style={style}
    >
      <div
        inert={open && !sideBySide}
        className={
          open && !sideBySide
            ? "invisible pointer-events-none col-start-1 row-start-1 h-full min-h-0 min-w-0 overflow-hidden"
            : "col-start-1 row-start-1 h-full min-h-0 min-w-0 overflow-hidden"
        }
      >
        <TranscriptVisibilityContext value={ancestorVisible && (!open || sideBySide)}>
          <ChatActionsContext value={open && !sideBySide ? undefined : chatActions}>
            {children}
          </ChatActionsContext>
        </TranscriptVisibilityContext>
      </div>
      {open && sideBySide && (
        <div className="relative z-30 col-start-2 row-start-1 bg-border/35">
          <ResizeHandle
            className="inset-0 h-full w-full"
            label={resizeLabel}
            value={panelWidth}
            min={MIN_PANEL_WIDTH}
            max={maximumWidth}
            edge="right"
            onChange={onWidthChange}
          />
        </div>
      )}
      {open && (
        <div
          className={cn(
            "min-h-0 min-w-0 overflow-hidden",
            sideBySide ? "col-start-3 row-start-1" : "col-start-1 row-start-1",
            sideBySide && "border-l border-border/65",
          )}
        >
          {/* One wrapper in both presentations, so a resize never remounts the panel. */}
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            {replacementHeader && !sideBySide && (
              <div className="flex h-[calc(2.25rem+1px)] shrink-0 items-center gap-2 border-b border-hairline bg-background px-3">
                <div className="min-w-0 flex-1">{replacementHeader}</div>
                {chatActions && (
                  <div
                    data-slot="chat-actions"
                    className="flex shrink-0 items-center gap-0.5 [app-region:no-drag]"
                  >
                    {chatActions}
                  </div>
                )}
              </div>
            )}
            <div className="min-h-0 min-w-0 flex-1">{panel}</div>
          </div>
        </div>
      )}
    </div>
  );
}
