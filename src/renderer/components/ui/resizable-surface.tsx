import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ResizeHandle } from "./resize-handle";

/** View-local geometry; never stored in the document rendered by the surface. */
export function ResizableSurface({
  children,
  label,
  renderExpanded,
  fill = false,
  subtleGrip = false,
}: {
  children: ReactNode;
  label: string;
  /** Fill an accessory pane instead of using an inline height/resize grip. */
  fill?: boolean;
  /** Let the resize affordance serve as the only rule at the inline edge. */
  subtleGrip?: boolean;
  renderExpanded?: (targetRef: (node: HTMLDivElement | null) => void) => ReactNode;
}) {
  const [height, setHeight] = useState(600);
  const inline = useRef<HTMLDivElement>(null);
  const [mount] = useState(() => {
    const element = document.createElement("div");
    element.className = "h-full min-h-0 w-full overflow-hidden";
    return element;
  });
  const move = useCallback(
    (target: HTMLDivElement | null) => {
      if (!target || mount.parentElement === target) return;
      if (!mount.isConnected) target.append(mount);
      else {
        // A normal append/reparent reloads iframe documents. Chromium's atomic
        // move preserves the browsing context, including unsaved editor state.
        // SAFETY: Electron 44's Chromium supports Element.moveBefore; our pinned
        // TypeScript DOM declarations predate this standard DOM method.
        (
          target as HTMLDivElement & { moveBefore(node: Node, child: Node | null): void }
        ).moveBefore(mount, null);
      }
    },
    [mount],
  );
  useLayoutEffect(() => move(inline.current), [move]);
  // Ref detachment runs before removal of the fullscreen DOM subtree. Restore
  // the connected iframe atomically then, not in a later layout effect.
  const expandedRef = useCallback(
    (node: HTMLDivElement | null) => move(node ?? inline.current),
    [move],
  );
  return (
    <div className={fill ? "relative h-full min-h-0 min-w-0" : "relative min-w-0"}>
      <div
        ref={inline}
        className={fill ? "h-full min-h-0" : undefined}
        style={fill ? undefined : { height }}
      />
      {createPortal(children, mount)}
      {renderExpanded?.(expandedRef)}
      {!fill && !renderExpanded && (
        <div className={subtleGrip ? "relative h-7" : "relative h-7 border-t border-border"}>
          <ResizeHandle
            label={`Resize ${label}`}
            value={height}
            min={240}
            max={1200}
            edge="top"
            className={
              subtleGrip
                ? "inset-0 h-full after:top-1/2 after:bg-border/60"
                : "inset-0 h-full after:bg-border"
            }
            onChange={setHeight}
          />
        </div>
      )}
    </div>
  );
}
