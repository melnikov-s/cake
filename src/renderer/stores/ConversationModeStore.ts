import { observable, Store, createContext, untracked } from "r-state-tree";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { TextProcessingMode } from "../../contracts/dictation/dictation-data";
import type {
  SpeechOutputAudio,
  SpeechOutputSettings,
} from "../../contracts/speech/speech-output-data";
import type { SpeechOutputCommands, Client } from "../client/Client";
import { encodePcm, type Microphone, type MicrophoneCapture } from "../dictation/microphone";
import { openSpeechCapture } from "../dictation/speech-capture";
import type { ProvisionalTextSpan } from "../dictation/provisional-text";
import type { SpeechPlayback } from "../speech/playback";
import { speechProjection } from "../speech/speech-projection";
import { takeSpokenPhrases } from "../speech/spoken-text";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import { VoiceReplyProgress, type VoicePhrase } from "../speech/voice-reply-progress";
import { recordVoiceDiagnostic, voiceDiagnosticReport, VoiceTrace } from "../speech/diagnostics";
import { isSpeechInterruption } from "../speech/interruption";
import type { SpeechInputSettingsStore } from "./SpeechInputSettingsStore";
import {
  defaultSpeechInputPreferences,
  speechRecognitionSettings,
  speechInputControls,
} from "../../utils/speech-input-settings";

export interface ConversationModeTarget {
  readonly sessionId: string;
  parts(): readonly UiPart[];
  busy?(): boolean;
  waiting?(): boolean;
  canEnter(): boolean;
  draft(): string;
  setDraft(text: string): void;
  submitUtterance(): Promise<boolean>;
}
/** The composer a target drives; Project Sessions and Cake Chat both provide their ChatStore. */
interface ConversationModeComposer {
  readonly draft: string;
  setDraft(text: string): void;
  submit(): Promise<boolean>;
}

/**
 * Binds voice mode to one conversation's transcript and composer. The runtime behind it
 * (plain Pi or Pi Durable) is irrelevant here: spoken input becomes an ordinary composer
 * submission, so it follows that conversation's own queueing and delivery rules.
 */
export function conversationModeTarget(input: {
  sessionId: string;
  parts(): readonly UiPart[];
  busy?(): boolean;
  waiting?(): boolean;
  composer(): ConversationModeComposer;
  canEnter(): boolean;
}): ConversationModeTarget {
  return {
    sessionId: input.sessionId,
    parts: input.parts,
    busy: input.busy,
    waiting: input.waiting,
    canEnter: input.canEnter,
    draft: () => input.composer().draft,
    setDraft: (text) => input.composer().setDraft(text),
    submitUtterance: () => (input.canEnter() ? input.composer().submit() : Promise.resolve(false)),
  };
}

export interface ConversationModeStoreProps {
  preferences: SpeechInputSettingsStore;
  speech: SpeechOutputCommands;
  recognition: Pick<Client["dictation"], "prepare" | "release" | "transcribe" | "detectSpeech">;
  microphone: Microphone;
  postProcess: Client["workspaces"]["postProcessDictation"];
  textProcessingMode(): TextProcessingMode;
  playback: SpeechPlayback;
  otherPlayback?(): boolean;
  settings(): SpeechOutputSettings | undefined;
  enabled(): boolean;
  onError(message: string, details?: string): void;
  activeSessionId(): string | undefined;
  deviceId(): string;
  suspendDictation(): Promise<void>;
  canReleaseRecognition(): boolean;
}
export const ConversationModeContext = createContext<ConversationModeStore | undefined>();
// Microphone PCM is 16 kHz. Preferences are captured once per voice-mode entry.
// Three 256 ms detector frames keep progressive recognition close to its existing 800 ms cadence.
const RECOGNITION_BATCH_SAMPLES = 12_288;
type TextPart = Extract<UiPart, { kind: "text" }>;

function speakableText(part: TextPart) {
  const newline = part.voiceLine ? part.text.indexOf("\n") : -1;
  return part.text.slice(0, part.speechEnd).slice(0, newline < 0 ? undefined : newline);
}

function unfinished(part: TextPart) {
  return part.status !== "complete" || part.incompleteResponse === true;
}

function reportSummary(part: TextPart) {
  if (unfinished(part) || part.voiceLine === "ack" || part.voiceLine === "display") return;
  const summary = takeSpokenPhrases(speakableText(part), 0, true).phrases[0];
  return summary && summary.length <= 320 ? summary : undefined;
}

type ReportPhrase = VoicePhrase & {
  origin: string;
  expires: number;
  prepared?: SpeechOutputAudio[];
};
interface Utterance {
  trace: VoiceTrace;
  id: string;
  chunks: Float32Array[];
  samples: number;
  duration: number;
  quiet: number;
  finishing: boolean;
  autoSend: boolean;
  draftText: string;
  draftInvalid: boolean;
  interruption?: {
    state: "pending" | "confirmed" | "rejected";
    deadline: number;
    timer?: ReturnType<typeof setTimeout>;
  };
}

