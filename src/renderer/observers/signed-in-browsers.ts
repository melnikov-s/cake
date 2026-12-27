import { effect } from "r-state-tree";
import type { Runtime } from "../runtime";
import type { SettingsStore } from "../stores/SettingsStore";

/** Only while its settings page is open. No other page needs these accounts. */
export function observeSignedInBrowsers(runtime: Runtime, settings: SettingsStore) {
  return effect(() => {
    if (!settings.showsSignedInBrowsers) return;
    return runtime.observe(
      (client) => client.signedInBrowsers.observe(),
      (state) => settings.signedInBrowsers.apply(state),
      {
        reportFailure: (error) => {
          settings.signedInBrowsers.error = error instanceof Error ? error.message : String(error);
        },
      },
    );
  });
}
