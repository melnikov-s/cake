import type { TimedTranscript } from "../../contracts/dictation/dictation-data";

export interface CaptureEvents {
  /** 16 kHz sound became part of the take. `arrival` is when its last sample reached the page. */
  heard(samples: number, arrival: number): void;
  /** Loudness from 0 to 1. */
  level(level: number): void;
  /** The microphone is gone. */
  ended(message: string): void;
  /** Something outside Cake took the microphone. Everything heard before has arrived. */
  interrupted(message: string): void;
}
export interface CaptureMicrophone {
  /** Closes the microphone after everything it heard arrived. */
  finish(): Promise<void>;
  /** Lets go of the microphone at once. Resolves when no more sound arrives. */
  stop(): Promise<void>;
}
/** The sound of one stretch between Record and Stop, kept until its words are known. */
export interface CapturedTake {
  /** Call it directly from the user's action: browsers may open a microphone only then. */
  open(events: CaptureEvents, signal: AbortSignal): Promise<CaptureMicrophone>;
  /** `closed`: no more sound is added. */
  due(closed: boolean): boolean;
  /** Recognizes more of the sound. A transcript has the words of the whole take so far. */
  read(closed: boolean): Promise<{
    readonly transcript?: TimedTranscript;
    readonly final: boolean;
  }>;
  /** Starts to recognize from the beginning again. */
  rewind(): void;
  /** Every word is known, so the sound can go. */
  release(): void;
}
/** The way of one recording from the microphone to words. */
export interface SpeechCapture {
  /** Another listener in Cake uses the same engine, so losing the microphone also stops reading. */
  readonly sharesEngine: boolean;
  /** Whatever else listens stops. */
  claim(): void;
  /** Resolves when sound can be recognized. */
  prepare(): Promise<void>;
  take(): CapturedTake;
  /** Optional clean-up of recognized text, if the user chose it. */
  clean(text: string): Promise<string | undefined>;
  /** The recording is over. Whatever it still holds goes. */
  end(): void;
}
/** How recordings in this window hear the user. Whoever records does not know which way it is. */
export interface SpeechCaptureSource {
  /** Why nothing can be recorded, before anyone talks. */
  readonly unavailable: string | undefined;
  create(signal: AbortSignal): SpeechCapture;
}
