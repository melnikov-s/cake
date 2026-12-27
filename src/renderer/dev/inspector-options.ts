import type { InspectorOptions } from "r-state-tree/devtools";

/** No application control or eager child reads. */
export const inspectorOptions: InspectorOptions = {
  controls: false,
  // The link that adds a device holds its code. No agent may get one.
  redact: (path) => path.at(-2) === "adding" && path.at(-1) === "setup",
  activity:
    import.meta.env.VITE_CAKE_RST_ACTIVITY === "1"
      ? { maxEntries: 200, redactValues: () => true }
      : false,
};
