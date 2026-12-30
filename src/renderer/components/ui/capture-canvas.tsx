import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CaptureDrawing,
  CaptureMode,
  CapturePoint,
  CaptureRect,
} from "../../../contracts/desktop/screen-capture-data";
import { layoutCapture } from "../../screen-capture/capture-layout";
import {
  loadCaptureImage,
  paintCapture,
  paintCaptureSelection,
} from "../../screen-capture/render-capture";
import type { CaptureAnnotationColor } from "../../../utils/capture-annotation-colors";
import { Button } from "./button";
import { cn } from "../../lib/utils";

/** Controlled screenshot editing surface. DOM measurements and pointer capture stay here;
 * the workflow owner decides whether a gesture crops or creates an annotation.
 */
export function CaptureCanvas({
  image,
  drawings,
  pending,
  selection,
  selectedMark,
  mode,
  disabled,
  onEdit,
  onBegin,
  onMove,
  onEnd,
  onAbandon,
  color,
  onError,
}: {
  image: string;
  drawings: readonly CaptureDrawing[];
  pending?: CaptureDrawing;
  selection?: CaptureRect;
  /** The number to point out among the marks. */
  selectedMark?: number;
  mode: CaptureMode;
  disabled?: boolean;
  onEdit?(index: number): void;
  /** `timestamp` is when the pointer went down or up, on the clock of `performance.now()`. */
  onBegin(point: CapturePoint, timestamp: number): void;
  onMove(point: CapturePoint): void;
  onEnd(point: CapturePoint, timestamp: number): void;
  onAbandon(): void;
  color: CaptureAnnotationColor;
  onError(error: unknown): void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState<HTMLImageElement>();
  const layout = useMemo(
    () => loaded && layoutCapture(drawings, loaded.naturalWidth, loaded.naturalHeight),
    [drawings, loaded],
  );
  const activePointer = useRef<number | undefined>(undefined);
  const callbacks = useRef({ onMove, onEnd, onAbandon, onError });
  callbacks.current = { onMove, onEnd, onAbandon, onError };
  useEffect(() => {
    // Losing pointer capture only changes event routing. Keep the gesture until release
    // or an actual pointercancel, including when the pointer ends over the toolbar.
    const move = (event: PointerEvent) => {
      const canvas = canvasRef.current;
      if (canvas && activePointer.current === event.pointerId)
        callbacks.current.onMove(capturePoint(canvas, event));
    };
    const end = (event: PointerEvent) => {
      const canvas = canvasRef.current;
      if (!canvas || activePointer.current !== event.pointerId) return;
      activePointer.current = undefined;
      const point = capturePoint(canvas, event);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      callbacks.current.onEnd(point, event.timeStamp);
    };
    const cancel = (event: PointerEvent) => {
      if (activePointer.current !== event.pointerId) return;
      activePointer.current = undefined;
      callbacks.current.onAbandon();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      activePointer.current = undefined;
    };
  }, []);
  useEffect(() => {
    let active = true;
    void loadCaptureImage(image)
      .then((result) => {
        if (active) setLoaded(result);
      })
      .catch((error: unknown) => {
        if (active) callbacks.current.onError(error);
      });
    return () => {
      active = false;
    };
  }, [image]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !loaded || !layout) return;
    canvas.width = loaded.naturalWidth;
    canvas.height = loaded.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    paintCapture(context, loaded, layout, color, pending, selectedMark);
    if (selection) paintCaptureSelection(context, selection, color, layout.unit);
  }, [loaded, layout, pending, selection, selectedMark, color]);
  return (
    <div className={cn("relative h-full w-full", disabled && "cursor-not-allowed")}>
      <canvas
        aria-disabled={disabled}
        ref={canvasRef}
        aria-label={
          mode === "crop"
            ? "Drag to capture a region"
            : mode === "freehand"
              ? "Drag to draw freehand"
              : "Drag to draw an arrow"
        }
        data-slot="capture-canvas"
        className={cn(
          "block h-full w-full touch-none",
          mode === "crop" ? "cursor-crosshair" : "cursor-cell",
          disabled && "pointer-events-none",
        )}
        onPointerDown={(event) => {
          if (event.button !== 0 || !loaded || disabled || activePointer.current !== undefined)
            return;
          event.preventDefault();
          activePointer.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          onBegin(capturePoint(event.currentTarget, event), event.timeStamp);
        }}
      />
      {loaded &&
        layout?.markers.map((marker) => {
          const { index, number } = marker;
          return (
            <Button
              key={index}
              variant="ghost"
              aria-label={`Edit annotation ${number}`}
              disabled={disabled || !onEdit}
              className="absolute z-10 disabled:opacity-0 min-h-8 min-w-8 touch:min-h-10 touch:min-w-10 -translate-x-1/2 -translate-y-1/2 rounded-full p-0 opacity-0 focus-visible:opacity-100"
              style={{
                left: `${(marker.x / loaded.naturalWidth) * 100}%`,
                top: `${(marker.y / loaded.naturalHeight) * 100}%`,
                width: `${((marker.radius * 2 + 6 * layout.unit) / loaded.naturalWidth) * 100}%`,
                height: `${((marker.radius * 2 + 6 * layout.unit) / loaded.naturalHeight) * 100}%`,
              }}
              onClick={() => onEdit?.(index)}
            >
              {number}
            </Button>
          );
        })}
    </div>
  );
}

function capturePoint(
  canvas: HTMLCanvasElement,
  event: { clientX: number; clientY: number },
): CapturePoint {
  const bounds = canvas.getBoundingClientRect();
  return {
    x: Math.max(
      0,
      Math.min(canvas.width, ((event.clientX - bounds.left) * canvas.width) / bounds.width),
    ),
    y: Math.max(
      0,
      Math.min(canvas.height, ((event.clientY - bounds.top) * canvas.height) / bounds.height),
    ),
  };
}
