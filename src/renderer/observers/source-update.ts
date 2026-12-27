import type { Runtime } from "../runtime";
import type { RootStore } from "../stores/RootStore";

/** `onNewBuild`: this window outlived the Cake that served it, and another build answers now. */
export const observeSourceUpdate = (runtime: Runtime, root: RootStore, onNewBuild?: () => void) => {
  let firstBuild: string | undefined;
  return runtime.observe(
    (client) => client.application.observeSourceUpdate(),
    (update) => {
      firstBuild ??= update.buildId;
      if (onNewBuild && update.buildId !== firstBuild) return onNewBuild();
      root.sourceUpdateStore.apply(update);
    },
    {
      reportFailure: (error) =>
        root.toastStore.show({
          tone: "warning",
          title: "Cake can't look for updates",
          message: error instanceof Error ? error.message : String(error),
        }),
    },
  );
};
