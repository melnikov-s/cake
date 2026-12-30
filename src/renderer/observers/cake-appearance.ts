import type { Runtime } from "../runtime";
import type { RootStore } from "../stores/RootStore";

/** Cake's own appearance. Its windows show it, and other devices follow it. */
export const observeCakeAppearance = (runtime: Runtime, root: RootStore) =>
  runtime.observe(
    (client) => client.application.observeAppearance(),
    (value) => root.settingsStore.appearance.applyCakeAppearance(value),
    {
      reportFailure: (error) =>
        root.projectWorkbenchStore.setError(error, "Appearance observation"),
    },
  );
