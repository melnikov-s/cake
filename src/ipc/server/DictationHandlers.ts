import { Effect, Option, Stream } from "effect";
import { DictationError } from "../../contracts/dictation/dictation-data";
import { Dictation } from "../../services/dictation/Dictation";
import { DictationRpc } from "../protocol/DictationRpc";
import { RendererDocumentLifetime } from "../protocol/RendererConnectionMiddleware";

const withConsent = Effect.fn("Dictation.withConsent")(function* <A>(
  operation: Effect.Effect<A, DictationError, Dictation>,
) {
  const document = Option.getOrUndefined(yield* Effect.serviceOption(RendererDocumentLifetime));
  if (!document) return yield* operation;
  const stopped = new DictationError({ code: "stopped", message: "Dictation stopped" });
  if (document.aborted) return yield* stopped;
  // Navigating or crashing can lose the renderer before it sends an RPC interrupt.
  const abandoned = Effect.callback<never, DictationError>((resume) => {
    const abort = () => resume(Effect.fail(stopped));
    if (document.aborted) abort();
    else document.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => document.removeEventListener("abort", abort));
  });
  return yield* Effect.raceFirst(operation, abandoned);
});

export const dictationHandlers = DictationRpc.of({
  "dictation.listVocabulary": (input) =>
    Effect.flatMap(Dictation, (service) => service.listVocabulary(input)),
  "dictation.changeVocabulary": (input) =>
    Effect.flatMap(Dictation, (service) => service.changeVocabulary(input)),
  "dictation.installVocabulary": () =>
    Effect.flatMap(Dictation, (service) => service.installVocabulary()),
  "dictation.observeState": () =>
    Stream.unwrap(Effect.map(Dictation, (service) => service.observeState())),
  "dictation.install": () => Effect.flatMap(Dictation, (service) => service.install()),
  "dictation.setModelPath": ({ path }) =>
    Effect.flatMap(Dictation, (service) => service.setModelPath(path)),
  "dictation.remove": () => Effect.flatMap(Dictation, (service) => service.remove()),
  "dictation.prepare": () => Effect.flatMap(Dictation, (service) => service.prepare()),
  "dictation.listVoices": () => Effect.flatMap(Dictation, (service) => service.listVoices()),
  "dictation.selectVoices": ({ selection }) =>
    Effect.flatMap(Dictation, (service) => service.selectVoices(selection)),
  "dictation.renameVoice": (voice) =>
    Effect.flatMap(Dictation, (service) => service.renameVoice(voice)),
  "dictation.deleteVoice": ({ id, selection }) =>
    Effect.flatMap(Dictation, (service) => service.deleteVoice(id, selection)),
  "dictation.enrollVoice": (input) =>
    withConsent(Effect.flatMap(Dictation, (service) => service.enrollVoice(input))),
  "dictation.prepareSpeaker": ({ voiceIds }) =>
    withConsent(Effect.flatMap(Dictation, (service) => service.prepareSpeaker(voiceIds))),
  "dictation.release": () => Effect.flatMap(Dictation, (service) => service.release()),
  "dictation.claim": ({ owner }) => Effect.flatMap(Dictation, (service) => service.claim(owner)),
  "dictation.setMuted": ({ muted }) =>
    Effect.flatMap(Dictation, (service) => service.setMuted(muted)),
  // Renderer startup breadcrumbs belong in the desktop log beside the engine's own lines.
  "dictation.trace": (trace) =>
    trace.step === "failed"
      ? Effect.logWarning("Dictation step", trace)
      : Effect.logInfo("Dictation step", trace),
  "dictation.detectSpeech": (audio) =>
    Effect.flatMap(Dictation, (service) => service.detectSpeech(audio)),
  "dictation.detectVoices": (audio) =>
    Effect.flatMap(Dictation, (service) => service.detectVoices(audio)),
  "dictation.endRound": ({ speakerRoundId }) =>
    Effect.flatMap(Dictation, (service) => service.endRound(speakerRoundId)),
  "dictation.transcribe": Effect.fn("Rpc.dictation.transcribe")(function* (audio) {
    const service = yield* Dictation;
    const document = yield* Effect.serviceOption(RendererDocumentLifetime);
    return yield* service.transcribe(audio, Option.getOrUndefined(document));
  }),
  "dictation.transcribeWords": Effect.fn("Rpc.dictation.transcribeWords")(function* (audio) {
    const service = yield* Dictation;
    const document = yield* Effect.serviceOption(RendererDocumentLifetime);
    return yield* service.transcribeWords(audio, Option.getOrUndefined(document));
  }),
});
