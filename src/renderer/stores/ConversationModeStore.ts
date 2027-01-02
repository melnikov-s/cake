import { observable, Store, createContext, untracked } from "r-state-tree";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { InputSource } from "../../utils/agent-activity";
import type {
  SpeechEvidence,
  SpokenWord,
  TextProcessingMode,
} from "../../contracts/dictation/dictation-data";
import {
  SPEECH_END_REPLY_CHARACTERS,
  type SpeechEndAnswer,
  type SpeechEndProblem,
  type SpeechEndStatus,
} from "../../contracts/dictation/speech-end";
import {
  chosenVoiceProblem,
  type SpeechOutputAudio,
  type SpeechOutputSettings,
} from "../../contracts/speech/speech-output-data";
import { localSpeechEngines } from "../../contracts/speech/local-speech-data";
import type { SpeechOutputCommands, Client } from "../client/Client";
import { AudioClock } from "../dictation/audio-clock";
import type { ProvisionalTextSpan } from "../dictation/provisional-text";
import { CLEAR_ECHO_WORDS, separateEcho, withoutVoice, type VoicedPhrase } from "../speech/echo";
import type { HeardSound, Hearing, OpenHearing } from "../speech/hearing";
import type { SpeechPlayback } from "../speech/playback";
import { retimeWords } from "../screen-capture/capture-narration";
import { speechProjection } from "../speech/speech-projection";
import { speechVisibility, type SpeechVisibility } from "../speech/speech-visibility";
import { withoutSpoken } from "../speech/spoken-draft";
import { takeSpokenPhrases } from "../speech/spoken-text";
import {
  MAX_MISSED_LINES,
  missedLine,
  type ConversationResponseMode,
} from "../../contracts/conversations/response-mode-reminders";
import type {
  VoiceExitReason,
  VoiceHeardOutcome,
  VoiceKeptReason,
  VoiceSilenceReason,
  VoiceTraceEvent,
} from "../../contracts/speech/voice-trace";
import { ListeningTotals } from "../dictation/listening-totals";
import {
  HEALTHY_LISTENING_MS,
  RECOVERY_DELAYS_MS,
  recoverableCapture,
  recoveryCode,
} from "../dictation/capture-recovery";
import { VoiceReplyProgress, type VoicePhrase } from "../speech/voice-reply-progress";
import {
  recordVoiceDiagnostic,
  voiceDiagnosticReport,
  VoiceTrace,
  type TurnFacts,
} from "../speech/diagnostics";
import { isSpeechInterruption } from "../speech/interruption";
import { isInvented } from "../../utils/invented-words";
import { SpeechPause } from "../speech/speech-pause";
import type { HostConnection } from "./context/HostConnectionContext";
import type { SpeechInputSettingsStore } from "./SpeechInputSettingsStore";
import {
  defaultSpeechInputPreferences,
  speechRecognitionSettings,
  speechInputControls,
} from "../../utils/speech-input-settings";

export interface ConversationModeTarget {
  readonly sessionId: string;
  /** The integration that runs the conversation. */
  integration?(): string | undefined;
  parts(): readonly UiPart[];
  busy?(): boolean;
  waiting?(): boolean;
  canEnter(): boolean;
  draft(): string;
  setDraft(text: string): void;
  submitUtterance(): Promise<boolean>;
}
/** Asked while Cake holds back a sentence that the user seems not to have finished. */
export const WAITING_QUESTION = "Not finished yet?";
/** What was said in one stretch of speech, on the clock of `performance.now()`. */
export interface SpokenStretch {
  readonly text: string;
  /** Missing when the engine could not time them. */
  readonly words?: readonly SpokenWord[];
  /** When the last word ended. */
  readonly endMs: number;
}
/**
 * Joins voice mode in place of the composer while the user talks and does something else at the same
 * time, such as drawing. Voice mode still owns the microphone, the pause that ends a turn and the
 * answer.
 */
export interface ConversationTurns {
  /** The user is in the middle of something, for example with the pen down. The turn waits a little. */
  readonly held: boolean;
  /** What was said since the last turn. */
  readonly unsent: string;
  /** Replaces what this stretch said before. */
  heard(stretch: string, speech: SpokenStretch): void;
  /**
   * Sends what was said, without the stretches in `open`, which go on. False if there was nothing to
   * send or `cancel` came before the message was written. Then the words stay.
   */
  submit(cancel: AbortSignal, open: ReadonlySet<string>): Promise<boolean>;
  /** Forgets what was said since the last turn, and what was shown with it. */
  clear(): void;
}
/** What voice mode does right now. It hears the user in all of them. */
export type ConversationActivity = "starting" | "listening" | "sending" | "thinking" | "answering";

/** Gives words that no message took back to the user. */
export function returnToComposer(target: ConversationModeTarget, words: string) {
  const draft = target.draft();
  target.setDraft(`${draft}${draft && !/\s$/.test(draft) ? " " : ""}${words}`);
}

/** The composer a target drives; Project Sessions and Cake Chat both provide their ChatStore. */
interface ConversationModeComposer {
  readonly draft: string;
  setDraft(text: string): void;
  submit(): Promise<boolean>;
}

/**
 * Binds voice mode to one conversation's transcript and composer. The runtime behind it
 * is irrelevant here: spoken input becomes an ordinary composer submission, so it follows that conversation's own queueing and delivery rules.
 */
