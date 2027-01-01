import { effect } from "r-state-tree";
import { speechInputControls } from "../../utils/speech-input-settings";
import type { Client } from "../client/Client";
import type { Runtime } from "../runtime";
import type { RemoteVoiceStore } from "../stores/RemoteVoiceStore";
import type { RootStore } from "../stores/RootStore";

/** Voice mode in the browser app follows what the user set in the desktop app. */
export const observeVoiceMode = (runtime: Pick<Runtime, "observe">, store: RemoteVoiceStore) =>
  runtime.observe(
    (client) => client.voiceMode.observe(),
    (state) => store.applyState(state),
    {
      reportFailure: () =>
        store.applyState({ problem: "Cake could not check whether your Mac can hear and speak." }),
    },
  );

/** Tells the settings of this desktop window, now and after each change. */
export const shareVoiceSettings = (client: Pick<Client, "voiceMode">, root: RootStore) =>
  effect(() => {
    const { values } = root.speechInputSettingsStore;
    void client.voiceMode
      .share({
        enabled: root.speechSettingsStore.enabled,
        tuning: Object.fromEntries(speechInputControls.map(({ key }) => [key, values[key]])),
        interruptions: values.interruptions,
        shortCommands: values.shortCommands,
        textProcessingMode: root.dictationStore.textProcessingMode,
      })
      .catch(() => undefined);
  });
