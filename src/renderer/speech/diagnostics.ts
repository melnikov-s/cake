import type { VoicePlayback } from "../../contracts/conversations/response-mode-reminders";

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
type TurnStage =
  | "vadLastSpeechProxy"
  | "finalRecognitionStart"
  | "finalRecognitionEnd"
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
  rendered(kind: OutputKind, duration: number, gap: number) {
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
  provider?: string;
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
