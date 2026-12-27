import { Store, snapshot } from "r-state-tree";
import { Predicate } from "effect";
import { framePackets } from "../../contracts/dictation/opus-packets";
import {
  MAX_APPENDED_PACKETS,
  MAX_RECORDED_PACKETS,
  RECORDED_PACKET_MS,
  type RecordedDictationAvailability,
  type RecordingReport,
} from "../../contracts/dictation/recorded-dictation";
import { ClientError, type Client } from "../client/Client";
import type { ActiveOpusRecorder, OpusRecorder } from "../dictation/opus-recorder";
import type { RecordingTarget } from "../dictation/recording-target";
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

/** Two seconds: small enough to keep up, large enough that the envelope stays cheap. */
const UPLOAD_PACKETS = 100;
const SHOWN_LEVELS = 60;
const RETRY_AFTER_MS = 250;
/** Times the Mac may lose the audio while it finishes, before the person has to decide. */
const MAX_RESTARTS = 3;

interface Recording {
  readonly id: string;
  readonly target: RecordingTarget;
  readonly abort: AbortController;
  /** Everything recorded. It leaves memory only when the recording ends. */
  readonly packets: Uint8Array[];
  acknowledged: number;
  /** Refused for another reason than the connection. Finishing tries again. */
  uploadRefused: boolean;
  /** Its text was asked for, so a microphone that opens late adds nothing. */
  complete: boolean;
  uploading?: Promise<void>;
  microphone?: ActiveOpusRecorder;
  delivery: Delivery;
  requestedAt?: number;
  readonly counts: {
    sentBytes: number;
    requests: number;
    reconnects: number;
    interruptions: number;
    failures: number;
  };
}

const LIMIT_MESSAGE = "This recording reached its limit of 20 minutes. Add it to the message now.";

const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
};
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
const connectionLost = (error: unknown) =>
  error instanceof ClientError && error.kind === "transport";
const lacksAudio = (error: unknown) =>
  error instanceof ClientError &&
  Predicate.hasProperty(error.cause, "code") &&
  error.cause.code === "incomplete";

/**
 * Records speech in the browser app and has the Mac transcribe it while the person talks. The
 * recording belongs to the text field it started in, whichever chat is open when it ends.
 */
