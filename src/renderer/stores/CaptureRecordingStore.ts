import { Store } from "r-state-tree";
import { encodePcm, type MicrophoneSession } from "../dictation/microphone";
import { AudioClock } from "../dictation/audio-clock";
import { recoverableCapture, recoveryCode } from "../dictation/capture-recovery";
import { retimeWords } from "../screen-capture/capture-narration";
import type { SpokenWord } from "../../contracts/dictation/dictation-data";
import type { DictationStore } from "./DictationStore";

/** One stretch between Record and Stop. Its audio stays in memory until it is recognized. */
interface Take {
  /** The engine's utterance. A new one reads the audio again from the start. */
  id: string;
  readonly index: number;
  readonly chunks: Float32Array[];
  readonly clock: AudioClock;
  samples: number;
  sent: number;
  /** How much audio its words cover, so that reading it again never shows fewer of them. */
  heard: number;
  closed: boolean;
  finished: boolean;
}
interface Speech {
  readonly words: readonly SpokenWord[];
  /** Text for which the engine gave no word times. */
  readonly untimed: string;
}

type Recognition = Awaited<ReturnType<DictationStore["prepareRecognition"]>>;
export type CaptureRecordingPhase = "idle" | "starting" | "recording" | "paused" | "stopped";

const BATCH_SAMPLES = 12_800;
/** The engine takes at most ten seconds at once. */
const MAXIMUM_BATCH_SAMPLES = 8 * 16_000;
const CLOSE_TIMEOUT_MS = 2_000;
const MAXIMUM_RECORDING_MS = 10 * 60_000;

/** Says why this Mac can't turn speech into words, before anyone talks to it. */
export function speechUnavailable(state: DictationStore["state"]) {
  if (!state) return undefined;
  if (!state.supported) return "Recording needs a Mac with Apple silicon and macOS 14 or later.";
  if (!state.engineAvailable) return "This Cake has no speech engine.";
  if (state.status === "missing")
    return "Install speech recognition in Settings → Voice & Dictation first.";
  if (state.status === "installing") return "Speech recognition is still being installed.";
  return undefined;
}

/**
 * Records speech for one screenshot or widget and tells when each word was spoken, on the same clock
 * as pointer events. Unlike dictation in a field, the microphone never waits for recognition: the audio is
 * kept, so a slow or failed engine can read it again and nothing that was said is lost.
 */
