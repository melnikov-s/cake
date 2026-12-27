import { Effect, Stream } from "effect";
import { RecordedDictation } from "../../services/dictation/RecordedDictation";
import { RecordedDictationRpc } from "../protocol/RecordedDictationRpc";

export const recordedDictationHandlers = RecordedDictationRpc.of({
  "recordedDictation.observeAvailability": () =>
    Stream.unwrap(Effect.map(RecordedDictation, (service) => service.observeAvailability())),
  "recordedDictation.append": (input) =>
    Effect.flatMap(RecordedDictation, (service) => service.append(input)),
  "recordedDictation.finish": (input) =>
    Effect.flatMap(RecordedDictation, (service) => service.finish(input)),
  "recordedDictation.close": (input) =>
    Effect.flatMap(RecordedDictation, (service) => service.close(input)),
});
