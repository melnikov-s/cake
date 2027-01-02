import { Store, child, computed, createStore, observable } from "r-state-tree";
import {
  captureDrawingAnchor,
  captureRect,
  type CaptureDrawing,
  type CaptureMode,
  type CapturePoint,
  type CaptureRect,
  numberedCaptureDrawings,
  startsCaptureRecording,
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
import { desktopSpeechCapture } from "../dictation/desktop-speech-capture";
import { CaptureRecordingStore } from "./CaptureRecordingStore";
import { automaticCaptureBounds } from "../screen-capture/capture-bounds";
import {
  captureCloseUps,
  captureMarks,
  captureUnit,
  type CaptureCloseUp,
  type CaptureMark,
} from "../screen-capture/capture-marks";
import { captureNarrationText, layoutNarration } from "../screen-capture/capture-narration";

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
  /** Sheets of enlarged parts, in order. */
  renderCloseUps(
    image: string,
    drawings: readonly CaptureDrawing[],
    closeUps: readonly CaptureCloseUp[],
    color: CaptureAnnotationColor,
  ): Promise<{ marks: number[]; image: string }[]>;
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
  /** Position among the marks, because another destination changes their numbers. */
  private selectedPosition: number | undefined;
  confirmingDiscard = false;
  /** Attach was chosen while the last words were still being recognized. */
  finishing = false;
  /** Attached straight from the recording, so its words are not shown for a check first. */
  private skippingReview = false;
  private strokeStartedAt: number | undefined;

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
      onCaptureTaken: () => this.recording.yieldEngine(),
    });
  }
  @child get recording(): CaptureRecordingStore {
    return createStore(CaptureRecordingStore, {
      source: desktopSpeechCapture(this.props.speech, () => this.dictationStore),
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
          dictationDiscardFilters: voice.discardFilters ?? [],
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
        if (startsCaptureRecording(snapshot.routing)) this.startRecording();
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
      this.recording.active ||
      this.editingIndex !== undefined
    )
      return;
    if (this.snapshot.automaticTopInset === null) {
      this.error = "Menu-bar geometry is unavailable. Select a capture region manually.";
      return;
    }
    // Include a drawing still under the pointer, but never let its later release crop/draw again.
    this.keepPendingDrawing();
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
    // A crop attaches at once, which would end the recording in the middle of a sentence.
    if (mode === "crop" && this.recording.active) return;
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
  private get unit() {
    return this.snapshot ? captureUnit(this.snapshot.width, this.snapshot.height) : 1;
  }
  get destination() {
    return this.snapshot?.routing.batch?.destination ?? this.destinationPicker?.destination;
  }
  /** Numbers go on from the marks that the destination's draft already holds. */
  private get firstNumber() {
    const id = this.destination?.sessionId;
    return (id === undefined ? undefined : this.snapshot?.routing.nextMarks?.[id]) ?? 1;
  }
  @computed get marks(): CaptureMark[] {
    return captureMarks(this.drawings, this.unit, this.firstNumber);
  }
  /** The drawings in their own order, each with the number of its mark. */
  @computed get numberedDrawings(): CaptureDrawing[] {
    return this.marks.flatMap((mark) =>
      mark.drawings.map((drawing) => ({ ...drawing, number: mark.number })),
    );
  }
  numberAt(index: number) {
    return this.numberedDrawings[index]?.number ?? this.firstNumber + index;
  }
  /** The mark whose place in the words is being changed. */
  get selectedMark() {
    return this.selectedPosition === undefined
      ? undefined
      : this.marks[this.selectedPosition]?.number;
  }
  /** What was said, with each mark where it belongs. */
  @computed get narration() {
    return layoutNarration(this.recording.words, this.marks);
  }
  /** Shown between Stop and Attach. */
  get reviewing() {
    return this.recording.phase === "stopped" && !this.skippingReview;
  }

  startRecording() {
    if (!this.snapshot || this.busy || this.cancelled || this.capturePreview) return;
    this.commitLabel();
    this.selectedPosition = undefined;
    this.confirmingDiscard = false;
    this.copied = false;
    if (this.mode === "crop") this.mode = "freehand";
    void this.recording.start();
  }
  pauseRecording() {
    this.keepPendingDrawing();
    this.recording.pause();
  }
  async stopRecording() {
    this.keepPendingDrawing();
    await this.recording.stop();
  }
  selectMark(number: number | undefined) {
    if (this.busy || this.cancelled || this.recording.active) return;
    this.commitLabel();
    const position = this.marks.findIndex((mark) => mark.number === number && mark.drawn);
    this.selectedPosition =
      position < 0 || position === this.selectedPosition ? undefined : position;
  }
  /** Puts the selected mark at another moment of the recording. The drawing keeps its own time. */
  moveSelectedMark(spokenAt: number) {
    this.changeMark(this.selectedMark, (drawings) =>
      drawings.map((drawing) => ({ ...drawing, spokenAt })),
    );
  }
  deleteMark(number: number | undefined) {
    this.changeMark(number, () => []);
    this.selectedPosition = undefined;
  }
  private changeMark(
    number: number | undefined,
    change: (drawings: readonly CaptureDrawing[]) => CaptureDrawing[],
  ) {
    if (this.busy || this.cancelled) return;
    const marks = this.marks;
    const position = marks.findIndex((mark) => mark.number === number);
    const mark = marks[position];
    if (!mark) return;
    const start = marks
      .slice(0, position)
      .reduce((count, { drawings }) => count + drawings.length, 0);
    this.drawings.splice(start, mark.drawings.length, ...change(mark.drawings));
    this.copied = false;
  }
  get editingDraft() {
    return this.editingIndex !== undefined && !this.drawings[this.editingIndex]?.label;
  }
  get labelPoint() {
    const drawing = this.editingIndex === undefined ? undefined : this.drawings[this.editingIndex];
    return drawing && captureDrawingAnchor(drawing);
  }
  /** `timestamp` is the pointer event's, so a busy page does not shift the stroke in time. */
  begin(point: CapturePoint, timestamp = performance.now()) {
    if (
      !this.snapshot ||
      this.busy ||
      this.cancelled ||
      this.capturePreview ||
      this.recording.paused ||
      this.editingIndex !== undefined
    )
      return;
    this.copied = false;
    this.selectedPosition = undefined;
    this.strokeStartedAt = this.recording.active ? this.recording.timeOf(timestamp) : undefined;
    this.dragStart = point;
    this.dragEnd = point;
    this.stroke.splice(0, this.stroke.length, point);
  }
  move(point: CapturePoint) {
    if (!this.dragStart) return;
    this.dragEnd = point;
    if (this.mode === "freehand") this.stroke.push(point);
  }
  end(point: CapturePoint, timestamp = performance.now()) {
    if (!this.dragStart || this.busy || this.cancelled) return;
    this.move(point);
    const rect = captureRect(this.dragStart, point);
    const drawing = this.timed(this.pendingDrawing, timestamp);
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
      if (this.autoOpenNote && !drawing.drawn) {
        this.editingIndex = this.drawings.length - 1;
        this.editingNew = true;
        this.label = "";
      }
    }
  }
  private timed(drawing: CaptureDrawing | undefined, timestamp: number) {
    const start = this.strokeStartedAt;
    return drawing && start !== undefined
      ? { ...drawing, drawn: { start, end: Math.max(start, this.recording.timeOf(timestamp)) } }
      : drawing;
  }
  /** Keeps a drawing still under the pointer when something else ends it. */
  private keepPendingDrawing() {
    const pending = this.timed(this.pendingDrawing, performance.now());
    if (pending) this.drawings.push(pending);
    this.abandonDrag();
  }
  abandonDrag() {
    this.strokeStartedAt = undefined;
    this.dragStart = undefined;
    this.dragEnd = undefined;
    this.stroke.splice(0);
  }
  /** Opens a mark's note, or selects it among the words it was drawn with. */
  editLabel(index: number) {
    if (this.busy || this.cancelled || this.recording.active || !this.drawings[index]) return;
    if (this.drawings[index].drawn) return this.selectMark(this.numberAt(index));
    this.selectedPosition = undefined;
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
    if (this.confirmingDiscard) this.confirmingDiscard = false;
    else if (this.capturePreview) this.cancelCapturePreview();
    else if (this.editingIndex !== undefined) this.cancelLabel();
    else if (this.dragStart) this.abandonDrag();
    else if (this.recording.active) void this.stopRecording();
    else if (this.selectedMark !== undefined) this.selectedPosition = undefined;
    else this.requestCancel();
  }
  /** Words that were only spoken can't be typed again from memory, so ask before losing them. */
  requestCancel() {
    if (this.recording.active) void this.stopRecording();
    const { hasSpeech, recognizing, used } = this.recording;
    const loses = used && (hasSpeech || recognizing || this.drawings.length > 0);
    if (loses && !this.confirmingDiscard) this.confirmingDiscard = true;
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
    this.selectedPosition = undefined;
    this.drawings.pop();
    this.copied = false;
  }
  async capture(rect?: CaptureRect, copy = false, next = false) {
    if (!this.snapshot || this.busy || this.cancelled || this.finishing) return;
    const destination = this.destination;
    if (!copy && !destination) {
      this.error = "Choose a destination before attaching the screenshot.";
      return;
    }
    this.commitLabel();
    this.confirmingDiscard = false;
    if (this.recording.used) {
      const unseen = this.recording.active || this.recording.recognizing;
      this.finishing = true;
      this.skippingReview = this.recording.active;
      try {
        await this.stopRecording();
      } finally {
        this.finishing = false;
      }
      if (this.signal.aborted || this.cancelled) return;
      // Words are missing and the user can't know it yet. The audio is still here to try again.
      if (unseen && this.recording.recognitionError !== undefined) {
        this.skippingReview = false;
        return;
      }
    }
    const { snapshot, marks, numberedDrawings: drawings } = this;
    const region = rect ?? { x: 0, y: 0, width: snapshot.width, height: snapshot.height };
    const spoken = marks.some((mark) => mark.drawn) || this.recording.hasSpeech;
    const annotationText = captureNarrationText({
      words: this.recording.words,
      untimed: this.recording.untimed,
      marks,
      rect,
    });
    this.busy = true;
    this.error = undefined;
    try {
      const image = await this.props.renderImage(
        snapshot.image,
        drawings,
        rect,
        snapshot.maxDimension,
        this.annotationColor,
      );
      const visible = new Set(numberedCaptureDrawings(drawings, rect).map(({ number }) => number));
      const closeUps =
        spoken && !copy
          ? captureCloseUps(
              marks.filter(({ number }) => visible.has(number)),
              region,
              this.unit,
            )
          : [];
      const sheets = closeUps.length
        ? await this.props.renderCloseUps(snapshot.image, drawings, closeUps, this.annotationColor)
        : [];
      if (this.signal.aborted || this.cancelled) return;
      if (copy) {
        await this.props.copy(image, annotationText);
        this.copied = true;
      } else if (destination) {
        this.submitting = true;
        const lastMark = marks.at(-1)?.number;
        await this.props.client.finishScreenCapture(
          {
            image,
            annotationText,
            destination,
            ...(lastMark !== undefined && { lastMark }),
            ...(sheets.length && { closeUps: sheets }),
            ...(next && { next: this.recording.used ? "recording" : "notes" }),
          },
          this.annotationColor,
          this.completionOptions,
        );
      }
    } catch (error) {
      if (!this.signal.aborted && !this.cancelled) this.reportError(error);
    } finally {
      this.submitting = false;
      this.busy = false;
      // A window that is still open failed to attach, or stays for the next step.
      this.skippingReview = false;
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
