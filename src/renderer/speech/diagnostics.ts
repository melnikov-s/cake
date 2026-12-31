import type { VoicePlayback } from "../../contracts/conversations/response-mode-reminders";
import type { VoiceTraceEvent } from "../../contracts/speech/voice-trace";

type VoiceDiagnosticEvent =
  | "dictation-start"
  | "dictation-ready"
  | "dictation-stop"
  | "dictation-error"
  | "dictation-retry"
  | "dictation-recovered"
  | "enter"
  | "active"
  | "input-mute"
  | "capture-start"
  | "capture-ready"
  | "capture-stop"
  | "input-audio"
  | "input-speech"
  | "recognition-start"
  | "recognition-complete"
  | "exit"
  | "interrupt"
  | "echo"
  | "reply"
  | "synthesis-start"
  | "first-audio"
  | "synthesis-complete"
  | "output-complete"
  | "error"
  | "playback-start"
  | "playback-ready"
  | "playback-state"
  | "playback-stop"
  | "playback-chunk";

type OutputKind = VoicePlayback["kind"];
type TurnTimes = Omit<Extract<VoiceTraceEvent, { step: "turn" }>, "run" | "agent" | "step">;
/** What is known of a turn's message besides its times. */
export type TurnFacts = Pick<
  TurnTimes,
  "turn" | "askedMs" | "answeredMs" | "pictures" | "pictureBytes" | "repeatedPictures"
>;
type TurnStage =
  | "vadLastSpeechProxy"
  | "finalRecognitionStart"
  | "finalRecognitionEnd"
  | "turnEnded"
  | "written"
  | "dispatched"
  | "submit"
  | "accepted"
  | "inputProjected"
  | "firstAssistantText"
  | "interrupted"
  | "suspectedFalseInterruption"
  | "suspectedCutoff"
  | "incompleteReply";
type OutputStage =
  | "firstPhrase"
  | "firstSynthesis"
  | "firstAudio"
  | "firstBufferEnded"
  | "lastBufferEnded"
  | "lastSynthesisEnd"
  | "drained";
const turns: VoiceTrace[] = [];
let nextOrdinal = 0;

/** Numeric observations only, one local ordinal per attempt. Missing endpoints
 * are unknown. All offsets share one monotonic clock, not device timestamps. */
export class VoiceTrace {
  readonly ordinal = ++nextOrdinal;
  private readonly start = performance.now();
  private readonly times: Partial<Record<TurnStage, number>> = {};
  private readonly outputs: Partial<Record<OutputKind, Partial<Record<OutputStage, number>>>> = {};
  private duration = 0;
  private gap = 0;
  private largestGap = 0;
  private played?: number;
  private facts: TurnFacts = {};
  private taken = false;
  busyAtSubmission?: boolean;
  constructor() {
    turns.push(this);
    if (turns.length > 20) turns.shift();
  }
  stage(name: TurnStage) {
    if (name === "vadLastSpeechProxy" || this.times[name] === undefined)
      this.times[name] = Math.round(performance.now() - this.start);
  }
  output(kind: OutputKind, stage: OutputStage) {
    const times = (this.outputs[kind] ??= {});
    if (
      stage === "lastBufferEnded" ||
      stage === "lastSynthesisEnd" ||
      stage === "drained" ||
      times[stage] === undefined
    )
      times[stage] = Math.round(performance.now() - this.start);
  }
  note(facts: TurnFacts) {
    this.facts = { ...this.facts, ...facts };
  }
  /** The turn's times for the desktop log, once. Nothing if it was not spoken or not sent. */
  takeTurn(): TurnTimes | undefined {
    const { times, busyAtSubmission } = this;
    const spoken = times.vadLastSpeechProxy;
    if (this.taken || spoken === undefined || times.submit === undefined) return undefined;
    this.taken = true;
    const outputs = Object.values(this.outputs);
    const first = (stage: OutputStage) =>
      outputs.reduce<number | undefined>(
        (least, { [stage]: at }) => (at === undefined ? least : Math.min(at, least ?? at)),
        undefined,
      );
    const moments = {
      recognitionMs: times.finalRecognitionStart,
      recognizedMs: times.finalRecognitionEnd,
      endedMs: times.turnEnded,
      writtenMs: times.written,
      dispatchedMs: times.dispatched ?? times.submit,
      acceptedMs: times.accepted,
      shownMs: times.inputProjected,
      firstTextMs: times.firstAssistantText,
      synthesisMs: first("firstSynthesis"),
      audioMs: first("firstAudio"),
      playedMs: this.played,
    };
    return {
      ...this.facts,
      ...(busyAtSubmission === undefined ? null : { busy: busyAtSubmission }),
      ...Object.fromEntries(
        Object.entries(moments).flatMap(([name, at]) =>
          at === undefined ? [] : [[name, Math.max(0, at - spoken)]],
        ),
      ),
    };
  }
  rendered(kind: OutputKind, duration: number, gap: number) {
    this.played ??= Math.round(performance.now() - this.start - duration);
    this.output(kind, "firstBufferEnded");
    this.output(kind, "lastBufferEnded");
    if (this.duration > 0) {
      this.gap += gap;
      this.largestGap = Math.max(this.largestGap, gap);
    }
    this.duration += duration;
  }
  report() {
    const { inputProjected, submit, vadLastSpeechProxy } = this.times;
    const firstBuffer = Object.values(this.outputs).flatMap(
      (output) => output.firstBufferEnded ?? [],
    );
    const projectionDelay =
      submit !== undefined && inputProjected !== undefined ? inputProjected - submit : undefined;
    return {
      ordinal: this.ordinal,
      offsetsMs: this.times,
      outputOffsetsMs: this.outputs,
      busyAtSubmission: this.busyAtSubmission,
      submitToProjectionProxyMs: projectionDelay,
      busyDelayProxyMs: this.busyAtSubmission ? projectionDelay : undefined,
      vadEndToFirstBufferEndProxyMs:
        vadLastSpeechProxy !== undefined && firstBuffer.length
          ? Math.min(...firstBuffer) - vadLastSpeechProxy
          : undefined,
      ...(this.duration
        ? {
            renderedMs: Math.round(this.duration),
            audioClockGapsMs: Math.round(this.gap),
            largestGapMs: Math.round(this.largestGap),
          }
        : null),
    };
  }
}

interface VoiceDiagnosticMetadata {
  turn?: number;
  code?: string;
  stage?: string;
  attempt?: number;
  preferences?: Readonly<Record<string, number | boolean>>;
  /** The model that speaks: a fixed ID, never a voice name or a path. */
  model?: string;
  state?: string;
  phase?: string;
  status?: string;
  decision?: string;
  characters?: number;
  phrases?: number;
  chunks?: number;
  samples?: number;
  peak?: number;
  elapsedMillis?: number;
  queuedSeconds?: number;
}

// Window-local logging infrastructure, not transcript/application state. Bounded,
// metadata only: never accept speech text, credentials, paths, IDs or raw errors.
const events: {
  timestamp: string;
  event: VoiceDiagnosticEvent;
  metadata: VoiceDiagnosticMetadata;
}[] = [];

export function recordVoiceDiagnostic(
  event: VoiceDiagnosticEvent,
  metadata: VoiceDiagnosticMetadata = {},
): void {
  const entry = { timestamp: new Date().toISOString(), event, metadata };
  events.push(entry);
  if (events.length > 100) events.shift();
  console.info(`[cake.voice] ${JSON.stringify(entry)}`);
}

export function voiceDiagnosticReport(): string {
  return JSON.stringify({ version: 2, events, turns: turns.map((turn) => turn.report()) }, null, 2);
}
