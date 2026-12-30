import { Effect } from "effect";
import { SettingsHelperError } from "../../contracts/application/settings-helper";
import * as settingsCatalog from "../../domain/application/settingsCatalog";
import * as settingsHelper from "../../domain/application/settingsHelper";
import { temporaryAgentRunner } from "../../services/pi/runtime/temporary-agent";
import { ProjectConfiguration } from "../../services/projects/ProjectConfiguration";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import { SettingsHelperRpc } from "../protocol/SettingsHelperRpc";

const helperError = Effect.mapError(
  (cause: { readonly message: string }) => new SettingsHelperError({ message: cause.message }),
);

export const settingsHelperHandlers = SettingsHelperRpc.of({
  "settingsHelper.settings": () => settingsCatalog.all().pipe(helperError),
  "settingsHelper.change": ({ writes }) => settingsCatalog.change(writes).pipe(helperError),
  "settingsHelper.ask": Effect.fn("Rpc.settingsHelper.ask")(function* (input) {
    const { connectionId } = yield* RendererConnection;
    const { agentDirectory } = yield* ProjectConfiguration;
    return yield* settingsHelper.ask(input, {
      connectionId,
      runAgent: temporaryAgentRunner({ cwd: agentDirectory, agentDir: agentDirectory }),
    });
  }),
  "settingsHelper.respond": Effect.fn("Rpc.settingsHelper.respond")(({ callId, result }) =>
    Effect.gen(function* () {
      const { connectionId } = yield* RendererConnection;
      yield* (yield* RendererRequestCoordinator).respondSettingsHelperCall(
        connectionId,
        callId,
        result,
      );
    }).pipe(helperError),
  ),
});