export class RecordedDictationStore extends Store<{
  client: Pick<Client["recordedDictation"], "append" | "finish" | "close">;
  connection: HostConnection | undefined;
  recorder: OpusRecorder;
  toasts: Pick<ToastStore, "show">;
}> {
  phase: RecordingPhase = "idle";
  /** Why the recording is paused or failed. */
  problem: string | undefined;
  levels: readonly number[] = [];
  recordedMs = 0;
  engineReady = false;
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
  get connected() {
    return this.props.connection?.connected ?? true;
  }
  /** Why a recording could not start or be transcribed right now. */
  get unavailable() {
    return (
      this.props.recorder.problem() ??
      (this.availability
        ? this.availability.problem
        : "Cake is still connecting to your Mac. Try again in a moment.")
    );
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
    this.availability = availability;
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
    const recording: Recording = {
      id: crypto.randomUUID(),
      target,
      abort: new AbortController(),
      packets: [],
      acknowledged: 0,
      uploadRefused: false,
      complete: false,
      delivery: "insert",
      counts: { sentBytes: 0, requests: 0, reconnects: 0, interruptions: 0, failures: 0 },
    };
    this.recording = recording;
    // Nobody can end this recording from a chat that is gone, so its words are shown elsewhere.
    target.signal.addEventListener("abort", () => this.targetRemoved(recording), {
      signal: recording.abort.signal,
    });
    this.openTargetId = target.id;
    this.levels = [];
    this.recordedMs = 0;
    this.engineReady = false;
    void this.openMicrophone(recording);
    // Loads the speech model while the person starts to talk.
    this.upload(recording);
  }

  resume() {
    if (this.recording && this.canResume) void this.openMicrophone(this.recording);
  }

  /** Puts the text into the field it was started in. */
  done() {
    this.complete("insert");
  }
  send() {
    this.complete("send");
  }
  retry() {
    if (this.recording && this.phase === "failed") this.complete(this.recording.delivery);
  }

  private targetRemoved(recording: Recording) {
    if (!this.signal.aborted && this.recording === recording) this.complete("insert");
  }

  cancel() {
    if (this.recording) this.end(this.recording, "cancelled");
  }

  private async openMicrophone(recording: Recording) {
    this.phase = "starting";
    this.problem = undefined;
    const { signal } = recording.abort;
    try {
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
            recording.counts.interruptions += 1;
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
      recording.counts.failures += 1;
      if (recording.packets.length) return this.pause(errorMessage(error));
      this.end(recording, "failed", errorMessage(error));
    }
  }

  private pause(message: string) {
    this.phase = "paused";
    this.problem = message;
    if (this.recording) this.upload(this.recording);
  }

  private record(recording: Recording, packet: Uint8Array) {
    if (
      this.recording !== recording ||
      recording.complete ||
      recording.packets.length >= MAX_RECORDED_PACKETS
    )
      return;
    recording.packets.push(packet);
    this.recordedMs = recording.packets.length * RECORDED_PACKET_MS;
    if (recording.packets.length === MAX_RECORDED_PACKETS && this.phase === "recording") {
      void recording.microphone?.stop();
      recording.microphone = undefined;
      return this.pause(LIMIT_MESSAGE);
    }
    this.upload(recording);
  }

  /** One request at a time, so packets arrive in order. Failures surface when finishing. */
  private upload(recording: Recording) {
    const waiting = () => recording.packets.length - recording.acknowledged;
    const enough = () =>
      recording.counts.requests === 0 ||
      waiting() >= (this.phase === "recording" || this.phase === "starting" ? UPLOAD_PACKETS : 1);
    if (recording.uploading || recording.uploadRefused || !enough()) return;
    recording.uploading = (async () => {
      while (!recording.abort.signal.aborted && enough()) await this.uploadPart(recording);
    })()
      .catch(() => void (recording.uploadRefused = true))
      .finally(() => (recording.uploading = undefined));
  }

  private async uploadPart(recording: Recording) {
    const offset = recording.acknowledged;
    const packets = base64(
      framePackets(recording.packets.slice(offset, offset + MAX_APPENDED_PACKETS)),
    );
    await this.overConnection(recording, async () => {
      recording.counts.sentBytes += packets.length;
      const { received, engineReady } = await this.props.client.append(
        { id: recording.id, offset, packets },
        { signal: recording.abort.signal },
      );
      // Fewer than before means Cake restarted: the missing part goes out again.
      recording.acknowledged = Math.min(received, recording.packets.length);
      this.engineReady = engineReady;
    });
  }

  /** Repeats a request until it is answered. Cake accepts repeated parts. */
  private async overConnection<Value>(recording: Recording, request: () => Promise<Value>) {
    const { signal } = recording.abort;
    for (;;) {
      try {
        recording.counts.requests += 1;
        return await request();
      } catch (error) {
        if (signal.aborted || !connectionLost(error)) {
          if (!signal.aborted) recording.counts.failures += 1;
          throw error;
        }
      }
      recording.counts.reconnects += 1;
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
      await this.props.connection?.whenConnected(signal);
    }
  }

  private complete(delivery: Delivery) {
    const { recording } = this;
    if (!recording || this.phase === "transcribing") return;
    recording.delivery = delivery;
    recording.requestedAt = performance.now();
    // A microphone that has not opened yet heard nothing.
    if (this.phase === "starting" && !recording.packets.length) {
      this.end(recording, "empty", this.emptyMessage(delivery));
      return;
    }
    this.phase = "transcribing";
    this.problem = undefined;
    void this.transcribe(recording);
  }

  private async transcribe(recording: Recording) {
    const { signal } = recording.abort;
    try {
      await recording.microphone?.stop();
      recording.microphone = undefined;
      recording.complete = true;
      const text = await this.finish(recording);
      if (!signal.aborted) await this.deliver(recording, text.trim());
    } catch (error) {
      if (signal.aborted) return;
      if (recording.target.signal.aborted) {
        this.props.toasts.show({
          tone: "error",
          title: "Dictation failed in a chat that is gone",
          message: errorMessage(error),
        });
        return this.end(recording, "failed");
      }
      this.phase = "failed";
      this.problem = `${errorMessage(error)} Your recording is kept.`;
    }
  }

  private async finish(recording: Recording) {
    for (let restarts = 0; ; restarts += 1) {
      await recording.uploading;
      while (recording.acknowledged < recording.packets.length) await this.uploadPart(recording);
      try {
        const { text } = await this.overConnection(recording, () =>
          this.props.client.finish(
            { id: recording.id, packets: recording.packets.length },
            { signal: recording.abort.signal },
          ),
        );
        return text;
      } catch (error) {
        if (!lacksAudio(error) || restarts >= MAX_RESTARTS) throw error;
        recording.acknowledged = 0;
      }
    }
  }

  private async deliver(recording: Recording, text: string) {
    const { target, delivery } = recording;
    if (!text) return this.end(recording, "empty", this.emptyMessage(delivery));
    if (target.signal.aborted) {
      this.props.toasts.show({
        tone: "warning",
        title: "The chat you dictated in is gone",
        message: text,
        action: { label: "Copy text", run: () => navigator.clipboard.writeText(text) },
      });
      return this.end(recording, "not-sent");
    }
    target.insert(text);
    if (delivery === "insert") return this.end(recording, "inserted");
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

  private emptyMessage(delivery: Delivery) {
    return delivery === "send" ? "No speech was heard. Nothing was sent." : "No speech was heard.";
  }

  private end(recording: Recording, outcome: RecordingReport["outcome"], message?: string) {
    this.release(recording)(outcome);
    if (message) this.notice = { targetId: recording.target.id, message };
  }

  /** Lets go of the microphone and the audio. The returned function tells Cake how it went. */
  private release(recording: Recording) {
    const { requestedAt, counts } = recording;
    const recordedMs = this.recordedMs;
    const textAfterMs =
      requestedAt === undefined ? undefined : Math.round(performance.now() - requestedAt);
    recording.abort.abort();
    this.recording = undefined;
    this.openTargetId = undefined;
    this.phase = "idle";
    this.problem = undefined;
    this.levels = [];
    return (outcome: RecordingReport["outcome"]) => {
      if (!counts.requests) return;
      const report: RecordingReport = {
        outcome,
        recordedMs,
        ...counts,
        ...((outcome === "inserted" || outcome === "sent" || outcome === "not-sent") &&
        textAfterMs !== undefined
          ? { textAfterMs }
          : null),
      };
      // Cake forgets the audio by itself when this cannot reach it.
      void this.props.client
        .close({ id: recording.id, report }, { signal: this.signal })
        .catch(() => undefined);
    };
  }
}
