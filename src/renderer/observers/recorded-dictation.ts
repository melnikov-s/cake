import type { Runtime } from "../runtime";
import type { RecordedDictationStore } from "../stores/RecordedDictationStore";

export const observeRecordedDictation = (
  runtime: Pick<Runtime, "observe">,
  store: RecordedDictationStore,
) =>
  runtime.observe(
    (client) => client.recordedDictation.observeAvailability(),
    (availability) => store.applyAvailability(availability),
    {
      reportFailure: () =>
        store.applyAvailability({
          problem: "Cake could not check whether your Mac can transcribe.",
        }),
    },
  );
