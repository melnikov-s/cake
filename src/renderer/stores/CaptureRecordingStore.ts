import { Store } from "r-state-tree";
import { AudioClock } from "../dictation/audio-clock";
import { recoverableCapture, recoveryCode } from "../dictation/capture-recovery";
import type {
  CapturedTake,
  CaptureMicrophone,
  SpeechCapture,
  SpeechCaptureSource,
} from "../dictation/speech-capture-source";
import { retimeWords } from "../screen-capture/capture-narration";
import type { SpokenWord } from "../../contracts/dictation/dictation-data";

/** One stretch between Record and Stop. Its sound is kept until it is recognized. */
interface Take {
  readonly index: number;
  readonly sound: CapturedTake;
  readonly clock: AudioClock;
  closed: boolean;
  finished: boolean;
}
interface Speech {
  readonly words: readonly SpokenWord[];
  /** Text for which the engine gave no word times. */
  readonly untimed: string;
}

export type CaptureRecordingPhase = "idle" | "starting" | "recording" | "paused" | "stopped";

const CLOSE_TIMEOUT_MS = 2_000;
const MAXIMUM_RECORDING_MS = 10 * 60_000;
const TICK_MS = 200;
/** A page that did not run for this long was put aside, for example behind another app. */
const ASLEEP_MS = 1_000;

/**
 * Records speech for one screenshot or widget and tells when each word was spoken, on the same clock
 * as pointer events. Unlike dictation in a field, the microphone never waits for recognition: the audio is
 * kept, so a slow or failed engine can read it again and nothing that was said is lost. The source
 * knows how this window hears the user, and nothing here depends on it.
 */
export class CaptureRecordingStore extends Store<{
  source: SpeechCaptureSource;
  /** Something outside Cake took the microphone, so the recording paused by itself. */
  onInterrupted?(message: string): void;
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
  private readonly capture: SpeechCapture;
  private session: CaptureMicrophone | undefined;
  /** A paused microphone whose last sound still arrives. */
  private releasing: Promise<void> | undefined;
  private opening: AbortController | undefined;
  private restarted = false;
  private pumping: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(props: CaptureRecordingStore["props"]) {
    super(props);
    this.capture = this.props.source.create(this.signal);
    this.effect(() => () => {
      clearInterval(this.timer);
      this.opening?.abort();
      void this.session?.stop();
      this.capture.end();
    });
  }

