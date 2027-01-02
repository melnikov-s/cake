import type {
  VocabularyChange,
  VocabularyEntry,
  VocabularyListInput,
  VocabularyPage,
} from "../../contracts/dictation/vocabulary";
import { Context, type Effect, type Stream } from "effect";
import type {
  DictationAudio,
  DictationError,
  DictationState,
  DictationVoiceList,
  VoiceEnrollment,
  VoiceEdit,
  SpeechDetectionAudio,
  VoiceDetection,
  VoiceDetectionAudio,
  TimedTranscript,
} from "../../contracts/dictation/dictation-data";

/** What another speech process needs to recognize speech like Dictation does. */
export interface SpeechEngine {
  readonly helperPath: string;
  readonly modelPath: string;
  readonly vocabularyPath: string;
  readonly vocabulary: readonly VocabularyEntry[];
}

/** Main-owned installation and one warm local inference process. Audio is ephemeral. */
export class Dictation extends Context.Service<
  Dictation,
  {
    readonly observeState: () => Stream.Stream<DictationState>;
    /** Fails when this Mac cannot recognize speech. Starts nothing. */
    readonly engine: () => Effect.Effect<SpeechEngine, DictationError>;
    /**
     * The samples of the voices that the user allowed, or null for everyone. Fails when they cannot
     * be read or none is allowed. The same array comes back until something changes.
     */
    readonly allowedVoices: () => Effect.Effect<
      readonly (readonly number[])[] | null,
      DictationError
    >;
    readonly listVocabulary: (
      input: typeof VocabularyListInput.Type,
    ) => Effect.Effect<typeof VocabularyPage.Type, DictationError>;
    readonly changeVocabulary: (
      change: VocabularyChange,
    ) => Effect.Effect<{ revision: number }, DictationError>;
    readonly installVocabulary: () => Effect.Effect<void, DictationError>;
    /** One capture across windows: records `owner` as the latest capturing window. */
    readonly claim: (owner: string) => Effect.Effect<{ claim: number }>;
    readonly setMuted: (muted: boolean) => Effect.Effect<void>;
    readonly install: () => Effect.Effect<void, DictationError>;
    readonly setModelPath: (path: string) => Effect.Effect<void, DictationError>;
    readonly remove: () => Effect.Effect<void, DictationError>;
    readonly prepare: () => Effect.Effect<void, DictationError>;
    readonly listVoices: () => Effect.Effect<DictationVoiceList, DictationError>;
    readonly enrollVoice: (
      input: VoiceEnrollment,
    ) => Effect.Effect<DictationVoiceList, DictationError>;
    readonly renameVoice: (voice: VoiceEdit) => Effect.Effect<DictationVoiceList, DictationError>;
    readonly selectVoices: (
      selection: readonly string[] | null,
    ) => Effect.Effect<DictationVoiceList, DictationError>;
    readonly deleteVoice: (
      id: string,
      selection: readonly string[] | null,
    ) => Effect.Effect<DictationVoiceList, DictationError>;
    readonly prepareSpeaker: (
      voiceIds: readonly string[],
    ) => Effect.Effect<{ reused: boolean }, DictationError>;
    readonly release: () => Effect.Effect<void, DictationError>;
    readonly endRound: (id: string) => Effect.Effect<void, DictationError>;
    readonly transcribe: (
      audio: DictationAudio,
      document?: AbortSignal,
    ) => Effect.Effect<string, DictationError>;
    /** The same recognition, with the moment each word was spoken. */
    readonly transcribeWords: (
      audio: DictationAudio,
      document?: AbortSignal,
    ) => Effect.Effect<TimedTranscript, DictationError>;
    readonly detectSpeech: (audio: SpeechDetectionAudio) => Effect.Effect<boolean, DictationError>;
    /** Speech of these voices only, which `prepareSpeaker` must know. */
    readonly detectVoices: (
      audio: VoiceDetectionAudio,
    ) => Effect.Effect<VoiceDetection, DictationError>;
  }
>()("cake/services/dictation/Dictation") {}
