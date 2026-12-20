import { Store, child, createStore, observable } from "r-state-tree";
import {
  captureAnnotationText,
  captureDrawingAnchor,
  captureRect,
  type CaptureDrawing,
  type CaptureMode,
  type CapturePoint,
  type CaptureRect,
  type ScreenCaptureSnapshot,
} from "../../contracts/desktop/screen-capture-data";
import type { Client } from "../client/Client";
import {
  DEFAULT_CAPTURE_ANNOTATION_COLOR,
  type CaptureAnnotationColor,
} from "../../utils/capture-annotation-colors";
import { DictationStore } from "./DictationStore";
import { SpeechInputSettingsStore } from "./SpeechInputSettingsStore";
import { CaptureDestinationPickerStore } from "./CaptureDestinationPickerStore";
import { automaticCaptureBounds } from "../screen-capture/capture-bounds";

/** Ephemeral overlay editing state; image and numbered text share one export projection. */
export class ScreenCaptureOverlayStore extends Store<{
  client: Pick<Client["electron"], "screenCaptureState" | "finishScreenCapture">;
  speech: Pick<DictationStore["props"], "client" | "microphone" | "postProcess">;
  copy(image: string, text: string): Promise<void>;
  renderImage(
    image: string,
    drawings: readonly CaptureDrawing[],
    rect: CaptureRect | undefined,
    maxDimension: number,
    color: CaptureAnnotationColor,
  ): Promise<string>;
}> {
  snapshot: ScreenCaptureSnapshot | undefined;
  mode: CaptureMode = "crop";
  readonly drawings: CaptureDrawing[] = observable([]);
  readonly stroke: CapturePoint[] = observable([]);
  capturePreview: CaptureRect | undefined;
  dragStart: CapturePoint | undefined;
  dragEnd: CapturePoint | undefined;
  editingIndex: number | undefined;
  editingNew = false;
  label = "";
  busy = false;
  copied = false;
  cancelled = false;
  autoOpenNote = true;
  submitting = false;
  error: string | undefined;
  initializing = false;
  annotationColor: CaptureAnnotationColor = DEFAULT_CAPTURE_ANNOTATION_COLOR;

  @child
  get destinationPicker(): CaptureDestinationPickerStore | undefined {
    const snapshot = this.snapshot;
    return snapshot
      ? createStore(CaptureDestinationPickerStore, {
          routing: () => snapshot.routing,
          initialDestination:
            snapshot.routing.batch?.destination ?? snapshot.routing.defaultDestination,
        })
      : undefined;
  }

  selectColor(color: CaptureAnnotationColor) {
    if (this.busy || this.cancelled) return;
    this.annotationColor = color;
    this.copied = false;
  }

  toggleAutoOpenNote() {
    if (this.busy || this.cancelled) return;
    this.autoOpenNote = !this.autoOpenNote;
  }

  @child get speechPreferences(): SpeechInputSettingsStore {
    return createStore(SpeechInputSettingsStore);
  }
  @child get dictationStore(): DictationStore {
    return createStore(DictationStore, {
      ...this.props.speech,
      preferences: this.speechPreferences,
      routedVoices: true,
    });
  }

  get awaitingMuteState() {
    const voice = this.snapshot?.routing.dictation;
    return Boolean(
      voice?.enabled &&
      voice.muted === undefined &&
      !this.dictationStore.state &&
      this.dictationStore.muted,
    );
  }

  async initialize() {
    if (this.initializing || this.snapshot || this.cancelled || this.signal.aborted) return;
    this.initializing = true;
    this.error = undefined;
    try {
      const snapshot = await this.props.client.screenCaptureState({ signal: this.signal });
      if (!this.signal.aborted && !this.cancelled) {
        this.annotationColor = snapshot.routing.annotationColor;
        this.autoOpenNote = snapshot.routing.autoOpenNote ?? true;
        const voice = snapshot.routing.dictation;
        const recognition = voice.recognition;
        this.speechPreferences.preferences = {
          ...this.speechPreferences.values,
          speechStartThreshold: recognition.thresholds.start,
          speechContinueThreshold: recognition.thresholds.continuation,
          minimumSpeechMs: recognition.minimumSpeechMs,
          prerollMs: recognition.prerollMs,
          maximumUtteranceSeconds: recognition.maximumUtteranceSeconds,
          // An older relay may strip the selection. Only explicit null allows everyone.
          dictationVoiceIds: voice.voiceIds === undefined ? [] : voice.voiceIds,
        };
        // Seed mute before annotation focus can start capture. The live shared observation
        // may have arrived during snapshot loading; never overwrite it with older routing.
        // Unknown legacy routing cannot authorize a microphone. Shared observation can
        // subsequently synchronize it through DictationStore.applyState as usual.
        this.dictationStore.muted = this.dictationStore.state?.muted ?? voice.muted ?? true;
        this.dictationStore.enabled = voice.enabled;
        this.dictationStore.phase = voice.enabled ? "paused" : "off";
        this.dictationStore.deviceId = voice.deviceId;
        this.dictationStore.textProcessingMode = voice.textProcessingMode;
        // Publish only after voice initialization; annotation focus must never see defaults.
        this.snapshot = snapshot;
      }
    } catch (error) {
      if (!this.signal.aborted && !this.cancelled) this.reportError(error);
    } finally {
      this.initializing = false;
    }
  }

  beginCapturePreview() {
    if (
      !this.snapshot ||
      this.busy ||
      this.cancelled ||
      this.capturePreview ||
      this.editingIndex !== undefined
    )
      return;
    if (this.snapshot.automaticTopInset === null) {
      this.error = "Menu-bar geometry is unavailable. Select a capture region manually.";
      return;
    }
    // Include a drawing still under the pointer, but never let its later release crop/draw again.
    const pending = this.pendingDrawing;
    if (pending) this.drawings.push(pending);
    this.abandonDrag();
    this.capturePreview = automaticCaptureBounds(
      this.drawings,
      this.snapshot.width,
      this.snapshot.height,
      this.snapshot.automaticTopInset,
    );
    this.copied = false;
  }
  updateCapturePreview(rect: CaptureRect) {
    if (this.capturePreview) this.capturePreview = rect;
  }
  cancelCapturePreview() {
    this.capturePreview = undefined;
  }
  async releaseCapturePreview() {
    const rect = this.capturePreview;
    this.cancelCapturePreview();
    if (rect) await this.capture(rect);
  }
  setMode(mode: CaptureMode) {
    this.cancelCapturePreview();
    this.commitLabel();
    this.abandonDrag();
    this.mode = mode;
  }
  get selection() {
    return (
      this.capturePreview ??
      (this.mode === "crop" && this.dragStart && this.dragEnd
        ? captureRect(this.dragStart, this.dragEnd)
        : undefined)
    );
  }
  get pendingDrawing(): CaptureDrawing | undefined {
    if (!this.dragStart || !this.dragEnd || this.mode === "crop") return undefined;
    return this.mode === "freehand"
      ? { kind: "freehand", points: this.stroke.slice(), label: "" }
      : { kind: "arrow", start: this.dragEnd, end: this.dragStart, label: "" };
  }
  get numberedDrawings(): CaptureDrawing[] {
    return this.snapshot?.routing.batch
      ? this.drawings.map((drawing, index) => ({ ...drawing, number: this.numberAt(index) }))
      : this.drawings.slice();
  }
  numberAt(index: number) {
    return (this.snapshot?.routing.batch?.firstNumber ?? 1) + index;
  }
  get editingDraft() {
    return this.editingIndex !== undefined && !this.drawings[this.editingIndex]?.label;
  }
  get labelPoint() {
    const drawing = this.editingIndex === undefined ? undefined : this.drawings[this.editingIndex];
    return drawing && captureDrawingAnchor(drawing);
  }
  begin(point: CapturePoint) {
    if (
      !this.snapshot ||
      this.busy ||
      this.cancelled ||
      this.capturePreview ||
      this.editingIndex !== undefined
    )
      return;
    this.copied = false;
    this.dragStart = point;
    this.dragEnd = point;
    this.stroke.splice(0, this.stroke.length, point);
  }
  move(point: CapturePoint) {
    if (!this.dragStart) return;
    this.dragEnd = point;
    if (this.mode === "freehand") this.stroke.push(point);
  }
  end(point: CapturePoint) {
    if (!this.dragStart || this.busy || this.cancelled) return;
    this.move(point);
    const rect = captureRect(this.dragStart, point);
    const drawing = this.pendingDrawing;
    const length =
      this.mode === "freehand"
        ? this.stroke.reduce(
            (sum, current, index) =>
              index === 0
                ? sum
                : sum +
                  Math.hypot(
                    current.x - this.stroke[index - 1]!.x,
                    current.y - this.stroke[index - 1]!.y,
                  ),
            0,
          )
        : Math.hypot(rect.width, rect.height);
    this.abandonDrag();
    if (length < 5) return;
    if (this.mode === "crop") {
      if (rect.width >= 2 && rect.height >= 2) void this.capture(rect);
    } else if (drawing) {
      this.drawings.push(drawing);
      if (this.autoOpenNote) {
        this.editingIndex = this.drawings.length - 1;
        this.editingNew = true;
        this.label = "";
      }
    }
  }
  abandonDrag() {
    this.dragStart = undefined;
    this.dragEnd = undefined;
    this.stroke.splice(0);
  }
  editLabel(index: number) {
    if (this.busy || this.cancelled || !this.drawings[index]) return;
    this.commitLabel();
    this.editingIndex = index;
    this.editingNew = false;
    this.label = this.drawings[index]!.label;
  }
  cancelLabel() {
    if (this.editingIndex !== undefined && this.editingNew)
      this.drawings.splice(this.editingIndex, 1);
    this.editingIndex = undefined;
    this.label = "";
  }
  deleteLabel() {
    if (this.editingIndex !== undefined) this.drawings.splice(this.editingIndex, 1);
    this.editingIndex = undefined;
    this.label = "";
    this.copied = false;
  }
  escape() {
    if (this.capturePreview) this.cancelCapturePreview();
    else if (this.editingIndex !== undefined) this.cancelLabel();
    else if (this.dragStart) this.abandonDrag();
    else void this.cancel();
  }
  commitLabel() {
    const index = this.editingIndex;
    if (index !== undefined && this.drawings[index]) {
      this.drawings.splice(index, 1, { ...this.drawings[index]!, label: this.label.trim() });
      this.copied = false;
    }
    this.editingIndex = undefined;
    this.label = "";
  }
  undo() {
    this.commitLabel();
    this.drawings.pop();
    this.copied = false;
  }
  async capture(rect?: CaptureRect, copy = false, next = false) {
    if (!this.snapshot || this.busy || this.cancelled) return;
    const destination =
      this.snapshot.routing.batch?.destination ?? this.destinationPicker?.destination;
    if (!copy && !destination) {
      this.error = "Choose a destination before attaching the screenshot.";
      return;
    }
    this.commitLabel();
    const drawings = this.numberedDrawings;
    const annotationText = captureAnnotationText(drawings, rect);
    this.busy = true;
    this.error = undefined;
    try {
      const image = await this.props.renderImage(
        this.snapshot.image,
        drawings,
        rect,
        this.snapshot.maxDimension,
        this.annotationColor,
      );
      if (this.signal.aborted || this.cancelled) return;
      if (copy) {
        await this.props.copy(image, annotationText);
        this.copied = true;
      } else if (destination) {
        this.submitting = true;
        const submission = { image, annotationText, destination };
        if (next) Object.assign(submission, { advanceBy: drawings.length });
        await this.props.client.finishScreenCapture(
          submission,
          this.annotationColor,
          this.completionOptions,
        );
      }
    } catch (error) {
      if (!this.signal.aborted && !this.cancelled) this.reportError(error);
    } finally {
      this.submitting = false;
      this.busy = false;
    }
  }
  async cancel(endBatch = false) {
    if (this.cancelled || this.submitting) return;
    this.cancelCapturePreview();
    this.cancelled = true;
    try {
      const options = this.completionOptions;
      if (endBatch) Object.assign(options, { endBatch });
      await this.props.client.finishScreenCapture(undefined, this.annotationColor, options);
    } catch (error) {
      if (!this.signal.aborted) {
        this.cancelled = false;
        this.reportError(error);
      }
    }
  }
  private get completionOptions() {
    const options = { signal: this.signal };
    if ((this.snapshot?.routing.autoOpenNote ?? true) !== this.autoOpenNote)
      Object.assign(options, { autoOpenNote: this.autoOpenNote });
    return options;
  }

  private reportError(error: unknown) {
    this.error = error instanceof Error ? error.message : String(error);
  }
}