export class CaptureRecordingStore extends Store<{
  speech: Pick<DictationStore["props"], "client" | "microphone" | "postProcess">;
  dictation(): DictationStore;
}> {
  phase: CaptureRecordingPhase = "idle";
  /** Recording time when the current or last take was last looked at. */
  elapsedMs = 0;
  level = 0;
  error: string | undefined;
  /** Recognition gave up. The audio is still here and `retry` reads it again. */
  recognitionError: string | undefined;
  /** The recording is over and its last words are on their way. */
  recognizing = false;
  private takes: readonly Take[] = [];
  /** What was said in each take. */
  private speech: readonly Speech[] = [];
  /** `performance.now()` at 0:00. Reset on Resume or Record more to exclude the break. */
  private origin = 0;
  private session: MicrophoneSession | undefined;
  private opening: AbortController | undefined;
  private recognition: Recognition | undefined;
  private restarted = false;
  private pumping: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(props: CaptureRecordingStore["props"]) {
    super(props);
    this.effect(() => () => {
      clearInterval(this.timer);
      this.opening?.abort();
      this.session?.stop();
      this.endRound();
    });
  }

  get unavailable() {
    return speechUnavailable(this.props.dictation().state);
  }
  get active() {
    return this.phase === "starting" || this.phase === "recording" || this.paused;
  }
  get paused() {
    return this.phase === "paused";
  }
  get used() {
    return this.phase !== "idle";
  }
  get words(): readonly SpokenWord[] {
    return this.speech.flatMap(({ words }) => words);
  }
  get untimed() {
    return this.speech
      .map(({ untimed }) => untimed)
      .filter(Boolean)
      .join("\n");
  }
  get hasSpeech() {
    return this.words.length > 0 || this.untimed !== "";
  }
  /** The recording's clock for a pointer event's time stamp. */
  timeOf(timestamp: number) {
    return this.paused ? this.elapsedMs : Math.max(0, timestamp - this.origin);
  }

  async start() {
    if (this.active) return;
    this.error = undefined;
    if (this.unavailable) {
      this.error = this.unavailable;
      return;
    }
    const dictation = this.props.dictation();
    dictation.pauseCapture("capture-recording");
    dictation.claimCapture();
    this.recognitionError = undefined;
    this.restarted = false;
    const take: Take = {
      id: crypto.randomUUID(),
      index: this.takes.length,
      chunks: [],
      clock: new AudioClock(),
      samples: 0,
      sent: 0,
      heard: 0,
      closed: false,
      finished: false,
    };
    this.takes = [...this.takes, take];
    this.speech = [...this.speech, { words: [], untimed: "" }];
    void this.pump();
    await this.openMicrophone(take);
  }

  pause() {
    if (!this.active || this.paused) return;
    this.freeze();
    this.phase = "paused";
    // Release the device immediately. Keep the take and its recognition round open.
    this.opening?.abort();
    this.session?.stop();
    this.session = undefined;
  }

  async resume() {
    if (!this.paused) return;
    this.error = undefined;
    await this.openMicrophone(this.takes.at(-1)!);
  }

  private async openMicrophone(take: Take) {
    const previous = this.phase;
    const opening = new AbortController();
    this.opening = opening;
    this.origin = performance.now() - this.elapsedMs;
    this.phase = "starting";
    this.timer = setInterval(() => this.tick(), 200);
    try {
      const session = await this.props.speech.microphone.open(
        (samples) => {
          // A late callback from before Pause must not enter the resumed take.
          if (!opening.signal.aborted) this.hear(take, samples);
        },
        opening.signal,
        this.props.dictation().deviceId,
        () => {
          if (!opening.signal.aborted)
            void this.stop("The microphone was disconnected, so the recording stopped.");
        },
      );
      if (opening.signal.aborted) session.stop();
      else this.session = session;
    } catch (error) {
      if (opening.signal.aborted || this.signal.aborted) return;
      if (previous === "paused") this.freeze();
      else {
        clearInterval(this.timer);
        this.takes = this.takes.slice(0, -1);
        this.speech = this.speech.slice(0, -1);
      }
      this.phase = previous;
      this.error = `The microphone could not start. ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private hear(take: Take, samples: Float32Array) {
    if (take.closed) return;
    if (this.phase === "starting") this.phase = "recording";
    take.clock.add(samples.length, this.timeOf(performance.now()));
    take.chunks.push(samples);
    take.samples += samples.length;
    let energy = 0;
    for (const sample of samples) energy += Number.isFinite(sample) ? sample * sample : 0;
    this.peak = Math.max(this.peak, Math.sqrt(energy / samples.length) * 8);
    if (take.samples - take.sent >= BATCH_SAMPLES) void this.pump();
  }
  private peak = 0;
  private tick() {
    this.elapsedMs = this.timeOf(performance.now());
    this.level = Math.min(1, Math.max(this.peak, this.level * 0.5));
    this.peak = 0;
    if (this.elapsedMs >= MAXIMUM_RECORDING_MS)
      void this.stop("The recording stopped after 10 minutes. Record again to go on.");
  }

  private freeze() {
    clearInterval(this.timer);
    this.elapsedMs = this.timeOf(performance.now());
    this.level = 0;
    this.peak = 0;
  }

  /** Closes the microphone. The words of the last second still arrive; see `settled`. */
  stop(reason?: string): Promise<void> {
    if (!this.active) return this.settled();
    this.freeze();
    this.phase = "stopped";
    this.error = reason;
    const take = this.takes.at(-1)!;
    const session = this.session;
    this.session = undefined;
    if (!session) this.opening?.abort();
    this.recognizing = !this.interrupted;
    this.closing = (async () => {
      // A microphone that no longer answers must not keep the words from being recognized.
      const deadline = setTimeout(() => session?.stop(), CLOSE_TIMEOUT_MS);
      try {
        await session?.finish();
      } catch {
        session?.stop();
      } finally {
        clearTimeout(deadline);
      }
      take.closed = true;
      // The engine may have failed long ago, for example while the model still loaded.
      if (this.recognitionError !== undefined && !this.interrupted) this.retry();
      else void this.pump();
    })();
    return this.settled();
  }
  /** Resolves once every word is there, or recognition gave up. */
  async settled() {
    await this.closing;
    while (this.pumping) await this.pumping;
  }

  private interrupted = false;
  /** Something else needs the one engine. It would mix both, so wait for the user. */
  yieldEngine(taker = "Another Cake window") {
    if (!this.active && !this.pumping) return;
    this.interrupted = true;
    this.recognition = undefined;
    this.recognitionError = `${taker} started listening.`;
    if (this.active) void this.stop(`${taker} started listening, so this one stopped.`);
  }

  retry() {
    if (this.active) return;
    if (this.interrupted) this.props.dictation().claimCapture();
    this.interrupted = false;
    this.recognitionError = undefined;
    this.restarted = false;
    if (this.next) this.readAgain(this.next);
    void this.pump();
  }
  private readAgain(take: Take) {
    take.id = crypto.randomUUID();
    take.sent = 0;
    this.endRound();
    this.recognition = undefined;
  }

  private get next() {
    return this.takes.find((take) => !take.finished);
  }
  private get due() {
    const take = this.next;
    return (
      this.recognitionError === undefined &&
      !this.signal.aborted &&
      take !== undefined &&
      (take.closed || take.samples - take.sent >= BATCH_SAMPLES)
    );
  }
  private pump() {
    this.pumping ??= this.recognize().finally(() => {
      this.pumping = undefined;
      this.recognizing = false;
      // Audio or Stop may have come after the last look.
      if (this.due) void this.pump();
    });
    return this.pumping;
  }
  private async recognize() {
    while (!this.signal.aborted && this.recognitionError === undefined) {
      const take = this.next;
      if (!take) return;
      this.recognizing = take.closed;
      const { id } = take;
      try {
        // Starting a recording also loads the model, long before there is enough audio.
        const recognition = (this.recognition ??= await this.props
          .dictation()
          .prepareRecognition(this.signal));
        if (!this.due) return;
        if (take.samples) {
          const pcm = cut(take, MAXIMUM_BATCH_SAMPLES);
          const final = take.closed && take.sent + pcm.length === take.samples;
          const { text, words } = await this.props.speech.client.transcribeWords(
            { ...recognition, utteranceId: id, pcm: encodePcm([pcm]), final },
            { signal: this.signal },
          );
          if (take.id !== id || this.interrupted) continue;
          take.sent += pcm.length;
          if (take.sent >= take.heard) {
            take.heard = take.sent;
            this.setSpeech(take, {
              untimed: words ? "" : text.trim(),
              words: (words ?? []).map((word) => ({
                text: word.text,
                startMs: take.clock.timeAt(word.startMs),
                endMs: take.clock.timeAt(word.endMs),
              })),
            });
          }
          if (!final) continue;
          this.endRound();
          await this.clean(take);
        }
        take.finished = true;
        take.chunks.length = 0;
      } catch (error) {
        if (this.signal.aborted || this.interrupted) return;
        if (!this.restarted && recoverableCapture.has(recoveryCode(error))) {
          this.restarted = true;
          this.readAgain(take);
          continue;
        }
        this.recognition = undefined;
        this.recognitionError = error instanceof Error ? error.message : String(error);
      }
    }
  }
  private setSpeech(take: Take, speech: Speech) {
    this.speech = this.speech.map((current, index) => (index === take.index ? speech : current));
  }
  /** Optional clean-up of the recognized words. It must never lose what was said. */
  private async clean(take: Take) {
    if (this.props.dictation().textProcessingMode !== "utility") return;
    const { words, untimed } = this.speech[take.index]!;
    const text = untimed || words.map((word) => word.text).join(" ");
    if (!text) return;
    try {
      const cleaned = (await this.props.speech.postProcess(text, { signal: this.signal })).trim();
      if (!cleaned) return;
      this.setSpeech(
        take,
        untimed ? { words, untimed: cleaned } : { words: retimeWords(words, cleaned), untimed },
      );
    } catch {
      // Keep the words as they were recognized.
    }
  }
  private endRound() {
    const speakerRoundId = this.recognition?.speakerRoundId;
    if (!speakerRoundId) return;
    this.recognition = undefined;
    void this.props.speech.client.endRound({ speakerRoundId }).catch(() => undefined);
  }
}

/** The next unread samples of a take, at most `limit` of them. */
function cut(take: Pick<Take, "chunks" | "samples" | "sent">, limit: number) {
  const result = new Float32Array(Math.min(limit, take.samples - take.sent));
  let start = 0;
  for (const chunk of take.chunks) {
    const from = Math.max(0, take.sent - start);
    const to = Math.min(chunk.length, take.sent + result.length - start);
    if (from < to) result.set(chunk.subarray(from, to), start + from - take.sent);
    start += chunk.length;
    if (start >= take.sent + result.length) break;
  }
  return result;
}
