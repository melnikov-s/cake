import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import type { ArtifactRecord } from "../../contracts/artifacts/artifact-contract";
import { captureTime } from "../../contracts/desktop/capture-text";
import { reportInterruptedStroke } from "../diagnostics/interrupted-strokes";
import { paintMarks } from "../screen-capture/drawing-crops";
import type { ArtifactTalkStore } from "../stores/ArtifactTalkStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import {
  EditIcon,
  EraserIcon,
  HandIcon,
  MicrophoneIcon,
  MoveIcon,
  PauseIcon,
  PlayIcon,
  SendIcon,
  UndoIcon,
} from "./ui/icons";
import { VoiceMeter } from "./ui/voice-meter";
import { LoadingSpinner } from "./ui/loading-state";
import { cn } from "../lib/utils";

export const ArtifactTalkControls = observer(function ArtifactTalkControls({
  talk,
  record,
}: {
  talk: ArtifactTalkStore;
  record: ArtifactRecord;
}) {
  const { recording, sending } = talk;
  if (!recording)
    return (
      talk.view && (
        <Button
          size="sm"
          variant="ghost"
          className="gap-1.5 text-foreground [app-region:no-drag]"
          onClick={(event) => {
            if (event.isTrusted) void talk.start(record);
          }}
        >
          <MicrophoneIcon />
          Talk & Draw
        </Button>
      )
    );
  const listening = recording.active && !recording.paused;
  const action = listening ? "Pause" : "Resume";
  return (
    <div
      role="toolbar"
      aria-label="Talk & Draw"
      className="flex shrink-0 items-center gap-1 [app-region:no-drag] max-[525px]:flex-wrap max-[525px]:justify-end"
    >
      <span
        className={cn(
          "flex items-center gap-1.5 px-1 text-xs font-medium tabular-nums",
          listening ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {sending || recording.phase === "starting" ? (
          <LoadingSpinner />
        ) : listening ? (
          <VoiceMeter level={recording.level} size="sm" />
        ) : (
          <span>{recording.paused ? "Paused" : "Stopped"}</span>
        )}
        {captureTime(recording.elapsedMs)}
      </span>
      <Button
        size="sm"
        variant="outline"
        className="gap-1"
        aria-label={action}
        aria-keyshortcuts="P"
        title={`${action} (P)`}
        disabled={
          sending ||
          (!recording.active && Boolean(recording.recognitionError || recording.recognizing))
        }
        onClick={(event) => {
          if (event.isTrusted) talk.toggle();
        }}
      >
        {listening ? <PauseIcon /> : <PlayIcon />}
        <span className="max-[600px]:sr-only">{action}</span>
      </Button>
      <IconButton
        tooltip="Undo mark"
        disabled={sending || !talk.canUndo}
        onClick={() => talk.undo()}
      >
        <UndoIcon />
      </IconButton>
      <Button
        size="sm"
        variant="ghost"
        disabled={sending}
        onClick={(event) => {
          if (event.isTrusted) talk.cancel();
        }}
      >
        Cancel
      </Button>
      <Button
        size="sm"
        className="gap-1"
        disabled={sending || !talk.view}
        title={`Send to ${talk.props.target.sessionId}`}
        onClick={(event) => {
          if (event.isTrusted) void talk.send();
        }}
      >
        <SendIcon />
        {sending ? "Sending…" : talk.error ? "Retry send" : "Send"}
      </Button>
    </div>
  );
});

const tools = [
  ["Draw", EditIcon],
  ["Move", MoveIcon],
  ["Erase", EraserIcon],
  ["Pan", HandIcon],
] as const;
const point = (canvas: HTMLCanvasElement, event: { clientX: number; clientY: number }) => {
  const bounds = canvas.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
};

interface Gesture {
  pointerId: number;
  readonly pointerType: string;
  readonly startedAt: number;
  idChanged: boolean;
  captureLost: boolean;
}
type EndingEvent = "pointerup" | "pointercancel" | "pointermove" | "pointerdown";
const pointerKind = (type: string) =>
  type === "pen" || type === "touch" ? type : ("mouse" as const);

/** Intercepts pen gestures above the inert frame. Only view geometry crosses into the drawing. */
export const ArtifactInk = observer(function ArtifactInk({ talk }: { talk: ArtifactTalkStore }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const space = useRef(false);
  const { view, marks, sending } = talk;
  const [size, setSize] = useState({ width: 0, height: 0, ratio: 1 });
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const measure = () =>
      setSize({
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        ratio: window.devicePixelRatio,
      });
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(canvas, { box: "device-pixel-content-box" });
    return () => resize.disconnect();
  }, []);
  useLayoutEffect(() => {
    const context = ref.current!.getContext("2d");
    if (!view || !context) return;
    const { width, height, ratio } = size;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    paintMarks(context, marks, view, width, height);
  }, [marks, size, view]);
  useEffect(() => {
    const canvas = ref.current!;
    canvas.focus();
    const key = (event: KeyboardEvent) => {
      if (!event.isTrusted || event.altKey || event.isComposing) return;
      if (event.code === "Space" && event.target === canvas) {
        event.preventDefault();
        space.current = true;
      }
      if (event.repeat) return;
      if (event.metaKey || event.ctrlKey) {
        if (event.code === "KeyZ" && !event.shiftKey) {
          event.preventDefault();
          talk.undo();
        }
      } else if (event.code === "KeyP") {
        event.preventDefault();
        talk.toggle();
      }
    };
    const release = (event: KeyboardEvent) => {
      if (event.code === "Space") space.current = false;
    };
    const blur = () => {
      space.current = false;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      talk.wheel(point(canvas, event), event.deltaX, event.deltaY, event.ctrlKey || event.metaKey);
    };
    const closing = (event: BeforeUnloadEvent) => {
      if (!talk.record) return;
      event.preventDefault();
      event.returnValue = false;
      talk.recording?.pause();
      talk.error = "Send or cancel Talk & Draw before closing this window.";
    };
    window.addEventListener("beforeunload", closing);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", blur);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      window.removeEventListener("beforeunload", closing);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", blur);
      canvas.removeEventListener("wheel", wheel);
    };
  }, [talk]);
  useEffect(() => {
    const canvas = ref.current!;
    const finish = (event: PointerEvent, type: EndingEvent) => {
      const ended = gesture.current;
      if (!ended) return;
      gesture.current = undefined;
      if (type === "pointerup") talk.move(point(canvas, event), event.timeStamp);
      talk.end();
      if (type === "pointerup" && !ended.idChanged && !ended.captureLost) return;
      reportInterruptedStroke({
        event: type,
        reason: `${pointerKind(ended.pointerType)}-${pointerKind(event.pointerType)}`,
        idChanged: ended.idChanged,
        captureLost: ended.captureLost,
        buttons: Math.min(63, Math.max(0, event.buttons)),
        durationMs: Math.min(3_600_000, Math.max(0, Math.round(event.timeStamp - ended.startedAt))),
      });
    };
    /**
     * Chromium on macOS decides for each event whether it is a pen or the mouse, so one stroke of an
     * Apple Pencil through Sidecar can go on, or end, as the mouse with another ID. A finger can't.
     */
    const belongs = (event: PointerEvent) => {
      const active = gesture.current;
      if (!active) return false;
      if (event.pointerId === active.pointerId) return true;
      if (event.pointerType === "touch" || active.pointerType === "touch") return false;
      active.pointerId = event.pointerId;
      active.idChanged = true;
      capture(event.pointerId);
      return true;
    };
    const capture = (pointerId: number) => {
      try {
        canvas.setPointerCapture(pointerId);
      } catch {
        // The pointer is gone already. The window still hears what follows.
      }
    };
    const down = (event: PointerEvent) => {
      if (event.target !== canvas || talk.sending || event.button > 1) return;
      const active = gesture.current;
      // A second finger or a resting hand. A pointer that lost its end makes room for the next.
      if (active && !active.captureLost && !belongs(event)) return;
      if (active) finish(event, "pointerdown");
      event.preventDefault();
      canvas.focus();
      gesture.current = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        startedAt: event.timeStamp,
        idChanged: false,
        captureLost: false,
      };
      capture(event.pointerId);
      talk.begin(point(canvas, event), event.timeStamp, space.current || event.button === 1);
    };
    const move = (event: PointerEvent) => {
      if (!belongs(event)) return;
      // Nothing is pressed any more, so the end of the stroke was missed.
      if (event.buttons === 0) finish(event, "pointermove");
      else talk.move(point(canvas, event), event.timeStamp);
    };
    const up = (event: PointerEvent) => {
      if (belongs(event)) finish(event, "pointerup");
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === gesture.current?.pointerId) finish(event, "pointercancel");
    };
    // Capture only says where events go. The stroke goes on until something else ends it.
    const lost = (event: PointerEvent) => {
      if (event.pointerId === gesture.current?.pointerId) gesture.current.captureLost = true;
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("lostpointercapture", lost);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("lostpointercapture", lost);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  }, [talk]);
  return (
    <>
      <canvas
        ref={ref}
        aria-label="Temporary drawing marks"
        width={Math.round(size.width * size.ratio)}
        height={Math.round(size.height * size.ratio)}
        tabIndex={-1}
        className={cn(
          // Selected text under the pen would start a drag, which cancels the stroke.
          "absolute inset-0 h-full w-full touch-none select-none outline-none",
          talk.tool === "Pan"
            ? "cursor-grab"
            : talk.tool === "Move"
              ? "cursor-move"
              : "cursor-crosshair",
        )}
      />
      <div
        role="toolbar"
        aria-label="Mark tools"
        className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border/70 bg-popover/95 p-1 shadow-md backdrop-blur-md"
      >
        {tools.map(([tool, Icon]) => (
          <IconButton
            key={tool}
            tooltip={tool === "Pan" ? "Pan (Space + drag)" : `${tool} marks`}
            aria-pressed={talk.tool === tool}
            disabled={sending}
            onClick={() => {
              talk.tool = tool;
            }}
          >
            <Icon />
          </IconButton>
        ))}
      </div>
      <div className="absolute bottom-3 left-3 flex items-center rounded-md border border-border/70 bg-popover/95 shadow-xs">
        {[-1, 1].map((direction) => (
          <Button
            key={direction}
            variant="ghost"
            size="sm"
            disabled={sending}
            aria-label={direction < 0 ? "Zoom out" : "Zoom in"}
            onClick={() => {
              const canvas = ref.current!;
              talk.wheel(
                { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 },
                0,
                -direction * 70,
                true,
              );
            }}
          >
            {direction < 0 ? "−" : "+"}
          </Button>
        ))}
        <span className="order-first min-w-12 text-center text-xs tabular-nums">
          {view && `${Math.round(view.zoom * 100)}%`}
        </span>
      </div>
    </>
  );
});
