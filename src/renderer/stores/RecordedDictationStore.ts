import { Store, snapshot } from "r-state-tree";
import {
  MAX_RECORDED_PACKETS,
  RECORDED_PACKET_MS,
  type RecordedDictationAvailability,
  type RecordingReport,
} from "../../contracts/dictation/recorded-dictation";
import type { SpeechRecognitionSettings } from "../../contracts/dictation/dictation-data";
import type { ClientCommandOptions } from "../client/Client";
import type { ActiveOpusRecorder, OpusRecorder } from "../dictation/opus-recorder";
import type { RecordingTarget } from "../dictation/recording-target";
import { RecordedSpeech, type RecordedSpeechProps } from "../dictation/recorded-speech";
import type { HostConnection } from "./context/HostConnectionContext";
import type { ToastStore } from "./ToastStore";

export type RecordingPhase =
  | "idle"
  | "starting"
  | "recording"
  | "paused"
  | "transcribing"
  | "failed";
type Delivery = "insert" | "send";

const SHOWN_LEVELS = 60;
/** The speech engine needs 300 ms. Shorter ones are second taps on a button that just appeared. */
const SHORTEST_MS = 500;

interface Recording {
  readonly target: RecordingTarget;
  /** Settles when its words are in the field, or could not be put there. */
  transcribing?: Promise<void>;
  inserted?: boolean;
  readonly abort: AbortController;
  readonly speech: RecordedSpeech;
  /** Gives up a microphone that did not open yet. */
  opening?: AbortController;
  microphone?: ActiveOpusRecorder;
  /** A microphone that still delivers its last sound. */
  closing?: Promise<void>;
  delivery: Delivery;
  requestedAt?: number;
  /** How the last wait for text went. */
  wait?: Pick<RecordingReport, "waitedMs" | "waitingFor">;
}

const LIMIT_MESSAGE = "This recording reached its limit of 20 minutes. Add it to the message now.";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Records speech in the browser app and has the Mac transcribe it while the person talks. The
 * recording belongs to the text field it started in, whichever chat is open when it ends.
 */
