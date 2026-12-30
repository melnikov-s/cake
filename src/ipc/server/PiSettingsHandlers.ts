import { Effect } from "effect";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { PiSettings } from "../../services/pi/PiSettings";
import { PiSettingsError } from "../../contracts/pi/pi-settings-errors";
import * as piSettings from "../../domain/application/piSettings";
import { PiSettingsRpc } from "../protocol/PiSettingsRpc";

const reloadSessions = (operation: string) =>
  Effect.flatMap(CakeSessionRuntimes, (sessions) => sessions.reloadAll()).pipe(
    Effect.mapError((error) => new PiSettingsError({ operation, message: error.message })),
  );

export const piSettingsHandlers = PiSettingsRpc.of({
  "piSettings.extensions": () => Effect.flatMap(PiSettings, (settings) => settings.extensions()),
  "piSettings.setExtensionEnabled": Effect.fn("Rpc.piSettings.setExtensionEnabled")(
    function* (toggle) {
      const settings = yield* PiSettings;
      const value = yield* settings.setExtensionEnabled(toggle);
      yield* reloadSessions("setExtensionEnabled");
      return value;
    },
  ),
  "piSettings.get": () => Effect.flatMap(PiSettings, (settings) => settings.load()),
  "piSettings.update": ({ update }) => piSettings.update(update),
  "piSettings.reload": () => piSettings.reload(),
});