export function conversationModeTarget(input: {
  sessionId: string;
  integration?(): string | undefined;
  parts(): readonly UiPart[];
  busy?(): boolean;
  waiting?(): boolean;
  composer(): ConversationModeComposer;
  canEnter(): boolean;
}): ConversationModeTarget {
  return {
    sessionId: input.sessionId,
    integration: input.integration,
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
  preferences: Pick<SpeechInputSettingsStore, "values">;
  speech: Pick<SpeechOutputCommands, "synthesize" | "trace">;
  hearing: Hearing;
  /** Between this device and the speech engine. Absent when they are the same computer. */
  connection?: HostConnection;
  /** Why this device or its Mac cannot do it. */
  problem?(): string | undefined;
  postProcess: Client["workspaces"]["postProcessDictation"];
  /** The optional model that judges at a pause whether the user has finished. */
  speechEnd: {
    enabled(): boolean;
    judge: Client["workspaces"]["judgeSpeechEnd"];
    /** It keeps failing, so Cake has stopped asking for a while. Called once each time. */
    onPaused(problem: SpeechEndProblem): void;
  };
  textProcessingMode(): TextProcessingMode;
  playback: SpeechPlayback;
  otherPlayback?(): boolean;
  settings(): SpeechOutputSettings | undefined;
  enabled(): boolean;
  onError(message: string, details?: string): void;
  activeSessionId(): string | undefined;
  suspendDictation(): Promise<void>;
  canReleaseRecognition(): boolean;
  /** Tells other Cake windows to stop listening. */
  claimCapture?(): void;
  /** Ends voice mode on every other device, and calls back when this one is over as well. */
  hold?(sessionId: string, over: (reason: VoiceExitReason, message: string) => void): () => void;
  /** Voice mode turned the microphone off by itself. */
  onMicrophoneOff?(message: string): void;
}
export const ConversationModeContext = createContext<ConversationModeStore | undefined>();
// Microphone PCM is 16 kHz. Preferences are captured once per voice-mode entry.
// Three 256 ms detector frames keep progressive recognition close to its existing 800 ms cadence.
const RECOGNITION_BATCH_SAMPLES = 12_288;
/** How much quiet is a pause worth judging: the first quiet frame of the detector. */
const PAUSE_SAMPLES = 4_096;
/** A cold local model needs most of a minute before its first sound. */
const FIRST_AUDIO_LIMIT_MS = 60_000;
const NEXT_AUDIO_LIMIT_MS = 15_000;
/** At most 5 seconds of audio are scheduled ahead, so a buffer ends well within this. */
const PLAYBACK_LIMIT_MS = 15_000;
/** How long drawing can put off a turn. A big drawing begun after the last word is no reason to wait. */
const HELD_LIMIT_SAMPLES = 2 * 16_000;
/** An answer can go on after a short break, for example with the next queued message. */
const ANSWERED_AFTER_MS = 600;
/** A longer interruption is not worth an open microphone that nobody listens to. */
const OFFLINE_LIMIT_MS = 15_000;
/** More sound than this is without a verdict only when the Mac is behind or away. */
const MISSED_SAMPLES = 16_000;
/** The last sound of the voice still reaches the microphone. */
const ECHO_TAIL_MS = 100;
/** After a piece of the echo, the next one comes at once. */
const ECHO_GOES_ON_MS = 1_000;
/** What an echo is compared with. */
const SAID_PHRASES = 4;
/** More than fit into the longest stretch of speech. */
const REMEMBERED_PHRASES = 64;
const NOTHING_TO_SAY = "The details are in the chat.";
/** A finding can wait this long for a quiet moment. After that it is no news any more. */
const REPORT_LIMIT_MS = 120_000;
const WAITING_REPORTS = 8;
/** Why a finding was not heard although it was meant to be. */
const missedReasons: ReadonlySet<VoiceSilenceReason | undefined> = new Set([
  "outdated",
  "interrupted",
  "voice-mode-ended",
  "too-long",
  "expired",
  "pushed-out",
]);
type TextPart = Extract<UiPart, { kind: "text" }>;
type FailureReason = Extract<
  VoiceExitReason,
  | "microphone"
  | "recognition"
  | "message-not-accepted"
  | "speech-engine"
  | "speech-engine-stalled"
  | "playback"
  | "playback-stalled"
  | "too-many-phrases"
  | "setup"
>;

/** Shown in the chat until the user dismisses it. Exiting or leaving the chat needs no explanation. */
function stopMessage(reason: VoiceExitReason) {
  switch (reason) {
    case "dictation-started":
      return "Voice mode ended because dictation started.";
    case "other-window":
      return "Voice mode ended because another Cake window started listening.";
    case "window-hidden":
      return "Voice mode ended because the drop-down chat closed.";
    case "screen-locked":
      return "Voice mode ended because the screen was locked.";
    case "sleep":
      return "Voice mode ended because the Mac went to sleep.";
    default:
      return undefined;
  }
}

class VoiceStalledError extends Error {
  constructor(readonly reason: "speech-engine-stalled" | "playback-stalled") {
    super(
      reason === "speech-engine-stalled"
        ? "The voice stopped responding. Re-enter voice mode to retry."
        : "Speech playback stopped moving. Check your audio output device and re-enter voice mode.",
    );
  }
}

/** When the end-of-speech model was asked and answered, from the last sound. */
const judgedAt = (pause: { askedMs?: number; answeredMs?: number } | undefined): TurnFacts => ({
  ...(pause?.askedMs === undefined ? null : { askedMs: pause.askedMs }),
  ...(pause?.answeredMs === undefined ? null : { answeredMs: pause.answeredMs }),
});

function retryCode(code: string) {
  if (code === "microphone-ended") return "ended";
  if (code === "NotReadableError") return "busy";
  return code === "transport" || code === "observation" ? "connection" : "engine";
}

/** The first line that has text, when the agent marked a spoken line. */
function speakableText(part: TextPart) {
  const text = part.text.slice(0, part.speechEnd);
  return part.voiceLine ? (/^\s*[^\n]*/.exec(text)?.[0] ?? "") : text;
}

/** A result that no background job owns answers the user's own question. */
function replyKind(part: TextPart) {
  if (part.voiceLine === "result") return "answer";
  return part.voiceLine === "ack" || part.voiceLine === "answer" ? part.voiceLine : "prose";
}

function humanTurn(part: UiPart) {
  return (
    part.kind === "skill" ||
    (part.kind === "text" &&
      part.role === "user" &&
      !part.deliveryState &&
      !part.crossSession &&
      !part.agentSource &&
      !part.subagentReport &&
      !part.scheduled)
  );
}
const humanKey = (part: UiPart) =>
  ("renderKey" in part ? part.renderKey : undefined) ??
  ("entryId" in part ? part.entryId : undefined) ??
  part.id;

function unfinished(part: TextPart) {
  return part.status !== "complete" || part.incompleteResponse === true;
}

/** The agent marked the line as what to say. */
const isFinding = (part: TextPart) => part.voiceLine === "result" || part.voiceLine === "answer";

function reportSummary(part: TextPart) {
  if (unfinished(part) || part.voiceLine === "ack" || part.voiceLine === "display") return;
  const { phrases } = takeSpokenPhrases(speakableText(part), 0, true);
  const fits = (text: string | undefined) => (text && text.length <= 320 ? text : undefined);
  return (isFinding(part) ? fits(phrases.join(" ")) : undefined) ?? fits(phrases[0]);
}

/**
 * What to say of a background turn that the chat shows. A newer message takes the place of an older
 * one, but a closing remark not that of a finding. A failure is never passed over.
 */
function reportsBetter(part: TextPart, previous: TextPart | undefined) {
  if (!previous || unfinished(part)) return true;
  if (part.entryId && previous.entryId === part.entryId)
    return !unfinished(previous) && isFinding(part) && !isFinding(previous);
  return unfinished(previous) || isFinding(part) || !isFinding(previous);
}

function silentReport(part: TextPart): VoiceSilenceReason {
  if (unfinished(part)) return "incomplete";
  if (part.voiceLine === "ack" || part.voiceLine === "display") return "display-only";
  return takeSpokenPhrases(speakableText(part), 0, true).phrases.length
    ? "too-long"
    : "nothing-to-say";
}

type ReportPhrase = VoicePhrase & {
  origin: string;
  expires: number;
  prepared?: SpeechOutputAudio[];
};
/** What was said stays unsent until the user says more, because they seem unfinished or muted. */
type Waiting = "unfinished" | "muted";
interface Utterance {
  trace: VoiceTrace;
  id: string;
  chunks: HeardSound[];
  samples: number;
  duration: number;
  quiet: number;
  finishing: boolean;
  autoSend: boolean;
  draftText: string;
  words?: readonly SpokenWord[];
  /** Where its words go. Speech that began before something joined still goes to the composer. */
  turns?: ConversationTurns;
  /** The engine keeps the sound of an utterance, so it is asked the same way until the end. */
  readonly timed: boolean;
  readonly clock: AudioClock;
  /** Where it begins in the sound of its capture. */
  readonly startMs: number;
  /** The last moment at which it was certainly still speech: the beginning of that piece of sound. */
  spokenMs: number;
  /** The microphone was closed while the user said it. Nothing sends it by itself. */
  muted: boolean;
  /** It began while the voice could be heard. */
  readonly overVoice: boolean;
  /** It goes on from sound that was Cake's own voice. */
  readonly afterEcho: boolean;
  /** It ended in the agent's turn, so it waits for the user's own. */
  kept: boolean;
  /** Grows with each result that sounds like an interruption but has an echo in it. */
  doubts: number;
  /** Everything the engine heard of it so far, and whether that is all. */
  heard?: {
    /** Empty if nobody said the words. */
    readonly text: string;
    readonly final: boolean;
    readonly invented: boolean;
    readonly discarded: boolean;
    readonly evidence?: SpeechEvidence;
  };
  draftInvalid: boolean;
  /** The user threw its words away. It only ends its recognition. */
  cleared: boolean;
  /** It ended in the middle of a sentence, so nothing sends it by itself. */
  unfinished: boolean;
  /** Its words ended this waiting. It goes on if they turn out to be none. */
  resumed?: Waiting;
  interruption?: {
    state: "pending" | "confirmed" | "rejected";
    deadline: number;
    timer?: ReturnType<typeof setTimeout>;
  };
}

/** The user pressed Send. */
interface SendRequest {
  /** The sound that had arrived by then, as a place in the sound of the capture. */
  readonly until: number;
  /** What had no words yet once all of that sound was heard. Missing until then. */
  readonly runs?: readonly Utterance[];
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
  /** The microphone dropped out and Cake is opening it again. */
  reconnecting = false;
  /** Why voice mode last ended, if not by the user. */
  stopped: { sessionId: string; reason: VoiceExitReason; message: string } | undefined;
  transcript = "";
  private run = "";
  private totals = new ListeningTotals();
  private captureAttempts = 0;
  private captureTimer: ReturnType<typeof setTimeout> | undefined;
  private provisionalText: ProvisionalTextSpan | undefined;
  get provisionalInput(): ProvisionalTextSpan | undefined {
    return this.props.textProcessingMode() !== "raw" &&
      this.provisionalText?.value === this.target?.draft()
      ? this.provisionalText
      : undefined;
  }
  sendProgress: number | undefined;
  private waiting: Waiting | undefined;
  /** What the user has said of the message in the composer, stretch by stretch. */
  private spoken: readonly string[] = [];
  private sendRequest: SendRequest | undefined;
  /** Sound before this place was thrown away, also if it is heard only now. */
  private clearedUntil = 0;
  /** The current pause, from its beginning until the turn is sent or the user goes on. */
  private pause: SpeechPause | undefined;
  private noticedFailures: number | undefined;
  /** What has joined, and gets the turns instead of the composer. */
  turns: ConversationTurns | undefined;
  /** How many turns went out, and how many of them the agent has finished answering. */
  sentTurns = 0;
  answeredTurns = 0;
  /** Loudness from 0 to 1, only while turns go somewhere else than the composer. */
  level = 0;
  /** The turn that goes out. A mute cancels it while it is written, unless the user pressed Send. */
  private outgoing: { readonly cancel: AbortController; automatic: boolean } | undefined;
  private turnTrace: VoiceTrace | undefined;
  /** The local voice was asked for something since voice mode is on. */
  private voiceAsked = false;
  /** The agent has begun to work on the last turn. */
  private answerBegan = false;
  private clock = new AudioClock();
  /** The sound of this capture so far, and how much of it came after the last speech. */
  private capturedSamples = 0;
  private quietSamples = 0;
  private target: ConversationModeTarget | undefined;
  private preferences = { ...defaultSpeechInputPreferences };
  private revision = 0;
  private controller: AbortController | undefined;
  private captureController: AbortController | undefined;
  private capture: OpenHearing | undefined;
  /** Aborted when nobody wants what was said until then. */
  private recognizing = new AbortController();
  private outputController: AbortController | undefined;
  private outputRevision = 0;
  private outputRunning = false;
  // Ephemeral output-generation wakeup: lets synthesis continue while audio drains.
  private outputWake: (() => void) | undefined;
  private readonly phrases: (VoicePhrase | ReportPhrase)[] = observable([]);
  /** Results of background work that wait for a quiet moment, the newest last. */
  private readonly reports: ReportPhrase[] = observable([]);
  private readonly closedReports = observable(new Set<string>());
  /** Where each message of the agent stands in the conversation. */
  private readonly places = observable(new Map<string, number>());
  /** The place of the newest line that has begun to play. No older one begins after it. */
  private begunPlace = 0;
  /** How many messages of the user came since voice mode is on. */
  private question = 0;
  /** By chat, what the agent does not know yet that the user has not heard. Outlives voice mode. */
  private readonly missed = observable(new Map<string, readonly string[]>());
  private readonly silentReports = observable(new Set<string>());
  private readonly submissions: VoiceTrace[] = observable([]);
  private submitting: VoiceTrace | undefined;
  private currentTrace: VoiceTrace | undefined;
  private latest: VoiceReplyProgress | undefined;
  // Synthesis and projection can both run ahead of the audio clock.
  private played: VoiceReplyProgress | undefined;
  /** The end of the reply that the user heard last, as far as it was spoken. */
  private heardReply: { reply: VoiceReplyProgress; number: number; text: string } | undefined;
  private foregroundStreaming = false;
  private readonly replies = observable(new Map<string, VoiceReplyProgress>());
  // Raw prose cursor. `background`: a background turn has shown this part since entry.
  // `minimized`: it came since entry, and the chat does not show it so far.
  private readonly cursors = observable(
    new Map<string, { offset: number; background?: true; minimized?: true }>(),
  );
  /** Who the last input was from. A long turn can push its own out of the loaded transcript. */
  private lastInput: InputSource | undefined;
  private readonly users = observable(new Set<string>());
  /** The turns that the user started since voice mode is on. */
  private readonly asked = observable(new Set<string>());
  /** Replies to the current question, by render key. */
  private readonly answers = observable(
    new Map<string, { reply: VoiceReplyProgress; text: string }>(),
  );
  /** Replies whose outcome is not recorded yet. */
  private readonly open = observable(new Set<VoiceReplyProgress>());
  private outputEligible = false;
  /** The agent's turn lasts a moment longer than its work and its voice, which can go on. */
  private agentRests = false;
  /** The user said something in the agent's turn that is not sent yet. */
  private kept = false;
  /** Speech stopped the voice, but what the user said is not a message yet. */
  private held = false;
  /** Wall-clock entry time; assistant messages requested later are new replies, not history. */
  private enteredAt = Number.POSITIVE_INFINITY;
  private utterance: Utterance | undefined;
  private recognitionRunning = false;
  private recognition: Promise<void> = Promise.resolve();
  private releaseDevices: (() => void) | undefined;
  /** What the voice said last, and until when it could be heard. */
  private said: readonly VoicedPhrase[] = [];
  private audibleUntil = Number.NEGATIVE_INFINITY;
  /** When the microphone last heard it. */
  private echoedAt = Number.NEGATIVE_INFINITY;
  private readonly finalizing: Utterance[] = observable([]);
  private readonly preroll: HeardSound[] = observable([]);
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
        void this.exit("chat-changed");
      },
    );
    this.reaction(
      () => this.enabled,
      (enabled) => {
        if (!enabled) void this.exit("speech-disabled");
      },
    );
    this.reaction(
      () => this.interruptible,
      (interruptible) => {
        if (interruptible) {
          this.endAgentTurn();
          return;
        }
        // Words that could have stopped the voice now wait for the user's turn.
        for (const run of this.openRuns) {
          if (run.interruption?.state !== "pending") continue;
          this.clearInterruptionTimer(run);
          run.interruption = undefined;
        }
        this.pumpRecognition();
      },
    );
    this.reaction(
      () => {
        const voices = this.listening ? this.capture?.voices : undefined;
        return voices !== undefined && voices !== this.props.hearing.voices?.();
      },
      (changed) => {
        if (changed) this.voicesChanged();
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
    this.effect(() => {
      const { target } = this;
      if (this.phase !== "active" || !target || target.busy?.()) return;
      // Copied for the same reason as above. The last row can follow the end of its turn.
      const parts = target.parts().map((part) => ({ ...part }));
      const timer = setTimeout(() => {
        if (this.foregroundStreaming) return;
        this.closeQuestion(parts);
        void this.pumpOutput();
      }, 300);
      return () => clearTimeout(timer);
    });
    this.effect(() => {
      if (!this.awaitsAnswer) return;
      if (this.target?.busy?.()) {
        this.answerBegan = true;
        return;
      }
      if (!this.answerBegan || this.target?.waiting?.()) return;
      if (this.speaking || this.outputRunning || this.phrases.length) return;
      const { sentTurns } = this;
      const timer = setTimeout(() => {
        this.answeredTurns = sentTurns;
      }, ANSWERED_AFTER_MS);
      return () => clearTimeout(timer);
    });
    this.effect(() => {
      if (this.agentActive) {
        untracked(() => this.beginAgentTurn());
        return;
      }
      if (!this.agentRests) return;
      const timer = setTimeout(() => this.endAgentTurn(), ANSWERED_AFTER_MS);
      return () => clearTimeout(timer);
    });
    this.effect(() => {
      // Sent by hand or cleared.
      if (!this.target || this.target.draft().trim()) return;
      untracked(() => {
        this.spoken = [];
        if (!this.turns) this.kept = false;
        if (this.turns || this.waiting !== "unfinished") return;
        this.endWaiting();
        this.releaseHold();
      });
    });
    // Only the spoken summary waits. The original report and the visible
    // coordinator response are already in Pi; no second wake or model call.
    this.effect(() => {
      if (!this.reportGap) return;
      const timer = setTimeout(() => {
        if (!this.reportGap) return;
        this.expireReports();
        const report = this.reports.pop();
        if (!report) return;
        this.closedReports.add(report.origin);
        this.phrases.push(report);
        void this.pumpOutput();
      }, 450);
      return () => clearTimeout(timer);
    });
    this.effect(() => {
      if (!this.offline || this.muted || (this.phase !== "active" && this.phase !== "preparing"))
        return;
      const timer = setTimeout(() => {
        // Safari opens the microphone before the Mac acknowledges it. There is no active
        // capture to mute yet, so cancel startup and release the microphone instead.
        if (this.phase === "preparing") {
          this.fail(
            new Error("Cake can't reach your Mac. Reconnect and start voice mode again."),
            "setup",
          );
          return;
        }
        void this.setMuted(true);
        this.props.hearing.closeMicrophone?.();
        this.props.onMicrophoneOff?.(
          "Cake can't reach your Mac, so the microphone is off. What you said is kept.",
        );
      }, OFFLINE_LIMIT_MS);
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
      void this.exit("window-closed");
    });
  }
  get enabled(): boolean {
    return this.props.enabled();
  }
  /** Whether speech may stop the answer. Unlike the other preferences it also changes while on. */
  get interruptible(): boolean {
    return this.props.preferences.values.interruptions;
  }
  /** Voice mode can bind only to the window's focused conversation. */
  isActiveSession(sessionId: string): boolean {
    return this.props.activeSessionId() === sessionId;
  }
  /** The Mac that does the listening and speaking cannot be reached. */
  get offline(): boolean {
    return this.props.connection?.connected === false;
  }
  private get awaitsAnswer() {
    return this.answeredTurns < this.sentTurns;
  }
  private get agentActive() {
    return (
      this.phase === "active" &&
      !this.interruptible &&
      Boolean(
        this.target?.busy?.() ||
        this.target?.waiting?.() ||
        (this.awaitsAnswer && !this.answerBegan) ||
        this.hasOutput,
      )
    );
  }
  /** The voice speaks or is about to. */
  private get hasOutput() {
    return this.speaking || this.outputRunning || this.phrases.length > 0;
  }
  /**
   * The agent works or speaks, and speech doesn't interrupt it. What the user says meanwhile is kept,
   * and goes out once the turn is theirs or they press Send.
   */
  get agentsTurn(): boolean {
    return !this.interruptible && (this.agentActive || this.agentRests);
  }
  /** Words of the user wait for the end of the agent's turn. */
  get keepsWords(): boolean {
    return this.agentsTurn && this.canClear;
  }
  get activity(): ConversationActivity | undefined {
    if (this.phase === "preparing") return "starting";
    if (this.phase !== "active") return undefined;
    if (this.sendingTurn) return "sending";
    if (this.speaking) return "answering";
    if (this.agentActive || (this.awaitsAnswer && !this.utterance)) return "thinking";
    // After an unmute, the microphone takes a moment to open.
    return this.listening || this.muted || this.reconnecting ? "listening" : "starting";
  }
  private get sendingTurn() {
    return this.outgoing !== undefined;
  }
  private get openRuns(): readonly Utterance[] {
    return this.utterance ? [...this.finalizing, this.utterance] : this.finalizing;
  }
  /** What the user has said of the message in the composer, also what may still change. */
  private get spokenWords() {
    const open = this.openRuns.flatMap((run) => (run.turns ? [] : [run.draftText.trim()]));
    return [...this.spoken, ...open].filter(Boolean);
  }
  /** There are words that the user has said and not sent. */
  get canClear(): boolean {
    if (this.phase !== "active") return false;
    if (this.turns) return Boolean(this.turns.unsent);
    if (this.submitting || !this.target) return false;
    const draft = this.target.draft();
    return withoutSpoken(draft, this.spokenWords) !== draft;
  }
  get canSend(): boolean {
    // Cake can also hold back words that the user has edited since.
    return this.canClear || (this.phase === "active" && !this.turns && this.waitingForMore);
  }
  /** The user pressed Send, and the last words are not recognized yet. */
  get sendPending(): boolean {
    return this.sendRequest !== undefined;
  }
  /** The user stopped in the middle of a sentence. Cake sends it only with what they say next. */
  get waitingForMore() {
    return this.waiting === "unfinished";
  }
  private get reportGap() {
    return this.reports.length > 0 && !this.speaking && !this.outputRunning && this.clearForReport;
  }
  private get quietAround() {
    return (
      !this.muted &&
      !this.onset &&
      !this.utterance &&
      !this.speaking &&
      !this.outputRunning &&
      !this.props.otherPlayback?.()
    );
  }
  private get clearForReport() {
    return (
      this.phase === "active" &&
      !this.onset &&
      !this.utterance &&
      !this.finalizing.length &&
      !this.recognitionRunning &&
      !this.waitingForMore &&
      (this.waiting || (!this.turns?.unsent && !this.kept)) &&
      !this.sendingTurn &&
      !this.awaitsAnswer &&
      !this.phrases.length &&
      !this.foregroundStreaming &&
      !this.target?.busy?.() &&
      !this.target?.waiting?.() &&
      !this.props.otherPlayback?.()
    );
  }
  /** The user talks, has a message on its way, or an answer is due or plays. */
  get hasFloor(): boolean {
    return (
      this.phase === "active" &&
      Boolean(
        this.onset ||
        this.utterance ||
        this.finalizing.length ||
        this.recognitionRunning ||
        this.waitingForMore ||
        this.turns?.held ||
        (!this.waiting && (this.turns?.unsent || this.kept)) ||
        this.sendingTurn ||
        this.awaitsAnswer ||
        this.target?.waiting?.() ||
        (this.lastInput === "user" && this.target?.busy?.()) ||
        this.phrases.length ||
        this.outputRunning ||
        this.speaking,
      )
    );
  }
  /** The explanation belongs to the chat it happened in and to the one the user is in now. */
  stopNotice(sessionId: string): string | undefined {
    return this.stopped && (this.stopped.sessionId === sessionId || this.isActiveSession(sessionId))
      ? this.stopped.message
      : undefined;
  }
  dismissStopNotice(): void {
    this.stopped = undefined;
  }
  private trace(describe: (context: Pick<VoiceTraceEvent, "run" | "agent">) => VoiceTraceEvent) {
    const integration = this.target?.integration?.() ?? "pi";
    const agent =
      integration === "pi" || integration === "claude" || integration === "antigravity"
        ? integration
        : "custom";
    const entry = describe({ run: this.run, agent });
    // Logging never affects voice mode.
    void Promise.resolve()
      .then(() => this.props.speech.trace(entry))
      .catch(() => undefined);
  }
  /** Records the times of a turn once they are complete, or once nothing more can come. */
  private traceTurn(turn: VoiceTrace | undefined) {
    const times = turn?.takeTurn();
    if (times) this.trace((context) => ({ ...context, step: "turn", ...times }));
  }
  /** The widget has written the message of the turn. */
  turnWritten() {
    this.submitting?.stage("written");
  }
  turnDispatched(facts: TurnFacts) {
    this.submitting?.note(facts);
    this.submitting?.stage("dispatched");
  }
  private heard(run: Utterance, outcome: VoiceHeardOutcome, reason?: VoiceKeptReason) {
    const { evidence, invented, discarded } = run.heard ?? {};
    const unused = outcome === "empty" || outcome === "ignored";
    const noise = invented && unused;
    this.trace((context) => ({
      ...context,
      step: "heard",
      outcome: noise ? "noise" : discarded && unused ? "discarded" : outcome,
      ...(reason ? { reason } : null),
      recognized: run.draftText.trim().length > 0,
      durationMs: Math.round(run.duration / 16),
      ...(evidence && {
        confidence: Math.round(evidence.confidence * 100),
        speech: Math.round(evidence.speech * 100),
      }),
    }));
  }
  private begin(part: TextPart, kind: VoiceReplyProgress["kind"] = replyKind(part)) {
    const reply = new VoiceReplyProgress(this.currentTrace ?? new VoiceTrace(), kind);
    reply.characters = part.text.length;
    reply.result = part.voiceLine === "result";
    reply.place = this.placeOf(part);
    reply.question = this.question;
    this.open.add(reply);
    this.answerBegan = true;
    return reply;
  }
  private placeOf(part: TextPart) {
    const key = part.renderKey ?? part.id;
    const place = this.places.get(key) ?? this.places.size + 1;
    this.places.set(key, place);
    return place;
  }
  /**
   * The user hears the newest line. An older one does not begin after it, nor once a line of a newer
   * answer is ready. Within one answer only the lead-in makes way, and only if it has not begun.
   */
  private outdated(reply: VoiceReplyProgress) {
    return (
      reply.place < this.begunPlace ||
      this.phrases.some(
        ({ reply: newer }) =>
          newer.place > reply.place &&
          (reply.background ||
            newer.background ||
            newer.question !== reply.question ||
            (reply.kind === "ack" && !reply.begun)),
      )
    );
  }
  private dropOutdated() {
    for (let index = this.phrases.length - 1; index >= 0; index--) {
      const { reply } = this.phrases[index]!;
      if (!this.outdated(reply)) continue;
      this.phrases.splice(index, 1);
      this.finish(reply, "outdated");
    }
    this.dropReports(({ reply }) => reply.place < this.begunPlace, "outdated");
  }
  private dropReports(drop: (report: ReportPhrase) => boolean, reason: VoiceSilenceReason) {
    for (const report of this.reports.filter(drop)) {
      this.reports.splice(this.reports.indexOf(report), 1);
      this.closedReports.add(report.origin);
      this.finish(report.reply, reason);
    }
  }
  private expireReports() {
    const now = performance.now();
    this.dropReports(({ expires }) => expires < now, "expired");
  }
  private queueReport(report: ReportPhrase) {
    const older = this.reports.filter(({ reply }) => reply.place < report.reply.place).length;
    this.reports.splice(older, 0, report);
  }
  private lineBegins(reply: VoiceReplyProgress) {
    reply.begun = true;
    this.begunPlace = Math.max(this.begunPlace, reply.place);
    this.dropOutdated();
  }
  /** Records the one outcome of a reply. */
  private finish(reply: VoiceReplyProgress, reason?: VoiceSilenceReason) {
    if (reply.finished) return;
    const { inside, between, held } = reply.gaps;
    reply.finished = true;
    reply.reason ??= reason;
    this.open.delete(reply);
    this.noteMissed(reply);
    this.trace((context) => ({
      ...context,
      step: "reply",
      reply: reply.id,
      kind: reply.kind,
      outcome: reply.outcome,
      ...(reply.reason ? { reason: reply.reason } : null),
      ...(reply.substituted ? { substituted: true } : null),
      ...(reply.background ? { background: true } : null),
      characters: reply.characters,
      phrases: reply.queued,
      played: reply.completed,
      ...(inside === undefined ? null : { gapInsideMs: Math.round(inside) }),
      ...(between === undefined ? null : { gapBetweenMs: Math.round(between) }),
      ...(held === undefined ? null : { heldMs: Math.round(held) }),
      elapsedMs: Math.round(performance.now() - reply.startedAt),
    }));
  }
  /**
   * The agent learns with the user's next message which findings they did not hear. It knows from the
   * playback which answer they interrupted, and a lead-in is no loss.
   */
  private noteMissed({ background, kind, line, reason }: VoiceReplyProgress) {
    if (!this.sessionId || !line || kind === "ack" || !missedReasons.has(reason)) return;
    if (!background && reason !== "outdated") return;
    const text = missedLine(line);
    if (!text) return;
    const before = this.missed.get(this.sessionId) ?? [];
    this.missed.set(this.sessionId, [...before, text].slice(-MAX_MISSED_LINES));
  }
  private takeMissed(sessionId: string) {
    const missed = this.missed.get(sessionId);
    this.missed.delete(sessionId);
    return missed ? { missed } : null;
  }
  private finishPlayed(reply: VoiceReplyProgress) {
    if (reply.queued && reply.played) this.finish(reply);
  }
  /** The message box is about to send. Kept words in it go along, which stops the voice like Send. */
  composerSends(sessionId: string): void {
    if (this.sessionId === sessionId && !this.turns && this.keepsWords && this.hasOutput)
      this.interrupt(true);
  }
  /** Called once when reserving a composer submission, not when reading settings. */
  captureResponseMode(sessionId: string, edit = false): ConversationResponseMode {
    if (this.stopNotice(sessionId)) this.dismissStopNotice();
    if (
      this.phase !== "active" ||
      this.sessionId !== sessionId ||
      !this.isActiveSession(sessionId)
    ) {
      const missed = edit ? null : this.takeMissed(sessionId);
      return missed ? { mode: "text", ...missed } : "text";
    }
    if (edit) return "voice";
    const busy = this.target?.busy?.() ?? false;
    const trace = this.submitting ?? new VoiceTrace();
    trace.stage("submit");
    trace.busyAtSubmission = busy;
    this.submissions.push(trace);
    if (this.submissions.length > 20) this.traceTurn(this.submissions.shift());
    const reply = this.played ?? this.latest;
    this.played = undefined;
    this.latest = undefined;
    this.expireReports();
    const missed = this.takeMissed(sessionId);
    return reply || missed
      ? { mode: "voice", ...(reply ? { playback: reply.observation(busy) } : null), ...missed }
      : "voice";
  }
  /** Turns voice mode on. `turns` joins at once, also if it is on already. */
  async enter(target: ConversationModeTarget, turns?: ConversationTurns): Promise<boolean> {
    if (!this.enabled) return false;
    if (
      (this.phase === "active" || this.phase === "preparing") &&
      this.sessionId === target.sessionId
    ) {
      if (turns) this.join(turns);
      return this.phase === "active";
    }
    await this.exit("restarted");
    if (this.signal.aborted || !this.enabled) return false;
    const revision = ++this.revision;
    this.run = crypto.randomUUID();
    this.totals = new ListeningTotals();
    this.stopped = undefined;
    this.props.claimCapture?.();
    this.releaseDevices = this.props.hold?.(target.sessionId, (reason, message) => {
      if (revision === this.revision) void this.exit(reason, message);
    });
    this.phase = "preparing";
    this.enteredAt = Date.now();
    this.sessionId = target.sessionId;
    this.target = target;
    this.preferences = this.props.preferences.values;
    this.transcript = "";
    this.muted = false;
    this.said = [];
    this.outputEligible = false;
    this.users.clear();
    this.cursors.clear();
    this.places.clear();
    this.begunPlace = 0;
    this.question = 0;
    this.lastInput = undefined;
    this.consumeParts(target.parts());
    const controller = new AbortController();
    this.controller = controller;
    const signal = AbortSignal.any([controller.signal, this.signal]);
    if (turns) this.join(turns);
    try {
      if (!target.canEnter() || this.props.activeSessionId() !== target.sessionId)
        throw new Error("Select an existing writable conversation to enter voice mode.");
      const unavailable = this.props.problem?.();
      if (unavailable) throw new Error(unavailable);
      const settings = this.props.settings();
      recordVoiceDiagnostic("enter", {
        model: settings?.modelId,
        phase: this.phase,
        // The shared preference object also holds private dictation phrases,
        // filters and speaker IDs. Only numeric tuning and the toggle are safe.
        preferences: {
          ...Object.fromEntries(speechInputControls.map(({ key }) => [key, this.preferences[key]])),
          shortCommands: this.preferences.shortCommands,
          interruptions: this.interruptible,
        },
      });
      if (!settings) throw new Error("Speech settings are still loading. Try again.");
      const problem = chosenVoiceProblem(settings.voices);
      if (problem) throw new Error(problem);
      if (settings.voices.selected === null) {
        const { model, engineAvailable } = settings.localModel;
        if (!model) throw new Error("Local speech requires Apple Silicon and macOS 14 or later.");
        if (!engineAvailable)
          throw new Error("Cake's bundled speech engine is missing. Reinstall or update Cake.");
        if (!model.installed)
          throw new Error(
            `Download ${localSpeechEngines[model.engine].name} in Settings → Voice & Dictation before entering voice mode.`,
          );
      }
      await this.props.suspendDictation();
      signal.throwIfAborted();
      await this.cleanup;
      signal.throwIfAborted();
      await this.props.hearing.prepare({ signal: this.signal });
      signal.throwIfAborted();
      await this.props.playback.start(signal);
      signal.throwIfAborted();
      await this.startCapture(revision);
      signal.throwIfAborted();
      if (revision !== this.revision) return false;
      this.phase = "active";
      this.listening = true;
      recordVoiceDiagnostic("active");
      this.trace((context) => ({ ...context, step: "started" }));
      return true;
    } catch (error) {
      if (revision === this.revision && !signal.aborted) this.fail(error, "setup");
      return false;
    }
  }
  async exit(reason: VoiceExitReason = "user", message = stopMessage(reason)): Promise<void> {
    if (this.phase === "off" && !this.controller && !this.target) {
      await this.cleanup;
      return;
    }
    recordVoiceDiagnostic("exit", { phase: this.phase, code: reason });
    const on = this.phase === "active" || this.phase === "preparing";
    if (on) {
      if (message && this.sessionId) this.stopped = { sessionId: this.sessionId, reason, message };
      for (const reply of this.open) this.finish(reply, "voice-mode-ended");
      for (const turn of [this.currentTrace, ...this.submissions]) this.traceTurn(turn);
    }
    this.releaseDevices?.();
    this.releaseDevices = undefined;
    this.sendRequest = undefined;
    // An engine that failed would only fail again.
    const unfinished = reason === "recognition" ? [] : this.endSpeech();
    const { target } = this;
    if (this.turns) this.leave(this.turns);
    this.voiceAsked = false;
    this.revision++;
    this.controller?.abort();
    this.controller = undefined;
    this.stopInput();
    if (on)
      this.trace((context) => ({ ...context, step: "ended", reason, ...this.totals.report() }));
    this.stopOutput();
    this.props.playback.close?.();
    this.heardReply = undefined;
    this.reports.splice(0);
    this.closedReports.clear();
    this.silentReports.clear();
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
    this.endWaiting();
    this.spoken = [];
    this.cursors.clear();
    this.users.clear();
    this.asked.clear();
    this.answers.clear();
    this.outputEligible = false;
    this.held = false;
    this.agentRests = false;
    this.kept = false;
    this.captureAttempts = 0;
    // Do not use the disposed Store signal: release is resource cleanup, not agent cancellation.
    this.cleanup = this.cleanup
      .catch(() => {})
      .then(() => {
        if (target && unfinished.length && !this.signal.aborted)
          return this.finishWords(unfinished, target);
      })
      .catch(() => {})
      .then(() => {
        // Dictation's enabled preference retains the shared model across voice handoffs.
        const releasable = this.signal.aborted
          ? this.releaseRecognitionOnDisposal
          : this.props.canReleaseRecognition();
        if (releasable) return this.props.hearing.release();
      })
      .catch(() => {});
    await this.cleanup;
  }
  /** From here on, what the user says goes to `turns`. */
  private join(turns: ConversationTurns): void {
    if (this.turns === turns) return;
    if (this.turns) this.leave(this.turns);
    this.turns = turns;
    this.sendRequest = undefined;
    this.kept = false;
    // The composer keeps its words. Only what is said from here on is for `turns`.
    this.endWaiting();
    if (this.muted) void this.setMuted(false);
    // Loading the local voice takes seconds, which the first answer would otherwise spend in
    // silence. Nobody hears this, and a failure shows with the answer.
    if (!this.voiceAsked && this.props.settings()?.voices.selected === null) {
      this.voiceAsked = true;
      void this.props.speech
        .synthesize({ text: "Ready." }, async () => {}, { signal: this.controller?.signal })
        .catch(() => undefined);
    }
  }
  /** Voice mode goes on in the chat. What no turn has taken stays with the user, in the composer. */
  leave(turns: ConversationTurns): void {
    if (this.turns !== turns) return;
    // An unfinished stretch is still unfinished when it moves to the composer.
    if (this.pause?.verdict !== "unfinished") this.endPause("not-sent");
    const { unsent } = turns;
    if (unsent && this.target && !this.signal.aborted) returnToComposer(this.target, unsent);
    // An open stretch adds all its words itself once it ends.
    let said = unsent;
    for (const run of this.openRuns.toReversed()) {
      if (run.draftText && said.endsWith(run.draftText))
        said = said.slice(0, -run.draftText.length).trim();
      run.turns = undefined;
    }
    if (said) this.spoken = [...this.spoken, said];
    this.turns = undefined;
    this.sendRequest = undefined;
    this.kept = false;
    this.outgoing = undefined;
    this.turnTrace = undefined;
    this.sentTurns = 0;
    this.answeredTurns = 0;
    this.answerBegan = false;
    this.level = 0;
  }
  private stopInput(keepSpeech = false) {
    const unfinished = this.pause?.verdict === "unfinished";
    this.endPause("not-sent");
    this.provisionalText = undefined;
    clearTimeout(this.captureTimer);
    this.captureTimer = undefined;
    this.reconnecting = false;
    if (this.captureController) recordVoiceDiagnostic("capture-stop");
    this.captureController?.abort();
    this.captureController = undefined;
    this.capture?.stop();
    this.capture = undefined;
    if (!keepSpeech) {
      this.props.hearing.closeMicrophone?.();
      this.recognizing.abort();
      this.recognizing = new AbortController();
      const runs = this.openRuns.slice();
      for (const run of runs) {
        this.heard(run, run.cleared ? "cleared" : "stopped");
        this.clearInterruptionTimer(run);
        if (run.interruption && run.interruption.state !== "confirmed") this.transcript = "";
      }
      if (unfinished || runs.some((run) => run.unfinished)) this.waitForMore();
      this.utterance = undefined;
      this.finalizing.splice(0);
    }
    this.preroll.splice(0);
    this.onset = 0;
    this.listening = false;
    this.level = 0;
    this.sendProgress = undefined;
  }
  /** Voice mode is over. What the user had said but not seen yet still belongs to them. */
  private async finishWords(runs: readonly Utterance[], target: ConversationModeTarget) {
    // The engine answers in order, and the first of them may be waiting for its answer.
    await this.recognition;
    for (const run of runs) {
      const heard = run.heard?.final
        ? { text: run.heard.text, words: run.words }
        : this.timed(run, await this.hearWords(run, true));
      const text = this.ownWords(run, heard.text, heard.words).text.trim();
      if (this.signal.aborted || text === run.draftText.trim()) continue;
      const draft = target.draft();
      if (run.draftText && draft.endsWith(run.draftText)) {
        const before = draft.slice(0, -run.draftText.length);
        const space = /^\s/.test(run.draftText) ? " " : "";
        target.setDraft(`${before}${space}${text}`);
      } else if (!run.draftText) returnToComposer(target, text);
      // The user has edited or sent it meanwhile, so only what came after that is missing.
      else if (text.startsWith(run.draftText.trim()))
        returnToComposer(target, text.slice(run.draftText.trim().length).trim());
    }
  }
  cancelPendingSend(): void {
    this.sendRequest = undefined;
    this.kept = false;
    this.endPause("not-sent");
    for (const run of this.openRuns) run.autoSend = false;
    this.sendProgress = undefined;
  }
  /** Holds back an unfinished sentence that is still there to be sent. */
  private waitForMore() {
    if (this.signal.aborted) return;
    const words = this.turns ? this.turns.unsent : this.target?.draft();
    if (words?.trim()) this.waiting = "unfinished";
  }
  private endWaiting() {
    this.waiting = this.muted ? "muted" : undefined;
  }
  /** Remembers what a stretch that is over has added to the composer, if it is still there. */
  private keepSaid(run: Utterance) {
    const said = run.draftText.trim();
    if (!run.turns && said && this.target?.draft().includes(said))
      this.spoken = [...this.spoken, said];
  }
  /** The end of the sound that has arrived, heard or not. */
  private get arrivedSamples() {
    return this.capturedSamples + (this.capture?.unheard ?? 0);
  }
  /**
   * Sends everything the user has said until now, as soon as all of it has its words. It stops the
   * voice, but not the agent's work, which the message joins.
   */
  sendNow(): void {
    if (!this.canSend || this.sendRequest) return;
    if (this.hasOutput) this.interrupt(true);
    if (this.outgoing) this.outgoing.automatic = false;
    this.sendRequest = { until: this.arrivedSamples };
    this.sendProgress = undefined;
    this.pumpRecognition();
  }
  /** Ends the stretch that Send is for. What the user says from here on is another message. */
  private closeForSend() {
    const request = this.sendRequest;
    if (!request || request.runs) return;
    if (this.capture && this.capturedSamples < request.until) return;
    const runs = this.endStretches();
    for (const run of runs) run.unfinished = false;
    runs.at(-1)?.trace.note(judgedAt(this.endTurnPause()));
    this.sendRequest = { ...request, runs };
  }
  /** Ends what the user is saying. Returns what of the next message has no final words yet. */
  private endStretches(): readonly Utterance[] {
    // A sentence that began in the chat stays there when a widget joins.
    if (this.utterance?.turns === this.turns) this.finishUtterance();
    return this.finalizing.filter(({ turns }) => turns === this.turns);
  }
  private get sendReady() {
    const runs = this.sendRequest?.runs;
    return runs !== undefined && !runs.some((run) => this.finalizing.includes(run));
  }
  private sendRequestedTurn() {
    const { turns } = this;
    // A turn that is on its way comes back here. It may have taken all the words.
    if (!turns || !this.sendReady || this.outgoing) return;
    this.sendRequest = undefined;
    if (turns.unsent) void this.sendTurn(turns);
  }
  /**
   * Throws away what the user has said and not sent, also what is not recognized yet. Typed text and
   * the mute stay.
   */
  clearUnsent(): void {
    if (!this.canClear) return;
    const { turns, target, spokenWords } = this;
    this.sendRequest = undefined;
    this.endPause("not-sent");
    const runs = this.endStretches();
    if (!this.utterance) {
      this.clearedUntil = this.arrivedSamples;
      this.preroll.splice(0);
      this.onset = 0;
    }
    for (const run of runs) {
      this.rejectInterruption(run);
      run.cleared = true;
      run.chunks.splice(0);
      run.samples = 0;
      run.draftText = "";
      run.draftInvalid = true;
      run.autoSend = false;
      run.unfinished = false;
      run.resumed = undefined;
    }
    if (turns) {
      turns.clear();
      this.outgoing?.cancel.abort();
      this.turnTrace = undefined;
    } else target?.setDraft(withoutSpoken(target.draft(), spokenWords));
    this.spoken = [];
    this.kept = false;
    this.provisionalText = undefined;
    this.sendProgress = undefined;
    this.transcript = "";
    this.endWaiting();
    this.releaseHold();
    this.pumpRecognition();
  }
  /** Nothing more is added to this stretch of speech. */
  private finishUtterance() {
    const run = this.utterance;
    if (!run) return;
    run.finishing = true;
    this.finalizing.push(run);
    this.utterance = undefined;
  }
  /** Nothing more is recognized meanwhile, so the next words can't get into this message. */
  private async sendDraft() {
    this.recognitionRunning = true;
    try {
      await this.submitDraft();
    } catch (error) {
      this.fail(error, "message-not-accepted");
    } finally {
      this.recognitionRunning = false;
      if (this.phase === "active") this.pumpRecognition();
    }
  }
  private async submitDraft(run?: Utterance) {
    const { target, revision } = this;
    if (!target) return;
    // Without a stretch, these are words already logged as kept.
    const trace = run?.trace ?? new VoiceTrace();
    if (!run) trace.note(judgedAt(this.endTurnPause()));
    this.kept = false;
    this.endWaiting();
    this.submitting = trace;
    const accepted = await target.submitUtterance();
    if (this.submitting === trace) this.submitting = undefined;
    if (accepted) trace.stage("accepted");
    if (run) this.heard(run, accepted ? "sent" : "kept", accepted ? undefined : "not-accepted");
    if (revision !== this.revision) return;
    if (!accepted) {
      this.fail(
        new Error("Speech was not accepted. Copy the recognized text to retry manually."),
        "message-not-accepted",
      );
      return;
    }
    this.transcript = "";
    if (this.held) {
      // A real interruption: what is left of the old answer stays silent.
      this.held = false;
      this.consumeParts(target.parts());
    }
  }
  private updateDraft(run: Utterance, text: string, provisional: boolean): void {
    if (!this.target || run.draftInvalid) return;
    if (!text.trim()) {
      this.waiting ??= run.resumed;
      run.resumed = undefined;
    } else if (this.waiting && !run.muted) {
      run.resumed = this.waiting;
      this.waiting = undefined;
    }
    if (run.turns) {
      run.draftText = text.trim();
      run.turns.heard(run.id, {
        text: run.draftText,
        words: run.words,
        endMs: run.words?.at(-1)?.endMs ?? run.clock.timeAt(run.spokenMs),
      });
      return;
    }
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
    if (run.turns) return;
    // This utterance must contribute recognized text; an existing typed draft
    // is not evidence that a detected noise was speech. Async recognition can
    // arrive mid-pause, so refresh here as well as at the audio boundary.
    if (run !== (this.utterance ?? this.finalizing.at(-1))) return;
    this.sendProgress =
      !this.sendRequest &&
      !this.agentsTurn &&
      this.pause?.verdict !== "unfinished" &&
      run.autoSend &&
      !run.draftInvalid &&
      run.draftText.trim().length > 0 &&
      run.interruption?.state !== "pending" &&
      run.interruption?.state !== "rejected"
        ? this.countdown(run.quiet)
        : undefined;
  }
  /** How much of the time before the message goes out is over, once that shows. */
  private countdown(quiet: number) {
    const delay = this.preferences.countdownDelaySeconds;
    const seconds = this.pauseSeconds - delay;
    return seconds > 0 && quiet > 0 && quiet >= delay * 16000
      ? Math.min(1, (quiet - delay * 16000) / (seconds * 16000))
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
    this.silence();
  }
  private silence() {
    const now = performance.now();
    if (this.speaking) this.audibleUntil = now;
    for (const phrase of this.said) phrase.until = Math.min(phrase.until, now);
    this.speaking = false;
  }
  async setMuted(muted: boolean): Promise<void> {
    if (this.phase !== "active" || this.muted === muted) return;
    this.muted = muted;
    recordVoiceDiagnostic("input-mute", { state: muted ? "muted" : "unmuted" });
    this.trace((context) => ({ ...context, step: muted ? "muted" : "unmuted" }));
    if (muted) {
      this.waiting ??= "muted";
      // Only the microphone is off. On an iPad the voice needs it to rest instead of closing.
      this.endSpeech(true);
    }
    this.stopInput(true);
    this.captureAttempts = 0;
    this.releaseHold();
    if (!muted) {
      try {
        // Mute retains the warm recognizer. Preparing again would queue behind
        // stale inference and leave the microphone closed, losing new speech.
        await this.startCapture(this.revision);
      } catch (error) {
        if (this.phase === "active" && !this.muted) this.captureFailed(error, recoveryCode(error));
      }
    }
  }
  /**
   * Closes what the user is saying, with the sound that arrived until now. Nothing sends it.
   * Returns what still needs its words.
   */
  private endSpeech(rest = false): readonly Utterance[] {
    const undecided = this.capture?.undecided === true;
    const unheard = this.capture?.takeUnheard(rest) ?? [];
    // Without a connection nobody has judged the sound yet, and it may be speech. Recognition
    // checks the voice again.
    const missed =
      undecided || unheard.reduce((sum, { length }) => sum + length, 0) >= MISSED_SAMPLES;
    const speech = missed || (this.utterance ? !this.utterance.quiet : this.onset > 0);
    if (this.utterance || speech) for (const sound of unheard) this.audio(sound, speech);
    this.finishUtterance();
    // All the sound is here now.
    if (this.sendRequest) this.sendRequest = { ...this.sendRequest, until: 0 };
    for (const said of this.finalizing) {
      said.muted = true;
      if (this.pause?.utterance === said.id && this.pause.verdict === "unfinished")
        said.unfinished = true;
      said.autoSend = false;
      // In the chat, a few words over the voice are no message. Drawing says what they are about.
      if (!said.turns) this.rejectInterruption(said);
    }
    this.pumpRecognition();
    return this.finalizing.filter(
      ({ cleared, interruption }) =>
        !cleared && (!interruption || interruption.state === "confirmed"),
    );
  }
  /** Opens a microphone that dropped out again, as dictation does. The voice keeps speaking. */
  private captureFailed(error: unknown, code: string) {
    const delay = RECOVERY_DELAYS_MS[this.captureAttempts];
    // Too much audio is not a dropout: a recognizer that is behind would only fall behind again.
    const recoverable = code !== "audio-backlog" && recoverableCapture.has(code);
    if (this.phase !== "active" || delay === undefined || !recoverable) {
      const engine = code.startsWith("engine") || code === "audio-backlog";
      this.fail(
        this.captureAttempts && !engine
          ? new Error("The microphone stopped working. Check it and re-enter voice mode to retry.")
          : error,
        engine ? "recognition" : "microphone",
      );
      return;
    }
    this.endSpeech();
    this.stopInput(true);
    this.releaseHold();
    this.reconnecting = true;
    const attempt = ++this.captureAttempts;
    const retry = retryCode(code);
    this.trace((context) => ({ ...context, step: "microphone-retry", attempt, code: retry }));
    const revision = this.revision;
    const current = () => revision === this.revision && this.reconnecting && !this.signal.aborted;
    this.captureTimer = setTimeout(() => {
      void (async () => {
        // A dropped microphone leaves the recognizer warm.
        if (retry === "engine" || retry === "connection")
          await this.props.hearing.prepare({ signal: this.signal });
        if (!current()) return;
        await this.startCapture(revision);
        if (!current() || !this.listening) return;
        this.reconnecting = false;
        this.captureTimer = setTimeout(() => {
          this.captureAttempts = 0;
        }, HEALTHY_LISTENING_MS);
      })().catch((error: unknown) => {
        if (current()) this.captureFailed(error, recoveryCode(error));
      });
    }, delay);
  }
  /** Listens to other people from here on. What was not recognized yet is dropped, as in dictation. */
  private voicesChanged() {
    this.stopInput();
    this.releaseHold();
    void this.startCapture(this.revision).catch((error: unknown) => {
      if (this.phase === "active") this.captureFailed(error, recoveryCode(error));
    });
  }
  /** Nothing was sent after all, so the next answer may be spoken. */
  private releaseHold() {
    if (!this.held) return;
    this.held = false;
    this.outputEligible = true;
    if (this.target) this.consumeParts(this.target.parts());
  }
  /** Silences the rest of the answer. The agent goes on, and voice mode stays on. */
  interrupt(bargeIn = false): void {
    recordVoiceDiagnostic("interrupt", { state: this.speaking ? "speaking" : "idle" });
    this.latest = this.played ?? this.latest;
    if (this.latest) {
      this.latest.interrupted = true;
      this.latest.trace.stage("interrupted");
    }
    this.stopOutput();
    this.outputEligible = false;
    this.held = bargeIn;
    // A result that still waits keeps waiting.
    const waiting = new Set(this.reports.map(({ reply }) => reply));
    for (const reply of this.open) if (!waiting.has(reply)) this.finish(reply, "interrupted");
    // Advance raw cursors now; the interrupted reply never gets replayed.
    if (this.target) this.consumeParts(this.target.parts());
  }
  private clearInterruptionTimer(run: Utterance) {
    if (!run.interruption) return;
    clearTimeout(run.interruption.timer);
    run.interruption.timer = undefined;
  }
  /** Cake heard itself. What the user says from here on begins anew. */
  private dropEcho(run: Utterance) {
    recordVoiceDiagnostic("echo", { turn: run.trace.ordinal });
    this.echoedAt = performance.now();
    const following = run.chunks.slice();
    run.interruption ??= { state: "pending", deadline: 0 };
    if (run.interruption.state === "confirmed") return;
    run.interruption.state = "pending";
    this.rejectInterruption(run);
    if (run.draftText) this.updateDraft(run, "", false);
    if (this.utterance !== run) return;
    this.finishUtterance();
    this.preroll.push(...following);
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
  private fail(error: unknown, reason: FailureReason) {
    const message =
      error instanceof Error ? error.message : "Voice mode failed. Re-enter to retry.";
    recordVoiceDiagnostic("error", { phase: this.phase });
    const details = [
      message,
      this.transcript ? `Unaccepted speech: ${this.transcript}` : undefined,
      "Voice diagnostics (metadata only):",
      voiceDiagnosticReport(),
    ]
      .filter(Boolean)
      .join("\n\n");
    // Setup failed before voice mode was on; the error itself is the explanation.
    void this.exit(reason, reason === "setup" ? undefined : `Voice mode ended. ${message}`);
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
    const clock = new AudioClock();
    this.clock = clock;
    this.capturedSamples = 0;
    this.quietSamples = 0;
    this.clearedUntil = 0;
    try {
      if (signal.aborted || revision !== this.revision) return;
      recordVoiceDiagnostic("capture-start");
      let receivedAudio = false;
      let detectedSpeech = false;
      const current = () => !signal.aborted && revision === this.revision;
      const capture = await this.props.hearing.open(
        {
          audio: (sound, speech) => {
            if (!current() || this.muted) return;
            if (speech !== detectedSpeech) {
              detectedSpeech = speech;
              recordVoiceDiagnostic("input-speech", { state: speech ? "speech" : "quiet" });
            }
            this.totals.classified(sound, speech);
            this.audio(sound, speech);
          },
          delivered: (samples) => {
            if (current()) this.totals.delivered(samples);
          },
          others: (samples) => {
            if (current()) this.totals.others(samples);
          },
          heard: (samples, arrival) => {
            clock.add(samples, arrival);
            if (receivedAudio || !current()) return;
            receivedAudio = true;
            recordVoiceDiagnostic("input-audio", { samples });
          },
          level: (level) => {
            if (this.turns) this.level = Math.max(level, this.level * 0.5);
          },
          failed: (error) => {
            if (current()) this.captureFailed(error, recoveryCode(error));
          },
          ended: () => {
            if (current())
              this.captureFailed(
                new Error("Microphone disconnected. Re-enter voice mode to retry."),
                "microphone-ended",
              );
          },
        },
        {
          start: this.preferences.speechStartThreshold,
          continuation: this.preferences.speechContinueThreshold,
        },
        signal,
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
  private audio(samples: HeardSound, speech: boolean) {
    const cleared = this.capturedSamples < this.clearedUntil;
    this.capturedSamples += samples.length;
    // A noise too short for an utterance does not start the pause again.
    this.quietSamples += samples.length;
    if (!cleared) this.hear(samples, speech);
    if (this.sendRequest) this.pumpRecognition();
    this.sendDueTurn();
  }
  /**
   * The one place that says when the user has finished talking: how long ago, in samples of sound.
   * Negative while they may still go on.
   */
  private finishedTalking(quiet: number) {
    return quiet - this.pauseSeconds * 16000;
  }
  private get pauseSeconds() {
    return (
      this.pause?.seconds(this.preferences.sendPauseSeconds) ?? this.preferences.sendPauseSeconds
    );
  }
  private beginPause(run: Utterance) {
    if (
      !this.agentsTurn &&
      this.props.speechEnd.enabled() &&
      run.interruption?.state !== "rejected" &&
      (run.turns || (run.autoSend && !run.draftInvalid))
    )
      this.pause = new SpeechPause(run.id, run.quiet / 16);
  }
  private endPause(outcome: "sent" | "resumed" | "not-sent") {
    const { pause } = this;
    if (!pause) return;
    this.pause = undefined;
    // An answer that comes too late still shows whether the model works.
    if (outcome !== "sent") pause.controller.abort();
    const entry = pause.trace(outcome);
    if (entry) this.trace((context) => ({ ...context, step: "speech-end", ...entry }));
    return entry;
  }
  /** The turn goes out. A pause in what the user says after it goes on. */
  private endTurnPause() {
    const { pause, utterance } = this;
    return pause && pause.utterance === utterance?.id ? undefined : this.endPause("sent");
  }
  private noteHeard({ reply, number, text }: VoicePhrase) {
    const last = this.heardReply?.reply === reply ? this.heardReply : undefined;
    if (last && last.number >= number) return;
    // "The details are in the chat" says nothing about what the user answers.
    const answer = reply.substituted
      ? [...this.answers.values()].find((item) => item.reply === reply)?.text
      : undefined;
    const heard = answer ?? (last ? `${last.text} ${text}` : text);
    this.heardReply = { reply, number, text: heard.slice(-SPEECH_END_REPLY_CHARACTERS) };
  }
  /** Until a reply was spoken, the user can only answer what the chat shows of their own conversation. */
  private shownReply() {
    const parts = this.target?.parts() ?? [];
    const visibility = speechVisibility(parts, this.sessionId ?? "");
    const reply = parts.findLast(
      (part): part is TextPart =>
        part.kind === "text" &&
        part.role === "assistant" &&
        Boolean(part.text.trim()) &&
        !visibility.surfaced.has(part.id) &&
        !this.isMinimized(part, visibility),
    );
    return reply?.text ?? "";
  }
  /** Asks whether the user has finished. Without an answer the pause ends as it does without a model. */
  private async judgePause(pause: SpeechPause, run?: Utterance, text = "") {
    // Not if the user has rewritten it by hand.
    const earlier = this.spoken.join(" ");
    const said = this.target?.draft().includes(earlier) ? earlier : "";
    const question = pause.question(
      this.heardReply?.text ?? this.shownReply(),
      (run ? run.turns : this.turns)?.unsent ?? `${said} ${text}`,
      text,
      this.preferences.sendPauseSeconds,
    );
    if (!question) return;
    const signal = AbortSignal.any([pause.controller.signal, this.signal]);
    let answer: SpeechEndAnswer | undefined;
    try {
      answer = await this.props.speechEnd.judge(question, { signal });
    } catch {
      // Same as an answer that names a problem.
    }
    if (signal.aborted) return;
    if (answer && "problem" in answer) this.noticeFailures(answer.status);
    if (this.pause !== pause) return;
    pause.answered(answer);
    if (run && this.utterance === run) this.endUtterance(run);
    else if (pause.verdict === "unfinished" && !run) {
      this.endPause("not-sent");
      this.sendProgress = undefined;
      this.askForMore();
    } else if (pause.verdict === "unfinished" && run) {
      // The last recognition pass or a stroke may still be holding a turn at the normal deadline.
      run.unfinished = true;
      run.autoSend = false;
      this.endPause("not-sent");
      if (!this.finalizing.includes(run)) this.waitForMore();
    }
    if (run) this.updateSendProgress(run);
    this.pumpRecognition();
    this.sendDueTurn();
  }
  private askForMore() {
    this.waitForMore();
    if (this.waitingForMore && this.quietAround) this.props.playback.cue?.();
  }
  /** The agent works or speaks, so no pause of the user ends their message. */
  private beginAgentTurn() {
    if (this.agentRests) return;
    this.agentRests = true;
    this.endPause("not-sent");
    this.sendProgress = undefined;
  }
  /** What the user said meanwhile goes out after a pause of its own, in which they can add to it. */
  private endAgentTurn() {
    this.agentRests = false;
    this.quietSamples = 0;
    if (this.utterance) this.utterance.quiet = 0;
    this.judgeKept();
    this.pumpRecognition();
  }
  private judgeKept() {
    if (
      !this.kept ||
      this.agentsTurn ||
      this.pause ||
      this.waiting ||
      this.muted ||
      this.utterance ||
      this.finalizing.length ||
      !this.props.speechEnd.enabled()
    )
      return;
    const pause = new SpeechPause("", this.quietSamples / 16);
    pause.needsWords = false;
    this.pause = pause;
    void this.judgePause(pause);
  }
  private noticeFailures({ paused, episode }: SpeechEndStatus) {
    if (paused === null || episode === this.noticedFailures) return;
    this.noticedFailures = episode;
    this.props.speechEnd.onPaused(paused);
  }
  /**
   * A turn is over once the user has finished talking, and drawing puts it off only briefly. Checked
   * with every piece of sound and whenever one of these changes, so nothing has to be remembered.
   */
  sendDueTurn() {
    const { turns } = this;
    const finished = this.finishedTalking(this.quietSamples);
    if (
      !(turns ? turns.unsent : this.kept && !this.recognitionRunning) ||
      this.phase !== "active" ||
      this.agentsTurn ||
      this.sendingTurn ||
      this.sendRequest ||
      this.muted ||
      this.waiting ||
      this.onset ||
      this.utterance ||
      this.finalizing.length
    )
      return;
    if (!turns) {
      if (finished >= 0) this.recognition = this.sendDraft();
      else this.sendProgress = this.countdown(this.quietSamples);
      return;
    }
    if (finished < 0 || (turns.held && finished < HELD_LIMIT_SAMPLES)) return;
    void this.sendTurn(turns, this.captureController?.signal);
  }
  private async sendTurn(turns: ConversationTurns, capture?: AbortSignal) {
    const { revision, turnTrace = new VoiceTrace() } = this;
    turnTrace.stage("turnEnded");
    turnTrace.note(judgedAt(this.endTurnPause()));
    this.kept = false;
    this.endWaiting();
    const outgoing = { cancel: new AbortController(), automatic: capture !== undefined };
    const muted = () => {
      if (outgoing.automatic) outgoing.cancel.abort();
    };
    capture?.addEventListener("abort", muted, { once: true });
    this.outgoing = outgoing;
    this.submitting = turnTrace;
    try {
      const open = new Set(this.openRuns.map(({ id }) => id));
      if (!(await turns.submit(outgoing.cancel.signal, open))) return;
      turnTrace.stage("accepted");
      if (this.turnTrace === turnTrace) this.turnTrace = undefined;
      if (revision !== this.revision || this.turns !== turns) return;
      this.transcript = "";
      this.sentTurns++;
      this.answerBegan = false;
      if (this.held) {
        // A real interruption: what is left of the old answer stays silent.
        this.held = false;
        if (this.target) this.consumeParts(this.target.parts());
      }
    } catch (error) {
      if (revision === this.revision && this.turns === turns)
        this.fail(error, "message-not-accepted");
    } finally {
      capture?.removeEventListener("abort", muted);
      if (this.submitting === turnTrace) this.submitting = undefined;
      if (this.outgoing === outgoing) this.outgoing = undefined;
      if (this.turns === turns) {
        this.sendRequestedTurn();
        this.sendDueTurn();
      }
    }
  }
  /**
   * The user speaks again once the voice is silent, in an utterance that began over it. There is
   * nothing left to interrupt, so these are ordinary words, however few they are.
   */
  private speaksAfterVoice(run: Utterance, samples: HeardSound) {
    if (!run.interruption || run.interruption.state === "confirmed") return;
    const began = this.clock.timeAt((this.capturedSamples - samples.length) / 16);
    if (!run.quiet || this.speaking || began < this.audibleUntil + ECHO_TAIL_MS) return;
    this.clearInterruptionTimer(run);
    if (run.interruption.state === "pending") {
      run.interruption = undefined;
      return;
    }
    // The sound of a rejected one is gone.
    this.finishUtterance();
  }
  private hear(samples: HeardSound, speech: boolean) {
    if (speech && this.utterance) this.speaksAfterVoice(this.utterance, samples);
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
      const tentative = this.speaking && this.interruptible;
      const prerollSamples = this.preroll.reduce((sum, chunk) => sum + chunk.length, 0);
      run = {
        trace: new VoiceTrace(),
        id: crypto.randomUUID(),
        // The utterance owns these chunks after the reusable preroll is cleared.
        chunks: observable(this.preroll.slice()),
        samples: prerollSamples,
        turns: this.turns,
        // Only the times tell the user's words from those of the voice.
        timed: Boolean(this.turns) || !this.interruptible,
        clock: this.clock,
        startMs: (this.capturedSamples - prerollSamples) / 16,
        spokenMs: 0,
        muted: false,
        overVoice:
          this.speaking ||
          this.clock.timeAt((this.capturedSamples - this.onset) / 16) <
            this.audibleUntil + ECHO_TAIL_MS,
        afterEcho:
          this.clock.timeAt((this.capturedSamples - prerollSamples) / 16) <
          this.echoedAt + ECHO_GOES_ON_MS,
        kept: false,
        doubts: 0,
        duration: 0,
        quiet: 0,
        finishing: false,
        autoSend: true,
        draftText: "",
        draftInvalid: false,
        cleared: false,
        unfinished: false,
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
    } else {
      // The detector notices speech late, so the next utterance needs the sound before it.
      this.preroll.splice(0, this.preroll.length, samples);
    }
    run.duration += samples.length;
    if (speech) {
      run.trace.stage("vadLastSpeechProxy");
      run.spokenMs = (this.capturedSamples - samples.length) / 16;
      if (run.quiet > 0 && !run.draftInvalid) run.autoSend = true;
      run.quiet = 0;
      this.quietSamples = 0;
      this.endPause("resumed");
      this.updateSendProgress(run);
    }
    const backlog = run.samples + this.finalizing.reduce((sum, item) => sum + item.samples, 0);
    if (backlog > this.props.hearing.backlogSamples) {
      this.fail(
        new Error("Recognition cannot keep up. Re-enter voice mode to retry."),
        "recognition",
      );
      return;
    }
    if (speech) {
      this.endUtterance(run);
      this.pumpRecognition();
    } else this.extendPause(run, samples);
  }
  private extendPause(run: Utterance, { length }: HeardSound) {
    const before = run.quiet;
    run.quiet += length;
    if (before < PAUSE_SAMPLES && run.quiet >= PAUSE_SAMPLES) this.beginPause(run);
    this.quietSamples = run.quiet;
    this.updateSendProgress(run);
    this.endUtterance(run);
    this.pumpRecognition();
  }
  /** Ends this stretch of speech if its pause is over, or if nothing more can be added to it. */
  private endUtterance(run: Utterance) {
    const over = this.finishedTalking(run.quiet) >= 0;
    const unfinished = this.pause?.verdict === "unfinished";
    const tooLong = !unfinished && run.duration >= this.preferences.maximumUtteranceSeconds * 16000;
    // The user sent or edited it by hand. What they say next needs a stretch of its own.
    const taken =
      Boolean(this.pause) && !run.turns && !this.target?.draft().endsWith(run.draftText);
    if (!over && !tooLong && !taken) return;
    run.unfinished = unfinished && !taken;
    run.autoSend = run.autoSend && over && !taken && !unfinished;
    if (!over || unfinished) {
      if (tooLong) run.trace.stage("suspectedCutoff");
      this.endPause("not-sent");
    }
    run.kept = this.agentsTurn;
    this.finishUtterance();
  }
  private pumpRecognition() {
    this.closeForSend();
    this.sendRequestedTurn();
    if (!this.recognitionRunning) this.recognition = this.recognizeNext();
  }
  /** The words of an utterance so far, with the sound that came since the last request. */
  private async hearWords(run: Utterance, final: boolean, flush = false) {
    // Drain into the recognition request while retaining the live input buffer.
    const sound = run.chunks.splice(0);
    run.samples = 0;
    // Let an in-flight request drain; cancellation would kill the shared model.
    // The signal and revision of the caller still discard stale words immediately.
    const heard = await this.props.hearing.recognize(
      {
        utteranceId: run.id,
        sound,
        final,
        ...(flush ? { flush } : null),
        settings: speechRecognitionSettings(this.preferences),
        wordTimes: run.timed,
        discardFilters: this.props.preferences.values.dictationDiscardFilters,
      },
      { signal: this.signal },
    );
    const { text, words, evidence, discarded = false } = heard;
    run.heard = {
      text,
      final,
      invented: isInvented(evidence),
      discarded,
      ...(evidence && { evidence }),
    };
    return { text, words };
  }
  private async recognizeNext() {
    if (!this.turns && this.sendReady) {
      this.sendRequest = undefined;
      // Recognition can take every word back.
      if (this.target?.draft().trim()) return this.sendDraft();
    }
    const run = this.finalizing[0] ?? this.utterance;
    if (!run || !this.controller) return;
    const paused =
      !run.finishing && this.pause?.needsWords && this.pause.utterance === run.id
        ? this.pause
        : undefined;
    if (!run.finishing && !paused && run.samples < RECOGNITION_BATCH_SAMPLES) return;
    if (paused) paused.needsWords = false;
    const revision = this.revision;
    const signal = AbortSignal.any([this.controller.signal, this.recognizing.signal, this.signal]);
    const final = run.finishing;
    this.recognitionRunning = true;
    const started = performance.now();
    if (final) run.trace.stage("finalRecognitionStart");
    recordVoiceDiagnostic("recognition-start", {
      turn: run.trace.ordinal,
      state: final ? "final" : "progressive",
    });
    try {
      const previous = run.heard;
      const heard = this.timed(run, await this.hearWords(run, final, Boolean(paused)));
      let { text } = heard;
      run.words = heard.words;
      if (final) run.trace.stage("finalRecognitionEnd");
      recordVoiceDiagnostic("recognition-complete", {
        turn: run.trace.ordinal,
        state: signal.aborted || revision !== this.revision ? "discarded" : "current",
        characters: text.length,
        elapsedMillis: Math.round(performance.now() - started),
      });
      if (signal.aborted || revision !== this.revision) return;
      if (final && this.pause?.utterance === run.id) this.pause.finallyRecognized(text);
      const own = this.ownWords(run, text, run.words);
      if (own.text !== text) {
        if (!own.text && (final || !own.undecided)) this.dropEcho(run);
        text = own.text;
        run.words = run.words && retimeWords(run.words, text);
      }
      const { user, echoed } =
        run.overVoice && this.interruptible
          ? separateEcho(text, this.recentlySaid)
          : { user: text, echoed: 0 };
      if (text.trim() && !user) this.dropEcho(run);
      const interrupts = isSpeechInterruption(user, this.preferences);
      // The recognizer invents an end for an echo that was cut off, and corrects it with more
      // sound. It often repeats itself once before that, so the same words prove less than new ones.
      if (!interrupts) run.doubts = 0;
      else run.doubts += run.doubts && text !== previous?.text ? 2 : 1;
      const confirmed = interrupts && (final || echoed < CLEAR_ECHO_WORDS || run.doubts > 2);
      if (run.interruption?.state === "pending") {
        if (performance.now() >= run.interruption.deadline) this.rejectInterruption(run);
        else if (confirmed) {
          this.clearInterruptionTimer(run);
          run.interruption.state = "confirmed";
          // The answer goes on while the user is muted.
          if (!run.muted) this.interrupt(true);
        } else if (final) this.rejectInterruption(run);
      }
      if (final && run.interruption?.state === "confirmed" && !text.trim())
        run.trace.stage("suspectedFalseInterruption");
      const rejected = run.cleared || run.interruption?.state === "rejected";
      this.transcript = rejected ? "" : text;
      // Cumulative recognition may withdraw a provisional word. Remove only
      // this run's insertion and disarm the countdown, preserving typed text.
      if (!rejected && run.interruption?.state !== "pending" && !text.trim() && run.draftText)
        this.updateDraft(run, "", false);
      if (!rejected && run.interruption?.state !== "pending" && text.trim())
        this.updateDraft(run, text, true);
      if (
        paused &&
        paused === this.pause &&
        !rejected &&
        run.interruption?.state !== "pending" &&
        text.trim()
      )
        void this.judgePause(paused, run, text);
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
          run.words = run.words && retimeWords(run.words, text);
          this.updateDraft(run, text, false);
          if (!run.cleared) this.transcript = text;
        }
        this.clearInterruptionTimer(run);
        this.finalizing.shift();
        const asked = !this.turns && this.sendRequest?.runs?.at(-1) === run;
        if (!this.utterance) this.sendProgress = undefined;
        this.keepSaid(run);
        if (run.unfinished && !run.draftInvalid) {
          if (run.muted) this.waitForMore();
          else this.askForMore();
        }
        const unused = run.cleared ? "cleared" : rejected ? "ignored" : undefined;
        const words = !rejected && !run.draftInvalid && Boolean(text.trim());
        run.kept ||= this.agentsTurn;
        if (run.kept && words && !run.muted) this.kept = true;
        const keptReason = run.kept && words ? "agents-turn" : undefined;
        if (run.turns) {
          if (!run.cleared) this.turnTrace = run.trace;
          this.heard(run, unused ?? (text.trim() ? "to-widget" : "empty"), keptReason);
          this.judgeKept();
          this.sendDueTurn();
          if (!run.turns.unsent && !this.utterance && !this.finalizing.length) this.releaseHold();
        } else if (
          words &&
          this.target &&
          (asked ||
            (run.autoSend &&
              !run.kept &&
              !this.muted &&
              !this.waiting &&
              !this.utterance &&
              !this.finalizing.length))
        ) {
          if (asked) this.sendRequest = undefined;
          run.trace.stage("turnEnded");
          run.trace.note(judgedAt(this.endTurnPause()));
          await this.submitDraft(run);
        } else {
          if (unused) this.heard(run, unused);
          else if (run.muted) this.heard(run, "stopped");
          else if (!text.trim()) this.heard(run, "empty");
          else this.heard(run, "kept", keptReason ?? this.keptReason(run));
          if (!this.utterance && !this.finalizing.length) {
            this.endPause("not-sent");
            // The agent stays silent while the user thinks about the rest.
            if (!this.waitingForMore) this.releaseHold();
            this.judgeKept();
          }
        }
      }
    } catch (error) {
      if (!signal.aborted && revision === this.revision) this.fail(error, "recognition");
    } finally {
      this.recognitionRunning = false;
      if (this.phase === "active") this.pumpRecognition();
    }
  }
  /** The times of the words on the clock of the page. */
  private timed(
    { clock, startMs, spokenMs }: Utterance,
    { text, words }: { text: string; words?: readonly SpokenWord[] },
  ) {
    const placed = words?.map((word) => ({
      text: word.text,
      startMs: clock.timeAt(startMs + word.startMs),
      endMs: clock.timeAt(startMs + word.endMs),
    }));
    const last = placed?.at(-1);
    // The engine stretches the last word half a second into the silence. A stroke begun there
    // would count as drawn with the word.
    if (last) last.endMs = Math.max(last.startMs, Math.min(last.endMs, clock.timeAt(spokenMs)));
    return { text, words: placed };
  }
  /** In the agent's turn every word is kept, so none of them may come from the speaker. */
  private ownWords(run: Utterance, text: string, words: readonly SpokenWord[] | undefined) {
    if (this.interruptible || !text.trim()) return { text, undecided: false };
    const began = run.clock.timeAt(run.startMs);
    const voice = this.said.filter(({ until }) => until + ECHO_TAIL_MS >= began);
    return withoutVoice({ text, words }, voice, run.afterEcho, this.preferences);
  }
  private get recentlySaid() {
    return this.said
      .slice(-SAID_PHRASES)
      .map(({ text }) => text)
      .join(" ");
  }
  private keptReason(run: Utterance): VoiceKeptReason {
    if (run.draftInvalid) return "edited";
    if (run.unfinished || run.autoSend) return "more-speech";
    return this.finishedTalking(run.quiet) < 0 ? "too-long" : "cancelled";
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
        this.users.has(humanKey(part)),
    );
    const lastHuman = parts.findLastIndex((part) => !part.originalHistory && humanTurn(part));
    const visibility = speechVisibility(parts, this.sessionId ?? "");
    // Older pages come before everything that is known.
    const firstKnown = parts.findIndex(
      (part) =>
        this.users.has(humanKey(part)) ||
        (part.kind === "text" && this.cursors.has(part.renderKey ?? part.id)),
    );
    const projected = speechProjection(
      parts,
      (key) =>
        this.phase === "active" &&
        (!this.cursors.has(key) ||
          this.replies.has(key) ||
          this.cursors.get(key)?.background ||
          this.cursors.get(key)?.minimized === true),
      visibility,
    );
    // Silence is recorded for the current question only, not for history that is paged in.
    const skip = (part: TextPart, index: number, reason: VoiceSilenceReason) => {
      if (this.phase !== "off" && index > lastHuman && part.text.trim())
        this.finish(this.begin(part), reason);
    };
    // Pi settles a text only with its whole message, after the arguments of the tool call behind it.
    const lastStep = parts.findLastIndex(
      (part) => part.kind === "tool" || part.kind === "reasoning",
    );
    let afterQuestion = false;
    for (const [index, part] of projected.entries()) {
      if (part.originalHistory) continue;
      if (humanTurn(part)) {
        const key = humanKey(part);
        if (this.asked.has(key)) afterQuestion = true;
        if (!this.users.has(key)) {
          this.users.add(key);
          if (this.phase === "active" && index > knownHuman) {
            this.closeQuestion(parts.slice(0, index));
            this.answers.clear();
            if (this.held) this.sealUnseen(projected.slice(0, index));
            this.asked.add(key);
            this.question++;
            afterQuestion = true;
            this.outputEligible = true;
            this.traceTurn(this.currentTrace);
            this.currentTrace = this.submissions.shift() ?? new VoiceTrace();
            this.currentTrace.stage("inputProjected");
            this.latest = new VoiceReplyProgress(this.currentTrace, "prose");
          }
        }
      }
      if (part.kind !== "text" || part.role !== "assistant") continue;
      const key = part.renderKey ?? part.id;
      this.placeOf(part);
      if (this.isMinimized(part, visibility)) {
        this.silenceMinimized(key, part);
        continue;
      }
      // The turn turned out to be one that the chat shows.
      if (this.cursors.get(key)?.minimized) this.cursors.delete(key);
      const background = visibility.surfaced.get(part.id);
      if (!background && !this.cursors.has(key)) this.adoptRenamed(key, part, projected);
      const cursor = this.cursors.get(key);
      const firstSeen = cursor === undefined;
      // Integrations need not say when an answer was requested. Then its place after the
      // user's question is what tells it from history.
      const fresh =
        this.phase === "active" &&
        ((!background && !part.entryId) ||
          (part.requestedAt === undefined
            ? background
              ? index > firstKnown
              : afterQuestion
            : part.requestedAt >= this.enteredAt));
      if (background) {
        if (firstSeen || this.replies.has(key)) {
          this.cursors.set(key, fresh ? { offset: 0, background: true } : { offset: 0 });
          this.replies.delete(key);
          if (fresh)
            recordVoiceDiagnostic("reply", {
              status: part.status,
              characters: part.text.length,
              decision: "defer",
            });
        }
        if (this.cursors.get(key)?.background && reportsBetter(part, finals.get(background)))
          finals.set(background, part);
        continue;
      }
      // Recheck every delta, including the settled projection. A previously
      // eligible prose stream is not provenance for a result on the same key.
      const running = this.replies.get(key);
      const reclassified =
        part.voiceLine === "result" &&
        !firstSeen &&
        !(running && (running.result || !running.queued));
      if (reclassified || cursor?.background || !this.outputEligible) {
        // Until the user's words become a message, a new answer may still be spoken.
        if (firstSeen && this.held && fresh) continue;
        if (firstSeen || cursor?.background) this.cursors.set(key, { offset: part.text.length });
        if (firstSeen && (this.phase === "active" || part.status === "streaming"))
          skip(part, index, this.asked.size ? "interrupted" : "asked-before-voice-mode");
        if (running) {
          running.settled = true;
          if (!running.finished) {
            running.reason = "channel-changed";
            if (running.played) this.finish(running);
          }
        }
        this.replies.delete(key);
        continue;
      }
      if (firstSeen && fresh) {
        const reply = this.begin(part);
        this.replies.set(key, reply);
        if (part.voiceLine !== "display" || !this.latest?.queued) this.latest = reply;
      } else if (firstSeen && this.phase === "active") skip(part, index, "history");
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
      reply.characters = part.text.length;
      // The row can come before its text, while only a part of a voice marker has arrived.
      if (part.text.trim()) reply.trace.stage("firstAssistantText");
      this.answers.set(key, { reply, text: part.text });
      if (part.incompleteResponse || part.status === "error") {
        reply.trace.stage("incompleteReply");
        reply.interrupted = true;
        reply.settled = true;
        reply.reason = "incomplete";
        if (reply.played) this.finish(reply);
        this.replies.delete(key);
        continue;
      }
      // A marker can arrive after the first characters of the row.
      if (!reply.queued) {
        reply.kind = replyKind(part);
        reply.result = part.voiceLine === "result";
      }
      reply.settled = part.status === "complete";
      if (reply.settled) this.replies.delete(key);
      if (part.voiceLine === "display") {
        if (reply.settled) {
          reply.reason = "display-only";
          if (reply.played) this.finish(reply);
        }
        continue;
      }
      const text = speakableText(part);
      const final = reply.settled || text.length < part.text.length;
      const result = takeSpokenPhrases(text, offset, final, final || index < lastStep);
      if (result.consumedCharacters !== offset)
        this.cursors.set(key, { offset: result.consumedCharacters });
      for (const phrase of result.phrases) this.phrases.push(reply.phrase(phrase));
      if (reply.settled) {
        this.finishPlayed(reply);
        if (!reply.queued && part.speechEnd !== undefined && !text.trim())
          this.finish(reply, "display-only");
      }
    }
    this.lastInput = visibility.lastInput ?? this.lastInput;
    this.updateReports(finals);
    this.dropOutdated();
    if (this.phrases.length > 64) {
      this.fail(
        new Error("Speech output cannot keep up. Read the answer in chat and re-enter to retry."),
        "too-many-phrases",
      );
      return;
    }
    if (this.phrases.length) this.outputWake?.();
    if (this.phase === "active") void this.pumpOutput();
  }
  /** Whether the chat has this reply only inside a row of background work. */
  private isMinimized(part: TextPart, { minimized, unplaced }: SpeechVisibility) {
    if (minimized.has(part.id)) return true;
    if (!unplaced.has(part.id)) return false;
    const cursor = this.cursors.get(part.renderKey ?? part.id);
    if (cursor) return cursor.minimized === true;
    return (unplaced.get(part.id) ?? this.lastInput) !== "user";
  }
  /** Says nothing of it, unless the chat shows it later. */
  private silenceMinimized(key: string, part: TextPart) {
    if (!this.cursors.has(key)) {
      const isNew = this.phase === "active";
      this.cursors.set(key, { offset: 0, ...(isNew ? { minimized: true } : null) });
      if (isNew)
        recordVoiceDiagnostic("reply", {
          status: part.status,
          characters: part.text.length,
          decision: "minimized",
        });
    }
    const running = this.replies.get(key);
    if (!running) return;
    this.replies.delete(key);
    for (let index = this.phrases.length - 1; index >= 0; index--)
      if (this.phrases[index]!.reply === running) this.phrases.splice(index, 1);
    this.finish(running, "channel-changed");
  }
  /** An integration can store a row it streamed under a new ID. Do not read it twice. */
  private adoptRenamed(key: string, part: TextPart, parts: readonly UiPart[]) {
    if (part.requestedAt !== undefined || !part.entryId) return;
    const renamed = [...this.answers].find(
      ([old, { text }]) =>
        text === part.text &&
        !parts.some((item) => item.kind === "text" && (item.renderKey ?? item.id) === old),
    );
    if (!renamed) return;
    const [old, answer] = renamed;
    this.answers.delete(old);
    this.answers.set(key, answer);
    this.cursors.set(key, this.cursors.get(old) ?? { offset: part.text.length });
    const running = this.replies.get(old);
    this.replies.delete(old);
    if (running) this.replies.set(key, running);
  }
  /**
   * The answer to the current question is complete. If its last message has only code, tables or
   * links, say so: silence sounds the same as a failure. Text before a tool call was progress.
   */
  private closeQuestion(parts: readonly UiPart[]) {
    const last: VoiceReplyProgress[] = [];
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index]!;
      if (humanTurn(part) || (part.kind === "tool" && last.length)) break;
      if (part.kind !== "text" || part.role !== "assistant" || !part.text.trim()) continue;
      const answer = this.answers.get(part.renderKey ?? part.id);
      if (answer) last.push(answer.reply);
    }
    const unread = last.find((reply) => !reply.finished && reply.settled && !reply.queued);
    if (
      unread &&
      this.outputEligible &&
      !last.some((reply) => reply.queued && reply.kind !== "ack")
    ) {
      unread.substituted = true;
      this.phrases.push(unread.phrase(NOTHING_TO_SAY));
    }
    for (const { reply } of this.answers.values())
      if (reply.settled && !reply.queued) this.finish(reply, "nothing-to-say");
  }
  /** The user moved on, so what waited for the end of an interruption is not spoken any more. */
  private sealUnseen(parts: readonly UiPart[]) {
    this.held = false;
    for (const part of parts) {
      if (part.kind !== "text" || part.role !== "assistant" || part.originalHistory) continue;
      const key = part.renderKey ?? part.id;
      if (this.cursors.has(key)) continue;
      this.cursors.set(key, { offset: part.text.length });
      this.finish(this.begin(part), "interrupted");
    }
  }
  private updateReports(finals: ReadonlyMap<string, TextPart>) {
    // A silent, incomplete or still-streaming final invalidates any earlier
    // candidate, even on a reused key. Unchanged snapshots keep their timer.
    for (let i = this.reports.length - 1; i >= 0; i--) {
      const report = this.reports[i]!;
      const part = finals.get(report.origin);
      if (!part || reportSummary(part) !== report.text) {
        // What replaced it has an outcome of its own.
        this.reports.splice(i, 1);
        this.open.delete(report.reply);
      }
    }
    for (const [origin, part] of finals) {
      if (this.closedReports.has(origin) || this.reports.some((item) => item.origin === origin))
        continue;
      const summary = reportSummary(part);
      if (!summary) {
        const original = `${origin}:${part.id}`;
        if (part.status !== "streaming" && !this.silentReports.has(original)) {
          this.silentReports.add(original);
          const reply = this.begin(part, "result");
          reply.background = true;
          reply.line = speakableText(part);
          this.finish(reply, silentReport(part));
        }
        continue;
      }
      if (this.reports.length >= WAITING_REPORTS) {
        const oldest = this.reports[0];
        this.dropReports((waiting) => waiting === oldest, "pushed-out");
      }
      const reply = new VoiceReplyProgress(new VoiceTrace(), "result");
      reply.trace.stage("firstAssistantText");
      reply.settled = true;
      reply.background = true;
      reply.characters = part.text.length;
      reply.place = this.placeOf(part);
      this.open.add(reply);
      this.queueReport({
        ...reply.phrase(summary),
        origin,
        expires: performance.now() + REPORT_LIMIT_MS,
      });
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
    let failure: FailureReason = "playback";
    // An engine or an audio device can stop without an error. Waiting for ever is silence.
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let waitingForPlayback = false;
    let stalled: ((error: VoiceStalledError) => void) | undefined;
    const stall = new Promise<never>((_resolve, reject) => {
      stalled = reject;
    });
    stall.catch(() => {});
    const expect = (what: "speech-engine" | "playback" | undefined, limit = PLAYBACK_LIMIT_MS) => {
      clearTimeout(watchdog);
      waitingForPlayback = what === "playback";
      if (what)
        watchdog = setTimeout(() => {
          // A call or a lost connection stops the sound for a while. Then it goes on.
          if (this.offline || this.props.playback.interrupted) expect(what, limit);
          else stalled?.(new VoiceStalledError(`${what}-stalled`));
        }, limit);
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
            failure = "playback";
            expect("playback");
            const drained = await Promise.race([
              this.props.playback.drain(signal).then(() => true),
              ready.then(() => false),
              stall,
            ]);
            expect(undefined);
            if (drained && !signal.aborted && revision === this.outputRevision) {
              for (const { reply, number } of unmarked.splice(0)) {
                reply.completed = Math.max(reply.completed, number);
                reply.trace.output(reply.kind, "drained");
                this.finishPlayed(reply);
              }
              if (!this.phrases.length) break;
            }
          } finally {
            if (this.outputWake === wake) this.outputWake = undefined;
          }
          continue;
        }
        const { reply, number, text } = phrase;
        const voiced = { text, from: Number.POSITIVE_INFINITY, until: Number.POSITIVE_INFINITY };
        this.said = [...this.said, voiced].slice(-REMEMBERED_PHRASES);
        const report = "expires" in phrase ? phrase : undefined;
        if (!report) this.speaking = true;
        const enqueue = async (audio: SpeechOutputAudio) => {
          failure = "playback";
          expect("playback");
          voiced.from = Math.min(voiced.from, performance.now());
          const queued = this.props.playback.enqueue(audio, signal, (duration, gap, held) => {
            if (signal.aborted || revision !== this.outputRevision) return;
            if (waitingForPlayback) expect("playback");
            this.played = reply;
            this.noteHeard(phrase);
            // What came before this one is over.
            const now = performance.now();
            for (const earlier of this.said)
              if (earlier.from < voiced.from) earlier.until = Math.min(earlier.until, now);
            reply.heard(number, gap, held);
            reply.trace.rendered(reply.kind, duration, gap);
            this.traceTurn(reply.trace);
          });
          await Promise.race([queued, stall]);
          expect(undefined);
        };
        if (report?.prepared) {
          if (!this.clearForReport) {
            this.queueReport(report);
            continue;
          }
          this.latest = reply;
          this.speaking = true;
          this.lineBegins(reply);
          for (const audio of report.prepared) await enqueue(audio);
          unmarked.push(phrase);
          continue;
        }
        reply.trace.output(reply.kind, "firstSynthesis");
        const started = performance.now();
        let chunks = 0;
        let skipped = false;
        failure = "speech-engine";
        expect("speech-engine", FIRST_AUDIO_LIMIT_MS);
        recordVoiceDiagnostic("synthesis-start", {
          turn: reply.trace.ordinal,
          characters: text.length,
          phrases: this.phrases.length,
        });
        this.voiceAsked = true;
        const synthesis = this.props.speech.synthesize(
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
              // A newer line can become ready while the voice still makes this one.
              if (chunks === 1 && !report) skipped = this.outdated(reply);
              if (chunks === 1 && !skipped && !report?.prepared) this.lineBegins(reply);
              if (skipped) return;
              if (report?.prepared) report.prepared.push(audio);
              else await enqueue(audio);
              failure = "speech-engine";
              expect("speech-engine", NEXT_AUDIO_LIMIT_MS);
            }
          },
          { signal },
        );
        await Promise.race([synthesis, stall]);
        expect(undefined);
        if (signal.aborted || revision !== this.outputRevision) break;
        if (report?.prepared) this.queueReport(report);
        else if (skipped) this.finish(reply, "outdated");
        else if (chunks) {
          unmarked.push(phrase);
          this.props.playback.mark?.(() => {
            if (signal.aborted || revision !== this.outputRevision) return;
            this.played = reply;
            reply.completed = Math.max(reply.completed, number);
            this.finishPlayed(reply);
          });
        }
        reply.trace.output(reply.kind, "lastSynthesisEnd");
        recordVoiceDiagnostic("synthesis-complete", {
          turn: reply.trace.ordinal,
          chunks,
          elapsedMillis: Math.round(performance.now() - started),
        });
        if (!chunks)
          throw new Error("The speech engine returned no audio. Re-enter voice mode to retry.");
      }
    } catch (error) {
      if (!signal.aborted && revision === this.outputRevision)
        this.fail(error, error instanceof VoiceStalledError ? error.reason : failure);
    } finally {
      expect(undefined);
      loaded();
      this.outputRunning = false;
      if (revision === this.outputRevision) {
        this.played = undefined;
        this.silence();
        recordVoiceDiagnostic("output-complete", {
          state: signal.aborted ? "cancelled" : "finished",
        });
      }
      if (this.phase === "active" && this.phrases.length) void this.pumpOutput();
    }
  }
}