/** Window-only owner: ephemeral audio, VAD, recognition, submission and spoken-prose cursors.
 * Interruption candidates/timers belong to this capture generation, never persistence;
 * recognition remains serial and rejected candidates are finalized without submitting. */
export class ConversationModeStore extends Store<ConversationModeStoreProps> {
  phase: "off" | "preparing" | "active" | "error" = "off";
  sessionId: string | undefined;
  muted = false;
  listening = false;
  speaking = false;
  /** A reply is waiting longer than a moment for its first audio (for example, a cold local model). */
  loadingVoice = false;
  transcript = "";
  private provisionalText: ProvisionalTextSpan | undefined;
  get provisionalInput(): ProvisionalTextSpan | undefined {
    return this.props.textProcessingMode() !== "raw" &&
      this.provisionalText?.value === this.target?.draft()
      ? this.provisionalText
      : undefined;
  }
  sendProgress: number | undefined;
  private target: ConversationModeTarget | undefined;
  private preferences = { ...defaultSpeechInputPreferences };
  private revision = 0;
  private controller: AbortController | undefined;
  private captureController: AbortController | undefined;
  private capture: MicrophoneCapture | undefined;
  private outputController: AbortController | undefined;
  private outputRevision = 0;
  private outputRunning = false;
  // Ephemeral output-generation wakeup: lets synthesis continue while audio drains.
  private outputWake: (() => void) | undefined;
  private readonly phrases: (VoicePhrase | ReportPhrase)[] = observable([]);
  private readonly reports: ReportPhrase[] = observable([]);
  private readonly closedReports = observable(new Set<string>());
  private readonly submissions: VoiceTrace[] = observable([]);
  private submitting: VoiceTrace | undefined;
  private currentTrace: VoiceTrace | undefined;
  private latest: VoiceReplyProgress | undefined;
  // Synthesis and projection can both run ahead of the audio clock.
  private played: VoiceReplyProgress | undefined;
  private foregroundStreaming = false;
  private readonly replies = observable(new Map<string, VoiceReplyProgress>());
  // Raw prose cursor, or the trusted origin of a background part admitted
  // since entry. A settled snapshot can correct the same render key.
  private readonly cursors = observable(new Map<string, { offset: number; background?: string }>());
  private users = observable(new Set<string>());
  private outputEligible = false;
  /** Wall-clock entry time; assistant messages requested later are new replies, not history. */
  private enteredAt = Number.POSITIVE_INFINITY;
  private utterance: Utterance | undefined;
  private recognitionRunning = false;
  private readonly finalizing: Utterance[] = observable([]);
  private readonly preroll: Float32Array[] = observable([]);
  private onset = 0;
  private cleanup: Promise<void> = Promise.resolve();
  // The owning root serves no child reads once its disposal begins, yet disposal still exits
  // voice mode. Keep the last live answer so that cleanup can decide without the root.
  private releaseRecognitionOnDisposal = true;