  get unavailable() {
    return this.props.source.unavailable;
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
    this.capture.claim();
    this.recognitionError = undefined;
    this.restarted = false;
    const take: Take = {
      index: this.takes.length,
      sound: this.capture.take(),
      clock: new AudioClock(),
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
    this.releasing = this.session?.stop();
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
    const origin = performance.now() - this.elapsedMs;
    this.origin = origin;
    this.phase = "starting";
    this.lookedAt = performance.now();
    this.asleepMs = 0;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    try {
      // Without a wait, the browser still sees the user's action.
      if (this.releasing) await this.releasing;
      const session = await take.sound.open(
        {
          heard: (samples, arrival) => {
            if (take.closed) return;
            // The rest from before a sleep can arrive after it.
            if (arrival > this.lookedAt) {
              this.lookedAt = arrival;
              this.asleepMs = 0;
            }
            if (this.phase === "starting" && !opening.signal.aborted) this.phase = "recording";
            // The last sound before a pause arrives after it, on the clock from before.
            take.clock.add(samples, Math.max(0, arrival - origin));
            if (this.due) void this.pump();
          },
          level: (level) => {
            if (!opening.signal.aborted) this.peak = Math.max(this.peak, level);
          },
          ended: (message) => {
            if (!opening.signal.aborted) void this.stop(message);
          },
          interrupted: (message) => {
            if (!opening.signal.aborted) this.interrupt(message);
          },
        },
        opening.signal,
      );
      if (opening.signal.aborted) void session.stop();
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
      this.error = error instanceof Error ? error.message : String(error);
    }
  }

  private interrupt(message: string) {
    this.look();
    // While the page was asleep nobody spoke or drew, so that time is a break.
    const { asleepMs } = this;
    this.pause();
    this.elapsedMs = Math.max(0, this.elapsedMs - asleepMs);
    this.error = message;
    this.props.onInterrupted?.(message);
  }

  private peak = 0;
  private lookedAt = 0;
  /** How long the page did not run since it last heard something. */
  private asleepMs = 0;
  private look() {
    const now = performance.now();
    if (now - this.lookedAt > ASLEEP_MS) this.asleepMs += now - this.lookedAt;
    this.lookedAt = now;
  }
  private tick() {
    this.look();
    this.elapsedMs = this.timeOf(performance.now());
    this.level = Math.min(1, Math.max(this.peak, this.level * 0.5));
    this.peak = 0;
    if (this.elapsedMs - this.asleepMs >= MAXIMUM_RECORDING_MS)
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
    this.recognizing = !this.displaced;
    this.closing = (async () => {
      // A microphone that no longer answers must not keep the words from being recognized.
      const deadline = setTimeout(() => void session?.stop(), CLOSE_TIMEOUT_MS);
      try {
        await Promise.all([this.releasing, session?.finish()]);
      } catch {
        void session?.stop();
      } finally {
        clearTimeout(deadline);
      }
      take.closed = true;
      // The engine may have failed long ago, for example while the model still loaded.
      if (this.recognitionError !== undefined && !this.displaced) this.retry();
      else void this.pump();
    })();
    return this.settled();
  }
  /** Resolves once every word is there, or recognition gave up. */
  async settled() {
    await this.closing;
    while (this.pumping) await this.pumping;
  }

  private displaced = false;
  /** Something else in Cake listens now. One engine for both would mix them, so wait for the user. */
  yieldEngine(taker = "Another Cake window") {
    const stopped = `${taker} started listening, so this one stopped.`;
    if (!this.capture.sharesEngine) {
      if (this.active) void this.stop(stopped);
      return;
    }
    if (!this.active && !this.pumping) return;
    this.displaced = true;
    this.recognitionError = `${taker} started listening.`;
    if (this.active) void this.stop(stopped);
  }

  retry() {
    if (this.active) return;
    if (this.displaced) this.capture.claim();
    this.displaced = false;
    this.recognitionError = undefined;
    this.restarted = false;
    this.next?.sound.rewind();
    void this.pump();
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
      take.sound.due(take.closed)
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
      try {
        // Starting a recording also loads the model, long before there is enough audio.
        await this.capture.prepare();
        if (!this.due) return;
        const { transcript, final } = await take.sound.read(take.closed);
        if (this.signal.aborted || this.displaced) return;
        if (transcript) {
          const { text, words } = transcript;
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
        await this.clean(take);
        take.finished = true;
        take.sound.release();
      } catch (error) {
        if (this.signal.aborted || this.displaced) return;
        if (!this.restarted && recoverableCapture.has(recoveryCode(error))) {
          this.restarted = true;
          take.sound.rewind();
          continue;
        }
        this.recognitionError = error instanceof Error ? error.message : String(error);
      }
    }
  }
  private setSpeech(take: Take, speech: Speech) {
    this.speech = this.speech.map((current, index) => (index === take.index ? speech : current));
  }
  /** Optional clean-up of the recognized words. It must never lose what was said. */
  private async clean(take: Take) {
    const { words, untimed } = this.speech[take.index]!;
    const text = untimed || words.map((word) => word.text).join(" ");
    if (!text) return;
    try {
      const cleaned = (await this.capture.clean(text))?.trim();
      if (!cleaned) return;
      this.setSpeech(
        take,
        untimed ? { words, untimed: cleaned } : { words: retimeWords(words, cleaned), untimed },
      );
    } catch {
      // Keep the words as they were recognized.
    }
  }
}
