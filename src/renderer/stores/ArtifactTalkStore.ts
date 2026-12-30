import { child, computed, createStore, Store } from "r-state-tree";
import type { ArtifactRecord } from "../../contracts/artifacts/artifact-contract";
import type { ArtifactWindowTarget } from "../../contracts/artifacts/artifact-window";
import {
  numberedCaptureDrawings,
  type CaptureDrawing,
  type CapturePoint,
} from "../../contracts/desktop/screen-capture-data";
import type { Client } from "../client/Client";
import { captureMarks } from "../screen-capture/capture-marks";
import { captureNarrationText } from "../screen-capture/capture-narration";
import { drawingCrops, toScene, type DrawingView } from "../screen-capture/drawing-crops";
import { CaptureRecordingStore } from "./CaptureRecordingStore";
import type { DictationStore } from "./DictationStore";

type Stroke = Extract<CaptureDrawing, { kind: "freehand" }>;
type Tool = "Draw" | "Move" | "Erase" | "Pan";
interface Drag {
  tool: Tool;
  start: CapturePoint;
  time: number;
  before: readonly Stroke[];
  index: number;
}

/** One artifact window, never the workspace selection, owns this temporary message. */
export class ArtifactTalkStore extends Store<{
  target: ArtifactWindowTarget;
  client: Client;
  dictation(): DictationStore;
}> {
  record?: ArtifactRecord;
  error?: string;
  sending = false;
  tool: Tool = "Draw";
  view?: DrawingView;
  private port?: MessagePort;
  private messageId?: string;
  private history: readonly (readonly Stroke[])[] = [];
  private drawings: readonly Stroke[] = [];
  private drag?: Drag;

  @child get recording(): CaptureRecordingStore | undefined {
    return this.record
      ? createStore(CaptureRecordingStore, {
          speech: this.props.dictation().props,
          dictation: this.props.dictation,
        })
      : undefined;
  }

  /** Only the selected frame gets a private channel. It can report geometry, never an action. */
  connect(frame: Window, token: string) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = ({ data }) => {
      if (this.port !== port1 || !data) return;
      const { x, y, zoom } = data;
      if (
        [x, y, zoom].every(Number.isFinite) &&
        Math.abs(x) < 1e9 &&
        Math.abs(y) < 1e9 &&
        zoom >= 0.1 &&
        zoom <= 30
      )
        this.view = { x, y, zoom };
    };
    frame.postMessage({ type: "cake-drawing-connect", token }, "*", [port2]);
    if (this.record) port1.postMessage({ type: "cover", active: true });
    return () => {
      port1.postMessage({ type: "disconnect" });
      port1.close();
      if (this.port === port1) {
        this.port = undefined;
        this.view = undefined;
        this.recording?.pause();
      }
    };
  }

  async start(record: ArtifactRecord) {
    const { target } = this.props;
    if (
      !target.sessionId ||
      !this.view ||
      this.record ||
      target.lineageId !== record.artifact.id ||
      record.artifact.kind !== "widget"
    )
      return;
    this.record = record;
    this.messageId = crypto.randomUUID();
    this.error = undefined;
    this.port?.postMessage({ type: "cover", active: true });
    await this.recording!.start();
  }

  toggle() {
    const recording = this.recording;
    if (!recording || this.sending) return;
    if (recording.paused) void recording.resume();
    else if (recording.active) recording.pause();
    else if (!recording.recognitionError && !recording.recognizing) void recording.start();
  }

  private time(timestamp: number) {
    const recording = this.recording!;
    return recording.active ? recording.timeOf(timestamp) : recording.elapsedMs;
  }
  @computed get marks() {
    return captureMarks(this.drawings, 1);
  }
  get canUndo() {
    return this.history.length > 0 || (!!this.drag && this.drawings !== this.drag.before);
  }
  undo() {
    if (this.sending) return;
    this.end();
    const before = this.history.at(-1);
    if (!before) return;
    this.drawings = before;
    this.history = this.history.slice(0, -1);
  }
  private hit(point: CapturePoint) {
    const radius = 10 / this.view!.zoom;
    return numberedCaptureDrawings(this.drawings, {
      x: point.x - radius,
      y: point.y - radius,
      width: radius * 2,
      height: radius * 2,
    }).at(-1)?.number;
  }
  begin(point: CapturePoint, timestamp: number, pan: boolean) {
    // The end of the last gesture may never have arrived. Its marks are still the user's.
    this.end();
    if (this.sending || !this.record || !this.view) return;
    const start = toScene(point, this.view);
    const tool = pan ? "Pan" : this.tool;
    this.drag = {
      tool,
      start,
      time: this.time(timestamp),
      before: this.drawings,
      index: (this.hit(start) ?? 0) - 1,
    };
    this.move(point, timestamp);
  }
  move(point: CapturePoint, timestamp: number) {
    const drag = this.drag;
    if (!drag || !this.view) return;
    const { tool, before, start, index, time } = drag;
    const scene = toScene(point, this.view);
    if (tool === "Pan") {
      const { zoom } = this.view;
      this.navigate({ x: point.x - start.x * zoom, y: point.y - start.y * zoom, zoom });
    } else if (tool === "Draw") {
      const stroke = this.drawings[before.length];
      this.drawings = [
        ...before,
        {
          kind: "freehand",
          label: "",
          points: [...(stroke?.points ?? []), scene],
          drawn: { start: time, end: Math.max(time, this.time(timestamp)) },
        },
      ];
    } else if (tool === "Move" && index >= 0) {
      this.drawings = before.map((stroke, i) =>
        i !== index
          ? stroke
          : {
              ...stroke,
              points: stroke.points.map(({ x, y }) => ({
                x: x + scene.x - start.x,
                y: y + scene.y - start.y,
              })),
            },
      );
    } else if (tool === "Erase") {
      const hit = this.hit(scene);
      if (hit) this.drawings = this.drawings.filter((_, i) => i !== hit - 1);
    }
  }
  /**
   * Finishes a gesture as one step for Undo, also when the system interrupted it. What the user
   * already sees stays: the stroke so far, a mark where it was moved to, marks that were erased.
   */
  end() {
    if (!this.drag) return;
    const { before } = this.drag;
    if (this.drawings !== before) this.history = [...this.history, before];
    this.drag = undefined;
  }
  private navigate(view: DrawingView) {
    this.view = view;
    this.port?.postMessage({ type: "view", ...view });
  }
  wheel(point: CapturePoint, dx: number, dy: number, zooming: boolean) {
    if (!this.view || this.drag || this.sending) return;
    const { x, y, zoom } = this.view;
    if (!zooming) return this.navigate({ x: x - dx, y: y - dy, zoom });
    const next = Math.max(0.1, Math.min(30, zoom * Math.exp(-dy / 300)));
    this.navigate({
      x: point.x + ((x - point.x) * next) / zoom,
      y: point.y + ((y - point.y) * next) / zoom,
      zoom: next,
    });
  }

  cancel() {
    if (!this.sending) this.clear();
  }
  private clear() {
    this.record = undefined;
    this.port?.postMessage({ type: "cover", active: false });
    this.drag = undefined;
    this.history = [];
    this.drawings = [];
    this.tool = "Draw";
    this.error = undefined;
    this.messageId = undefined;
  }

  async send() {
    const { record, recording, port } = this;
    const {
      target: { sessionId, lineageId },
      client,
    } = this.props;
    if (
      this.sending ||
      !record ||
      !recording ||
      !sessionId ||
      !port ||
      !this.view ||
      lineageId !== record.artifact.id
    )
      return;
    this.sending = true;
    this.end();
    this.error = undefined;
    try {
      if (!recording.active && recording.recognitionError) recording.retry();
      await recording.stop();
      if (recording.recognitionError) throw new Error(recording.recognitionError);
      const { marks } = this;
      const transcript = captureNarrationText({
        words: recording.words,
        untimed: recording.untimed,
        marks,
        rect: undefined,
      });
      if (!transcript) throw new Error("No speech or marks yet. Resume recording or draw a mark.");
      const { attachments, captions } = await drawingCrops(port, marks);
      if (this.port !== port) throw new Error("The drawing reloaded. Try sending again.");
      this.signal.throwIfAborted();
      await client.sessionChats.prompt(
        {
          sessionId,
          // A remote outbox supplies its own stable ID through reconnects. Locally
          // keep one across retries, including a lost delivery acknowledgement.
          ...(!client.outbox && { clientId: this.messageId! }),
          text: [
            `Talk & Draw on cake://artifact/${lineageId}@r${record.artifact.revision}`,
            transcript,
            ...captions,
          ].join("\n"),
          attachments,
          renderUserMessageAsMarkdown: false,
        },
        { signal: this.signal },
      );
      this.clear();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.sending = false;
    }
  }
}