export class RecordedDictationStore extends Store<{
  client: RecordedSpeechProps["client"];
  connection: HostConnection | undefined;
  recorder: OpusRecorder;
  /** How the desktop app is set to recognize speech. */
  settings(): SpeechRecognitionSettings;
  toasts: Pick<ToastStore, "show">;
  /** Applies the Text processing that the user chose on the Mac. */
  process(text: string, options: ClientCommandOptions): Promise<string>;
  /** Whatever else listens on this page stops first. */
  beforeCapture(): void;
}> {
  phase: RecordingPhase = "idle";
  /** Why the recording is paused or failed. */
  problem: string | undefined;
  levels: readonly number[] = [];
  recordedMs = 0;
  /** What the person should know about a field after its recording ended or never began. */
  notice: { readonly targetId: string; readonly message: string } | undefined;
  private availability: RecordedDictationAvailability | undefined;
  private recording: Recording | undefined;
  /** Saved with the page. A reloaded page finds it without the audio, which is then lost. */
  @snapshot private openTargetId: string | undefined;

  constructor(props: Store<RecordedDictationStore["props"]>["props"]) {
    super(props);
    this.effect(() => () => this.recording?.abort.abort());
  }

  get targetId() {
    return this.recording?.target.id;
  }
  get canSend() {
    return !!this.recording?.target.send;
  }
  get connected() {
    return this.props.connection?.connected ?? true;
  }
  /**
   * Why a recording cannot start. What the Mac can do may arrive seconds after the page, behind
   * its chats, and recording does not need to wait for that.
   */
  get unavailable() {
    return this.props.recorder.problem() ?? this.availability?.problem;
  }
  /** Enough was recorded to transcribe it. */
  get canFinish() {
    return this.recordedMs >= SHORTEST_MS;
  }
  /** What the text still waits for, as far as this page knows. */
  get waitingFor() {
    return this.phase === "transcribing" ? this.recording?.speech.waitingFor : undefined;
  }
  get canResume() {
    return this.phase === "paused" && this.recordedMs < MAX_RECORDED_PACKETS * RECORDED_PACKET_MS;
  }

  noticeFor(targetId: string) {
    if (this.notice?.targetId === targetId) return this.notice.message;
    return !this.recording && this.openTargetId === targetId
      ? "The page was reloaded while you were recording, so that recording is lost."
      : undefined;
  }
  dismissNotice() {
    this.notice = undefined;
    if (!this.recording) this.openTargetId = undefined;
  }

  applyAvailability(availability: RecordedDictationAvailability) {
    const startedUnaware = this.recording && !this.availability;
    this.availability = availability;
    if (startedUnaware && this.recording && availability.problem)
      this.end(this.recording, "failed", availability.problem);
  }

  /** For this store, and for widgets on this page. */
  recordedSpeech(options: Pick<RecordedSpeechProps, "signal" | "wordTimes" | "offlineLimitMs">) {
    const { client, connection } = this.props;
    return new RecordedSpeech({
      client,
      connection,
      settings: () => this.props.settings(),
      ...options,
    });
  }

  /** Call it directly from the tap, which iOS requires for the microphone. */
  start(target: RecordingTarget) {
    if (this.recording) return;
    this.dismissNotice();
    const problem = this.unavailable;
    if (problem) {
      this.notice = { targetId: target.id, message: problem };
      return;
    }
    this.props.beforeCapture();
    const abort = new AbortController();
    const recording: Recording = {
      target,
      abort,
      speech: this.recordedSpeech({ signal: abort.signal }),
      delivery: "insert",
    };
    this.recording = recording;
    // Nobody can end this recording from a chat that is gone, so its words are shown elsewhere.
    target.signal.addEventListener("abort", () => this.targetRemoved(recording), {
      signal: recording.abort.signal,
    });
    this.openTargetId = target.id;
    this.levels = [];
    this.recordedMs = 0;
    void this.openMicrophone(recording);
  }

  resume() {
    if (!this.recording || !this.canResume) return;
    this.props.beforeCapture();
    void this.openMicrophone(this.recording);
  }
  /** Something else on this page listens now. What was recorded stays, and can go on later. */
  yieldMicrophone(taker: string) {
    const { recording } = this;
    if (!recording || (this.phase !== "recording" && this.phase !== "starting")) return;
    recording.opening?.abort();
    recording.closing = recording.microphone?.stop();
    recording.microphone = undefined;
    this.pause(`${taker} started listening. Your recording is kept.`);
  }

  /** Puts the text into the field it was started in. */
  done() {
    if (this.canFinish) this.complete("insert");
  }
  send() {
    if (this.canFinish && this.canSend) this.complete("send");
  }
  retry() {
    if (this.recording && this.phase === "failed") this.complete(this.recording.delivery);
  }

  /** The form has words that are not in its field yet. */
  isRecordingFor(form: string) {
    return this.recording?.target.form === form;
  }
  /**
   * For a form that is being submitted: puts the words into its field first. False when they are
   * not there, and then the field shows why.
   */
  async finishFor(form: string) {
    const { recording } = this;
    if (!recording || !this.isRecordingFor(form)) return true;
    if (this.phase !== "transcribing" && !this.canFinish)
      this.end(recording, "empty", this.emptyMessage("insert"));
    else this.complete("insert");
    await recording.transcribing;
    return recording.inserted === true;
  }

  private targetRemoved(recording: Recording) {
    if (this.signal.aborted || this.recording !== recording) return;
    if (this.canFinish) this.complete("insert");
    else this.cancel();
  }

  cancel() {
    if (this.recording) this.end(this.recording, "cancelled");
  }

  private async openMicrophone(recording: Recording) {
    this.phase = "starting";
    this.problem = undefined;
    const opening = new AbortController();
    recording.opening = opening;
    const signal = AbortSignal.any([recording.abort.signal, opening.signal]);
    try {
      // Without a wait, the browser still sees the tap.
      if (recording.closing) await recording.closing;
      const microphone = await this.props.recorder.start(
        {
          packet: (packet) => this.record(recording, packet),
          level: (level) => {
            if (this.recording === recording)
              this.levels = [...this.levels.slice(1 - SHOWN_LEVELS), level];
          },
          interrupted: (message) => {
            if (this.recording !== recording) return;
            recording.microphone = undefined;
            recording.speech.counts.interruptions += 1;
            if (this.phase === "recording" || this.phase === "starting") this.pause(message);
          },
        },
        signal,
      );
      if (signal.aborted) return;
      if (this.phase !== "starting") return void microphone.stop();
      recording.microphone = microphone;
      this.phase = "recording";
    } catch (error) {
      if (signal.aborted) return;
      recording.speech.counts.failures += 1;
      if (recording.speech.recordedMs) return this.pause(errorMessage(error));
      this.end(recording, "failed", errorMessage(error));
    }
  }

  private pause(message: string) {
    this.phase = "paused";
    this.problem = message;
  }

  private record(recording: Recording, packet: Uint8Array) {
    const { speech } = recording;
    if (this.recording !== recording || !speech.add(packet)) return;
    this.recordedMs = speech.recordedMs;
    if (speech.full && this.phase === "recording") {
      void recording.microphone?.stop();
      recording.microphone = undefined;
      this.pause(LIMIT_MESSAGE);
    }
  }

  private complete(delivery: Delivery) {
    const { recording } = this;
    if (!recording || this.phase === "transcribing") return;
    recording.delivery = delivery;
    recording.requestedAt = performance.now();
    recording.wait = undefined;
    // A microphone that has not opened yet heard nothing.
    if (this.phase === "starting" && !recording.speech.recordedMs) {
      this.end(recording, "empty", this.emptyMessage(delivery));
      return;
    }
    this.phase = "transcribing";
    this.problem = undefined;
    recording.transcribing = this.transcribe(recording);
  }

  private async transcribe(recording: Recording) {
    const { signal } = recording.abort;
    try {
      await recording.closing;
      await recording.microphone?.stop();
      recording.microphone = undefined;
      const { text } = await recording.speech.finish();
      const spoken = text.trim();
      const processed =
        spoken && !recording.target.recognitionOnly
          ? // It must never lose what was said.
            await this.props.process(spoken, { signal }).catch(() => spoken)
          : spoken;
      if (!signal.aborted) await this.deliver(recording, processed);
    } catch (error) {
      if (signal.aborted) return;
      recording.wait = this.currentWait(recording);
      if (recording.target.signal.aborted) {
        this.props.toasts.show({
          tone: "error",
          title: `Dictation failed in a ${this.place(recording.target)} that is gone`,
          message: errorMessage(error),
        });
        return this.end(recording, "failed");
      }
      this.phase = "failed";
      this.problem = `${errorMessage(error)} Your recording is kept.`;
    }
  }

  private currentWait(recording: Recording): Recording["wait"] {
    if (recording.requestedAt === undefined) return undefined;
    const { waitingFor } = this;
    return {
      waitedMs: Math.round(performance.now() - recording.requestedAt),
      ...(waitingFor && { waitingFor: waitingFor === "connection" ? "mac" : waitingFor }),
    };
  }

  private async deliver(recording: Recording, text: string) {
    const { target, delivery } = recording;
    if (!text) return this.end(recording, "empty", this.emptyMessage(delivery));
    if (target.signal.aborted) {
      this.props.toasts.show({
        tone: "warning",
        title: `The ${this.place(target)} you dictated in is gone`,
        message: text,
        action: { label: "Copy text", run: () => navigator.clipboard.writeText(text) },
      });
      return this.end(recording, "not-sent");
    }
    target.insert(text);
    recording.inserted = true;
    if (delivery === "insert" || !target.send) return this.end(recording, "inserted");
    // The words are safe in the field, so the composer takes over while the message goes out.
    const report = this.release(recording);
    const sent = await target.send().catch(() => false);
    report(sent ? "sent" : "not-sent");
    // The person may be in another chat by now.
    if (!sent)
      this.props.toasts.show({
        tone: "warning",
        title: "Dictated message not sent",
        message: "What you said is in the message box of that chat.",
      });
  }

  /** Only a chat can send. */
  private place(target: RecordingTarget) {
    return target.send ? "chat" : "text field";
  }

  private emptyMessage(delivery: Delivery) {
    return delivery === "send" ? "No speech was heard. Nothing was sent." : "No speech was heard.";
  }

  private end(recording: Recording, outcome: RecordingReport["outcome"], message?: string) {
    this.release(recording)(outcome);
    if (message) this.notice = { targetId: recording.target.id, message };
  }

  /** Lets go of the microphone and the audio. The returned function tells Cake how it went. */
  private release(recording: Recording) {
    const recordedMs = this.recordedMs;
    const wait = recording.wait ?? this.currentWait(recording);
    recording.abort.abort();
    this.recording = undefined;
    this.openTargetId = undefined;
    this.phase = "idle";
    this.problem = undefined;
    this.levels = [];
    return (outcome: RecordingReport["outcome"]) =>
      recording.speech.close({ outcome, recordedMs, ...wait }, this.signal);
  }
}
