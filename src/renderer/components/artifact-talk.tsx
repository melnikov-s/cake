import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import type { ArtifactRecord } from "../../contracts/artifacts/artifact-contract";
import { captureTime } from "../../contracts/desktop/capture-text";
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

/** Intercepts pen gestures above the inert frame. Only view geometry crosses into the drawing. */
export const ArtifactInk = observer(function ArtifactInk({ talk }: { talk: ArtifactTalkStore }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<number | undefined>(undefined);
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
  return (
    <>
      <canvas
        ref={ref}
        aria-label="Temporary drawing marks"
        width={Math.round(size.width * size.ratio)}
        height={Math.round(size.height * size.ratio)}
        tabIndex={-1}
        className={cn(
          "absolute inset-0 h-full w-full touch-none outline-none",
          talk.tool === "Pan"
            ? "cursor-grab"
            : talk.tool === "Move"
              ? "cursor-move"
              : "cursor-crosshair",
        )}
        onPointerDown={(event) => {
          if (sending || pointer.current !== undefined || event.button > 1) return;
          event.preventDefault();
          const canvas = event.currentTarget;
          canvas.focus();
          canvas.setPointerCapture(event.pointerId);
          pointer.current = event.pointerId;
          talk.begin(point(canvas, event), event.timeStamp, space.current || event.button === 1);
        }}
        onPointerMove={(event) => {
          if (event.pointerId === pointer.current)
            talk.move(point(event.currentTarget, event), event.timeStamp);
        }}
        onPointerUp={(event) => {
          if (event.pointerId !== pointer.current) return;
          pointer.current = undefined;
          talk.move(point(event.currentTarget, event), event.timeStamp);
          talk.end();
        }}
        onLostPointerCapture={(event) => {
          if (pointer.current === event.pointerId) {
            pointer.current = undefined;
            talk.end(true);
          }
        }}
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