  constructor(props: ConversationModeStore["props"]) {
    super(props);
    this.reaction(
      () => this.props.activeSessionId(),
      () => {
        void this.exit();
      },
    );
    this.reaction(
      () => this.enabled,
      (enabled) => {
        if (!enabled) void this.exit();
      },
    );
    this.effect(() => {
      const parts = this.target?.parts();
      // Read the actual changing projection fields, not just array length or an ID fingerprint.
      const copy = parts?.map((part) => ({ ...part }));
      untracked(() => {
        if (copy && this.phase === "active") this.consumeParts(copy);
      });
    });
    // Only the spoken summary waits. The original report and the visible
    // coordinator response are already in Pi; no second wake or model call.
    this.effect(() => {
      if (!this.reportGap) return;
      const timer = setTimeout(() => {
        if (!this.reportGap) return;
        const report = this.reports.shift();
        if (!report) return;
        this.closedReports.add(report.origin);
        if (report.expires < performance.now()) return;
        this.phrases.push(report);
        void this.pumpOutput();
      }, 450);
      return () => clearTimeout(timer);
    });
    this.effect(() => {
      if (this.phase === "off") return;
      const releasable = this.props.canReleaseRecognition();
      untracked(() => {
        this.releaseRecognitionOnDisposal = releasable;
      });
    });
    this.effect(() => () => {
      void this.exit();
    });
  }
  get enabled(): boolean {
    return this.props.enabled();
  }
  /** Voice mode can bind only to the window's focused conversation. */
  isActiveSession(sessionId: string): boolean {
    return this.props.activeSessionId() === sessionId;
  }
  private get reportGap() {
    return this.reports.length > 0 && !this.speaking && !this.outputRunning && this.clearForReport;
  }
  private get clearForReport() {
    return (
      this.phase === "active" &&
      !this.onset &&
      !this.utterance &&
      !this.finalizing.length &&
      !this.recognitionRunning &&
      !this.phrases.length &&
      !this.foregroundStreaming &&
      !this.target?.busy?.() &&
      !this.target?.waiting?.() &&
      !this.props.otherPlayback?.()
    );
  }
  /** Called once when reserving a composer submission, not when reading settings. */
  captureResponseMode(sessionId: string, edit = false): ConversationResponseMode {
    if (this.phase !== "active" || this.sessionId !== sessionId || !this.isActiveSession(sessionId))
      return "text";
    if (edit) return "voice";
    const busy = this.target?.busy?.() ?? false;
    const trace = this.submitting ?? new VoiceTrace();
    trace.stage("submit");
    trace.busyAtSubmission = busy;
    this.submissions.push(trace);
    if (this.submissions.length > 20) this.submissions.shift();
    const reply = this.played ?? this.latest;
    this.played = undefined;
    this.latest = undefined;
    return reply ? { mode: "voice", playback: reply.observation(busy) } : "voice";
  }
  async enter(target: ConversationModeTarget): Promise<boolean> {
    if (!this.enabled) return false;
    if (
      (this.phase === "active" || this.phase === "preparing") &&
      this.sessionId === target.sessionId
    )
      return this.phase === "active";
    await this.exit();
    if (this.signal.aborted || !this.enabled) return false;
    const revision = ++this.revision;
    this.phase = "preparing";
    this.enteredAt = Date.now();
    this.sessionId = target.sessionId;
    this.target = target;
    this.preferences = this.props.preferences.values;
    this.transcript = "";
    this.muted = false;
    this.outputEligible = false;
    this.users.clear();
    this.cursors.clear();
    this.consumeParts(target.parts());
    const controller = new AbortController();
    this.controller = controller;
    const signal = AbortSignal.any([controller.signal, this.signal]);
    try {
      if (!target.canEnter() || this.props.activeSessionId() !== target.sessionId)
        throw new Error("Select an existing writable conversation to enter conversation mode.");
      const settings = this.props.settings();
      recordVoiceDiagnostic("enter", {
        provider: settings?.provider,
        phase: this.phase,
        // The shared preference object also holds private dictation phrases,
        // filters and speaker IDs. Only numeric tuning and the toggle are safe.
        preferences: {
          ...Object.fromEntries(speechInputControls.map(({ key }) => [key, this.preferences[key]])),
          shortCommands: this.preferences.shortCommands,
        },
      });
      if (settings?.provider === "pocket-tts") {
        if (!settings.localModel.supported)
          throw new Error("Local Pocket TTS requires Apple Silicon and macOS 14 or later.");
        if (
          !settings.localModel.engineAvailable ||
          !settings.localModel.installed ||
          settings.localModel.installing
        )
          throw new Error(
            "Download Pocket TTS in Settings → Voice & Dictation before entering voice mode.",
          );
      } else if (!settings?.keyConfigured || !settings.voiceId) {
        throw new Error("Configure an ElevenLabs key and voice in Settings → Voice & Dictation.");
      }
      await this.props.suspendDictation();
      signal.throwIfAborted();
      await this.cleanup;
      signal.throwIfAborted();
      await this.props.recognition.prepare({ signal: this.signal });
      signal.throwIfAborted();
      await this.props.playback.start(signal);
      signal.throwIfAborted();
      await this.startCapture(revision);
      signal.throwIfAborted();
      if (revision !== this.revision) return false;
      this.phase = "active";
      this.listening = true;
      recordVoiceDiagnostic("active");
      return true;
    } catch (error) {
      if (revision === this.revision && !signal.aborted) this.fail(error);
      return false;
    }
  }
  async exit(): Promise<void> {
    if (this.phase === "off" && !this.controller && !this.target) {
      await this.cleanup;
      return;
    }
    recordVoiceDiagnostic("exit", { phase: this.phase });
    this.revision++;
    this.controller?.abort();
    this.controller = undefined;
    this.stopInput();
    this.stopOutput();
    this.reports.splice(0);
    this.closedReports.clear();
    this.submissions.splice(0);
    this.replies.clear();
    this.submitting = undefined;
    this.currentTrace = undefined;
    this.latest = undefined;
    this.foregroundStreaming = false;
    this.target = undefined;
    this.sessionId = undefined;
    this.phase = "off";
    this.muted = false;
    this.cursors.clear();
    this.users.clear();
    this.outputEligible = false;
    // Do not use the disposed Store signal: release is resource cleanup, not agent cancellation.
    this.cleanup = this.cleanup
      .catch(() => {})
      .then(() => {
        // Dictation's enabled preference retains the shared model across voice handoffs.
        const releasable = this.signal.aborted
          ? this.releaseRecognitionOnDisposal
          : this.props.canReleaseRecognition();
        if (releasable) return this.props.recognition.release();
      })
      .catch(() => {});
    await this.cleanup;
  }
  private stopInput() {
    this.provisionalText = undefined;
    if (this.captureController) recordVoiceDiagnostic("capture-stop");
    this.captureController?.abort();
    this.captureController = undefined;
    this.capture?.stop();
    this.capture = undefined;
    const runs = [...this.finalizing, ...(this.utterance ? [this.utterance] : [])];
    for (const run of runs) {
      this.clearInterruptionTimer(run);
      if (run.interruption && run.interruption.state !== "confirmed") this.transcript = "";
    }
    this.utterance = undefined;
    this.finalizing.splice(0);
    this.preroll.splice(0);
    this.onset = 0;
    this.listening = false;
    this.sendProgress = undefined;
  }
  cancelPendingSend(): void {
    for (const run of [...this.finalizing, ...(this.utterance ? [this.utterance] : [])])
      run.autoSend = false;
    this.sendProgress = undefined;
  }
  private updateDraft(run: Utterance, text: string, provisional: boolean): void {
    if (!this.target || run.draftInvalid) return;
    const draft = this.target.draft();
    if (run.draftText && !draft.endsWith(run.draftText)) {
      // Manual editing or submission seals this insertion; never replace the user's edits.
      run.draftInvalid = true;
      this.provisionalText = undefined;
      run.autoSend = false;
      this.sendProgress = undefined;
      return;
    }
    const prefix = run.draftText ? draft.slice(0, -run.draftText.length) : draft;
    run.draftText = text.trim() ? `${prefix && !/\s$/.test(prefix) ? " " : ""}${text.trim()}` : "";
    const value = prefix + run.draftText;
    this.provisionalText =
      provisional && this.props.textProcessingMode() !== "raw" && run.draftText
        ? { value, start: prefix.length, end: value.length }
        : undefined;
    this.target.setDraft(value);
    this.updateSendProgress(run);
  }
  private updateSendProgress(run: Utterance): void {
    // This utterance must contribute recognized text; an existing typed draft
    // is not evidence that a detected noise was speech. Async recognition can
    // arrive mid-pause, so refresh here as well as at the audio boundary.
    if (run !== (this.utterance ?? this.finalizing.at(-1))) return;
    this.sendProgress =
      run.autoSend &&
      !run.draftInvalid &&
      run.draftText.trim().length > 0 &&
      run.quiet > 0 &&
      run.quiet >= this.preferences.countdownDelaySeconds * 16000 &&
      run.interruption?.state !== "pending" &&
      run.interruption?.state !== "rejected"
        ? Math.min(
            1,
            (run.quiet - this.preferences.countdownDelaySeconds * 16000) /
              ((this.preferences.sendPauseSeconds - this.preferences.countdownDelaySeconds) *
                16000),
          )
        : undefined;
  }
  private stopOutput() {
    this.played = undefined;
    this.outputRevision++;
    this.outputController?.abort();
    this.outputController = undefined;
    this.props.playback.stop();
    this.outputWake?.();
    this.outputWake = undefined;
    this.phrases.splice(0);
    this.speaking = false;
  }
  async setMuted(muted: boolean): Promise<void> {
    if (this.phase !== "active" || this.muted === muted) return;
    this.muted = muted;
    recordVoiceDiagnostic("input-mute", { state: muted ? "muted" : "unmuted" });
    this.stopInput();
    if (!muted) {
      try {
        // Mute retains the warm recognizer. Preparing again would queue behind
        // stale inference and leave the microphone closed, losing new speech.
        await this.startCapture(this.revision);
      } catch (error) {
        if (this.phase === "active" && !this.muted) this.fail(error);
      }
    }
  }
  interrupt(): void {
    recordVoiceDiagnostic("interrupt", { state: this.speaking ? "speaking" : "idle" });
    this.latest = this.played ?? this.latest;
    if (this.latest) {
      this.latest.interrupted = true;
      this.latest.trace.stage("interrupted");
    }
    this.stopOutput();
    this.outputEligible = false;
    // Advance raw cursors now; the interrupted reply never gets replayed.
    if (this.target) this.consumeParts(this.target.parts());
  }
  private clearInterruptionTimer(run: Utterance) {
    if (!run.interruption) return;
    clearTimeout(run.interruption.timer);
    run.interruption.timer = undefined;
  }
  private rejectInterruption(run: Utterance) {
    if (run.interruption?.state !== "pending") return;
    this.clearInterruptionTimer(run);
    run.interruption.state = "rejected";
    run.chunks.splice(0);
    run.samples = 0;
    this.transcript = "";
    // Do not cancel native inference: finish this ID at the quiet boundary so
    // rejection neither invalidates the warm recognizer nor re-triggers on the same speech.
  }
  private fail(error: unknown) {
    const message =
      error instanceof Error ? error.message : "Conversation mode failed. Re-enter to retry.";
    recordVoiceDiagnostic("error", { phase: this.phase });
    const details = [
      message,
      this.transcript ? `Unaccepted speech: ${this.transcript}` : undefined,
      "Voice diagnostics (metadata only):",
      voiceDiagnosticReport(),
    ]
      .filter(Boolean)
      .join("\n\n");
    void this.exit();
    this.phase = "error";
    this.props.onError(message, details);
  }
  private async startCapture(revision: number) {
    const controller = new AbortController();
    this.captureController = controller;
    const signal = AbortSignal.any([
      controller.signal,
      this.controller?.signal ?? this.signal,
      this.signal,
    ]);
    try {
      if (signal.aborted || revision !== this.revision) return;
      recordVoiceDiagnostic("capture-start");
      let receivedAudio = false;
      let detectedSpeech = false;
      const capture = await openSpeechCapture(
        this.props.microphone,
        (audio) =>
          this.props.recognition.detectSpeech(
            {
              ...audio,
              thresholds: {
                start: this.preferences.speechStartThreshold,
                continuation: this.preferences.speechContinueThreshold,
              },
            },
            { signal: this.signal },
          ),
        (samples, speech) => {
          if (!signal.aborted && revision === this.revision && !this.muted) {
            if (speech !== detectedSpeech) {
              detectedSpeech = speech;
              recordVoiceDiagnostic("input-speech", { state: speech ? "speech" : "quiet" });
            }
            this.audio(samples, speech);
          }
        },
        (error) => {
          if (!signal.aborted && revision === this.revision) this.fail(error);
        },
        signal,
        this.props.deviceId(),
        () => {
          if (!signal.aborted && revision === this.revision)
            this.fail(new Error("Microphone disconnected. Re-enter conversation mode to retry."));
        },
        (samples) => {
          if (!receivedAudio && !signal.aborted && revision === this.revision) {
            receivedAudio = true;
            recordVoiceDiagnostic("input-audio", { samples: samples.length });
          }
        },
      );
      if (signal.aborted || revision !== this.revision) {
        capture.stop();
        return;
      }
      this.capture = capture;
      this.listening = true;
      recordVoiceDiagnostic("capture-ready");
    } catch (error) {
      if (!signal.aborted && revision === this.revision) throw error;
    }
  }
  private audio(samples: Float32Array, speech: boolean) {
    let run = this.utterance;
    if (!run) {
      this.preroll.push(samples);
      while (
        this.preroll.reduce((sum, chunk) => sum + chunk.length, 0) >
          Math.max(
            this.preferences.prerollMs * 16,
            Math.ceil((this.preferences.minimumSpeechMs * 16) / 4096) * 4096,
          ) &&
        this.preroll.length > 1
      )
        this.preroll.shift();
      this.onset = speech ? this.onset + samples.length : 0;
      // Recognition now decides barge-in; a short spoken "stop" must reach it too.
      if (this.onset < this.preferences.minimumSpeechMs * 16) return;
      // Quiet input is not an interruption. Cancelling here would suppress an
      // upcoming reply (or its next sentence) even if recognition returns empty.
      // Only the transcript-confirmed barge-in path below suppresses output.
      const tentative = this.speaking;
      run = {
        trace: new VoiceTrace(),
        id: crypto.randomUUID(),
        // The utterance owns these chunks after the reusable preroll is cleared.
        chunks: observable(this.preroll.slice()),
        samples: this.preroll.reduce((sum, chunk) => sum + chunk.length, 0),
        duration: 0,
        quiet: 0,
        finishing: false,
        autoSend: true,
        draftText: "",
        draftInvalid: false,
        interruption: tentative
          ? {
              state: "pending",
              deadline: performance.now() + this.preferences.interruptionWindowMs,
            }
          : undefined,
      };
      if (run.interruption) {
        const candidate = run;
        run.interruption.timer = setTimeout(
          () => this.rejectInterruption(candidate),
          this.preferences.interruptionWindowMs,
        );
      }
      this.preroll.splice(0);
      this.onset = 0;
      this.utterance = run;
      this.transcript = "";
    } else if (run.interruption?.state !== "rejected") {
      run.chunks.push(samples);
      run.samples += samples.length;
    }
    run.duration += samples.length;
    if (speech) {
      run.trace.stage("vadLastSpeechProxy");
      if (run.quiet > 0 && !run.draftInvalid) run.autoSend = true;
      run.quiet = 0;
    } else run.quiet += samples.length;
    this.updateSendProgress(run);
    const backlog = run.samples + this.finalizing.reduce((sum, item) => sum + item.samples, 0);
    if (backlog > 128000) {
      this.fail(new Error("Recognition cannot keep up. Re-enter conversation mode to retry."));
      return;
    }
    if (
      run.quiet >= this.preferences.sendPauseSeconds * 16000 ||
      run.duration >= this.preferences.maximumUtteranceSeconds * 16000
    ) {
      run.autoSend = run.autoSend && run.quiet >= this.preferences.sendPauseSeconds * 16000;
      if (run.quiet < this.preferences.sendPauseSeconds * 16000) run.trace.stage("suspectedCutoff");
      run.finishing = true;
      this.finalizing.push(run);
      this.utterance = undefined;
    }
    void this.pumpRecognition();
  }
  private async pumpRecognition() {
    if (this.recognitionRunning) return;
    const run = this.finalizing[0] ?? this.utterance;
    if (!run || (!run.finishing && run.samples < RECOGNITION_BATCH_SAMPLES) || !this.controller)
      return;
    const revision = this.revision;
    const inputSignal = this.captureController?.signal;
    const signal = AbortSignal.any([
      this.controller.signal,
      inputSignal ?? this.signal,
      this.signal,
    ]);
    // Drain into the recognition request while retaining the live input buffer.
    const chunks = run.chunks.splice(0);
    run.samples = 0;
    const final = run.finishing;
    this.recognitionRunning = true;
    const started = performance.now();
    if (final) run.trace.stage("finalRecognitionStart");
    recordVoiceDiagnostic("recognition-start", {
      turn: run.trace.ordinal,
      state: final ? "final" : "progressive",
    });
    try {
      let text = await this.props.recognition.transcribe(
        {
          utteranceId: run.id,
          pcm: encodePcm(chunks),
          final,
          settings: speechRecognitionSettings(this.preferences),
        },
        // Let an in-flight request drain; cancellation would kill the shared model.
        // The capture signal/revision below still discards stale words immediately.
        { signal: this.signal },
      );
      if (final) run.trace.stage("finalRecognitionEnd");
      recordVoiceDiagnostic("recognition-complete", {
        turn: run.trace.ordinal,
        state: signal.aborted || revision !== this.revision ? "discarded" : "current",
        characters: text.length,
        elapsedMillis: Math.round(performance.now() - started),
      });
      if (signal.aborted || revision !== this.revision) return;
      if (run.interruption?.state === "pending") {
        if (performance.now() >= run.interruption.deadline) this.rejectInterruption(run);
        else if (isSpeechInterruption(text, this.preferences)) {
          this.clearInterruptionTimer(run);
          run.interruption.state = "confirmed";
          this.interrupt();
        } else if (final) this.rejectInterruption(run);
      }
      if (final && run.interruption?.state === "confirmed" && !text.trim())
        run.trace.stage("suspectedFalseInterruption");
      const rejected = run.interruption?.state === "rejected";
      this.transcript = rejected ? "" : text;
      // Cumulative recognition may withdraw a provisional word. Remove only
      // this run's insertion and disarm the countdown, preserving typed text.
      if (!rejected && run.interruption?.state !== "pending" && !text.trim() && run.draftText)
        this.updateDraft(run, "", false);
      if (!rejected && run.interruption?.state !== "pending" && text.trim())
        this.updateDraft(run, text, true);
      if (final) {
        if (
          !rejected &&
          run.interruption?.state !== "pending" &&
          !run.draftInvalid &&
          text.trim() &&
          this.props.textProcessingMode() === "utility"
        ) {
          const raw = text;
          try {
            text = await this.props.postProcess(raw, { signal });
          } catch {
            text = raw;
          }
          if (signal.aborted || revision !== this.revision) return;
          if (this.props.textProcessingMode() !== "utility") text = raw;
          this.updateDraft(run, text, false);
          this.transcript = text;
        }
        this.clearInterruptionTimer(run);
        this.finalizing.shift();
        if (!this.utterance) this.sendProgress = undefined;
        if (
          !rejected &&
          !run.draftInvalid &&
          run.autoSend &&
          text.trim() &&
          this.target &&
          !this.utterance &&
          !this.finalizing.length
        ) {
          this.submitting = run.trace;
          const accepted = await this.target.submitUtterance();
          if (this.submitting === run.trace) this.submitting = undefined;
          if (accepted) run.trace.stage("accepted");
          if (revision !== this.revision || signal.aborted) return;
          if (!accepted) {
            this.fail(
              new Error("Speech was not accepted. Copy the recognized text to retry manually."),
            );
            return;
          }
          this.transcript = "";
        }
      }
    } catch (error) {
      if (!signal.aborted && revision === this.revision) this.fail(error);
    } finally {
      this.recognitionRunning = false;
      if (this.phase === "active") void this.pumpRecognition();
    }
  }
  private consumeParts(parts: readonly UiPart[]) {
    this.foregroundStreaming = parts.some(
      (part) => part.kind === "text" && part.role === "assistant" && part.status === "streaming",
    );
    // Decide from transcript order, not which deltas the window happened to
    // receive. Earlier parts must never queue again as their streams settle.
    const finals = new Map<string, TextPart>();
    // Paging older history above a known human turn cannot rearm a stopped reply.
    const knownHuman = parts.findLastIndex(
      (part) =>
        (part.kind === "skill" || (part.kind === "text" && part.role === "user")) &&
        this.users.has(part.renderKey ?? part.entryId ?? part.id),
    );
    const projected = speechProjection(
      parts,
      (key) =>
        this.phase === "active" &&
        (!this.cursors.has(key) || this.replies.has(key) || !!this.cursors.get(key)?.background),
    );
    for (const [index, part] of projected.entries()) {
      if (part.originalHistory || part.sideChatImport) continue;
      if (
        part.kind === "skill" ||
        (part.kind === "text" &&
          part.role === "user" &&
          !part.deliveryState &&
          !part.draft &&
          !part.crossSession &&
          !part.agentSource &&
          !part.subagentReport &&
          !part.scheduled)
      ) {
        const key = part.renderKey ?? part.entryId ?? part.id;
        if (!this.users.has(key)) {
          this.users.add(key);
          if (this.phase === "active" && index > knownHuman) {
            this.outputEligible = true;
            this.currentTrace = this.submissions.shift() ?? new VoiceTrace();
            this.currentTrace.stage("inputProjected");
            this.latest = new VoiceReplyProgress(this.currentTrace, "prose");
          }
        }
      }
      if (part.kind !== "text" || part.role !== "assistant") continue;
      const key = part.renderKey ?? part.id;
      const cursor = this.cursors.get(key);
      const firstSeen = cursor === undefined;
      const background = part.backgroundInputId;
      const fresh =
        this.phase === "active" &&
        ((!part.entryId && (!background || part.requestedAt === undefined)) ||
          (part.requestedAt ?? -1) >= this.enteredAt);
      if (background) {
        if (firstSeen || this.replies.has(key)) {
          this.cursors.set(key, fresh ? { offset: 0, background } : { offset: 0 });
          this.replies.delete(key);
          if (fresh)
            recordVoiceDiagnostic("reply", {
              status: part.status,
              characters: part.text.length,
              decision: "defer",
            });
        }
        if (this.cursors.get(key)?.background === background) {
          const previous = finals.get(background);
          // A new (even silent) original always supersedes the old one.
          // Within it, any failure vetoes speech; an explicit finding outranks
          // commentary. Otherwise retain the first summary, not later evidence.
          if (
            !part.entryId ||
            !previous ||
            previous.entryId !== part.entryId ||
            unfinished(part) ||
            (!unfinished(previous) &&
              previous.voiceLine !== "result" &&
              part.voiceLine === "result")
          )
            finals.set(background, part);
        }
        continue;
      }
      // Recheck every delta, including the settled projection. A previously
      // eligible prose stream is not provenance for a result on the same key.
      if (part.voiceLine === "result" || cursor?.background || !this.outputEligible) {
        if (firstSeen || cursor?.background) this.cursors.set(key, { offset: part.text.length });
        const reply = this.replies.get(key);
        if (reply) reply.settled = true;
        this.replies.delete(key);
        continue;
      }
      if (firstSeen && fresh) {
        const trace = this.currentTrace ?? new VoiceTrace();
        trace.stage("firstAssistantText");
        const kind =
          part.voiceLine === "ack" || part.voiceLine === "answer" ? part.voiceLine : "prose";
        const reply = new VoiceReplyProgress(trace, kind);
        this.replies.set(key, reply);
        if (part.voiceLine !== "display" || !this.latest?.queued) this.latest = reply;
      }
      if (firstSeen && this.phase === "active")
        recordVoiceDiagnostic("reply", {
          status: part.status,
          characters: part.text.length,
          decision: this.replies.has(key) ? "speak" : "sealed-history",
        });
      const offset = cursor?.offset ?? 0;
      if (firstSeen) this.cursors.set(key, { offset: 0 });
      const reply = this.replies.get(key);
      if (!reply) continue;
      if (part.incompleteResponse || part.status === "error") {
        reply.trace.stage("incompleteReply");
        reply.interrupted = true;
        this.replies.delete(key);
        continue;
      }
      reply.settled = part.status === "complete";
      if (reply.settled) this.replies.delete(key);
      if (part.voiceLine === "display") continue;
      const text = speakableText(part);
      const result = takeSpokenPhrases(
        text,
        offset,
        reply.settled || text.length < part.text.length,
      );
      if (result.consumedCharacters !== offset)
        this.cursors.set(key, { offset: result.consumedCharacters });
      for (const phrase of result.phrases) this.phrases.push(reply.phrase(phrase));
    }
    this.updateReports(finals);
    if (this.phrases.length > 64) {
      this.fail(
        new Error("Speech output cannot keep up. Read the answer in chat and re-enter to retry."),
      );
      return;
    }
    if (this.phrases.length) this.outputWake?.();
    if (this.phase === "active") void this.pumpOutput();
  }
  private updateReports(finals: ReadonlyMap<string, TextPart>) {
    // A silent, incomplete or still-streaming final invalidates any earlier
    // candidate, even on a reused key. Unchanged snapshots keep their timer.
    for (let i = this.reports.length - 1; i >= 0; i--) {
      const report = this.reports[i]!;
      const part = finals.get(report.origin);
      if (!part || reportSummary(part) !== report.text) this.reports.splice(i, 1);
    }
    for (const [origin, part] of finals) {
      if (this.closedReports.has(origin) || this.reports.some((item) => item.origin === origin))
        continue;
      const summary = reportSummary(part);
      if (!summary) continue;
      if (this.reports.length >= 8) this.closedReports.add(this.reports.shift()!.origin);
      const reply = new VoiceReplyProgress(new VoiceTrace(), "result");
      reply.trace.stage("firstAssistantText");
      reply.settled = true;
      this.reports.push({ ...reply.phrase(summary), origin, expires: performance.now() + 120000 });
    }
  }
  private async pumpOutput() {
    if (this.outputRunning || !this.phrases.length || !this.controller) return;
    this.outputRunning = true;
    const unmarked: VoicePhrase[] = [];
    const revision = this.outputRevision;
    const controller = new AbortController();
    this.outputController = controller;
    const signal = AbortSignal.any([controller.signal, this.controller.signal, this.signal]);
    this.speaking = this.phrases[0]?.reply.kind !== "result";
    // Only the wait before a reply's first audio is silent; later sentences overlap playback.
    const loading = setTimeout(() => {
      if (revision === this.outputRevision) this.loadingVoice = true;
    }, 1000);
    const loaded = () => {
      clearTimeout(loading);
      this.loadingVoice = false;
    };
    try {
      await this.props.playback.start(signal);
      while (!signal.aborted && revision === this.outputRevision) {
        const phrase = this.phrases.shift();
        if (!phrase) {
          // Race arrival of the next sentence with actual playback completion.
          // Do not insert a drain barrier between synthesis requests, including
          // sentences that arrive while the previous audio is still playing.
          let wake: (() => void) | undefined;
          const ready = new Promise<void>((resolve) => {
            wake = resolve;
          });
          this.outputWake = wake;
          try {
            const drained = await Promise.race([
              this.props.playback.drain(signal).then(() => true),
              ready.then(() => false),
            ]);
            if (drained && !signal.aborted && revision === this.outputRevision) {
              for (const { reply, number } of unmarked.splice(0)) {
                reply.completed = Math.max(reply.completed, number);
                reply.trace.output(reply.kind, "drained");
              }
              if (!this.phrases.length) break;
            }
          } finally {
            if (this.outputWake === wake) this.outputWake = undefined;
          }
          continue;
        }
        const { reply, number, text } = phrase;
        const report = "expires" in phrase ? phrase : undefined;
        if (!report) this.speaking = true;
        const enqueue = async (audio: SpeechOutputAudio) => {
          await this.props.playback.enqueue(audio, signal, (duration, gap) => {
            if (signal.aborted || revision !== this.outputRevision) return;
            this.played = reply;
            reply.rendered = Math.max(reply.rendered, number);
            reply.trace.rendered(reply.kind, duration, gap);
          });
        };
        if (report?.prepared) {
          if (!this.clearForReport) {
            this.reports.unshift(report);
            continue;
          }
          this.latest = reply;
          this.speaking = true;
          for (const audio of report.prepared) await enqueue(audio);
          unmarked.push(phrase);
          continue;
        }
        reply.trace.output(reply.kind, "firstSynthesis");
        const started = performance.now();
        let chunks = 0;
        recordVoiceDiagnostic("synthesis-start", {
          turn: reply.trace.ordinal,
          provider: this.props.settings()?.provider,
          characters: text.length,
          phrases: this.phrases.length,
        });
        await this.props.speech.synthesize(
          { text },
          async (audio) => {
            if (!signal.aborted && revision === this.outputRevision) {
              if (++chunks === 1) {
                loaded();
                reply.trace.output(reply.kind, "firstAudio");
                recordVoiceDiagnostic("first-audio", {
                  turn: reply.trace.ordinal,
                  elapsedMillis: Math.round(performance.now() - started),
                });
              }
              // Synthesis may have outlasted the gap. Retain the short
              // announcement until the next gap without a second paid request.
              if (report && chunks === 1) {
                if (!this.clearForReport) report.prepared = [];
                else {
                  this.latest = reply;
                  this.speaking = true;
                }
              }
              if (report?.prepared) report.prepared.push(audio);
              else await enqueue(audio);
            }
          },
          { signal },
        );
        if (signal.aborted || revision !== this.outputRevision) break;
        if (report?.prepared) this.reports.unshift(report);
        else if (chunks) {
          unmarked.push(phrase);
          this.props.playback.mark?.(() => {
            if (signal.aborted || revision !== this.outputRevision) return;
            this.played = reply;
            reply.completed = Math.max(reply.completed, number);
          });
        }
        reply.trace.output(reply.kind, "lastSynthesisEnd");
        recordVoiceDiagnostic("synthesis-complete", {
          turn: reply.trace.ordinal,
          chunks,
          elapsedMillis: Math.round(performance.now() - started),
        });
        if (!chunks)
          throw new Error("The speech provider returned no audio. Re-enter voice mode to retry.");
      }
    } catch (error) {
      if (!signal.aborted && revision === this.outputRevision) this.fail(error);
    } finally {
      loaded();
      this.outputRunning = false;
      if (revision === this.outputRevision) {
        this.played = undefined;
        this.speaking = false;
        recordVoiceDiagnostic("output-complete", {
          state: signal.aborted ? "cancelled" : "finished",
        });
      }
      if (this.phase === "active" && this.phrases.length) void this.pumpOutput();
    }
  }
}
