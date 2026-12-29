import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { showInPlace } from "@/lib/frame-in-place";
import { ResizeHandle } from "./resize-handle";

/** Newer than the DOM declarations of our pinned TypeScript, and missing in Safari. */
interface AtomicMoveTarget {
  moveBefore(node: Node, child: Node | null): void;
}
const hasMoveBefore = (target: Element): target is Element & AtomicMoveTarget =>
  "moveBefore" in target;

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
  // An ordinary move reloads the frame, and with it goes unsaved work. An atomic move keeps it.
  // Safari has none, so there the frame stays where it is and only its layout changes.
  const putBack = useRef<(() => void) | undefined>(undefined);
  const show = useCallback(
    (target: HTMLDivElement | null) => {
      if (!target || mount.parentElement === target) return;
      if (!mount.isConnected) target.append(mount);
      else if (hasMoveBefore(target)) target.moveBefore(mount, null);
      else putBack.current = showInPlace(mount, target);
    },
    [mount],
  );
  useLayoutEffect(() => show(inline.current), [show]);
  // Ref detachment runs before removal of the fullscreen DOM subtree. Restore
  // the connected iframe atomically then, not in a later layout effect.
  const expandedRef = useCallback(
    (node: HTMLDivElement | null) => {
      putBack.current?.();
      putBack.current = undefined;
      show(node ?? inline.current);
    },
    [show],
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
