import { Effect, Option, Stream } from "effect";
import {
  chosenVoiceProblem,
  SpeechOutputError,
  type SpeechOutputSettings,
} from "../../contracts/speech/speech-output-data";
import type { SpeakInput, VoiceModeState } from "../../contracts/speech/voice-mode-data";
import { LocalSpeech } from "../../services/speech/LocalSpeech";
import { SpeechVoices } from "../../services/speech/SpeechVoices";
import { VoiceMode } from "../../services/voice-mode/VoiceMode";
import * as speechOutput from "./speech-output";

const noVoice = "This Cake can't speak. Open the Cake app on a Mac to use voice mode.";

/** The page cannot change any of this, so it says where to. */
const voiceProblem = ({ localModel, voices }: SpeechOutputSettings) => {
  const chosen = chosenVoiceProblem(voices);
  if (chosen) return `${chosen} Do this in Cake on your Mac.`;
  if (voices.selected !== null) return undefined;
  if (!localModel.model)
    return "Voice mode needs Cake on a Mac with Apple silicon and macOS 14 or later.";
  if (!localModel.engineAvailable)
    return "This copy of Cake has no voice. Install the full version of Cake on your Mac.";
  return localModel.model.installed
    ? undefined
    : "Your Mac has no voice yet. In Cake on your Mac, open Settings → Voice & Dictation and download it.";
};

/** Only a desktop host has voices. A standalone server has none, and says so. */
const voices = Effect.gen(function* () {
  const local = yield* Effect.serviceOption(LocalSpeech);
  const other = yield* Effect.serviceOption(SpeechVoices);
  return Option.all({ local, other });
});

export const observe = () =>
  Stream.unwrap(
    Effect.gen(function* () {
      const service = yield* VoiceMode;
      const available = yield* voices;
      const speech: Stream.Stream<SpeechOutputSettings | undefined> = Option.isSome(available)
        ? speechOutput
            .observeSettings()
            .pipe(
              Stream.provideService(LocalSpeech, available.value.local),
              Stream.provideService(SpeechVoices, available.value.other),
            )
        : Stream.succeed(undefined);
      return Stream.zipLatestWith(
        Stream.zipLatest(service.observeAvailability(), speech),
        service.observeSettings(),
        ([hearing, voice], settings): VoiceModeState => {
          const problem = hearing.problem ?? (voice ? voiceProblem(voice) : noVoice);
          return {
            ...(problem ? { problem } : null),
            ...(settings ? { settings } : null),
            ...(voice ? { speech: voice } : null),
          };
        },
      );
    }),
  );

export const speak = ({ id, text, from }: SpeakInput) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const service = yield* VoiceMode;
      const available = yield* voices;
      if (Option.isNone(available))
        return yield* new SpeechOutputError({ kind: "not-configured", message: noVoice });
      return service.speak(
        { id, from },
        speechOutput
          .synthesize({ text })
          .pipe(
            Stream.provideService(LocalSpeech, available.value.local),
            Stream.provideService(SpeechVoices, available.value.other),
          ),
      );
    }),
  );
