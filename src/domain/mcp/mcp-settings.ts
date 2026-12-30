import { Effect } from "effect";
import {
  McpSettingsError,
  type McpScope,
  type McpSettingsRead,
  type McpSettingsMutation,
} from "../../contracts/pi/mcp-settings-data";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { McpSettings } from "../../services/pi/McpSettings";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";

const authorize = Effect.fn("McpSettings.authorize")(function* (scope: McpScope) {
  if (!scope.projectPath) return;
  if (!(yield* (yield* ProjectAccess).isAllowed(scope.projectPath)))
    return yield* new McpSettingsError({
      message: "Open this Project before editing its MCP configuration.",
    });
});
export const loadMcpSettings = Effect.fn("McpSettings.loadAuthorized")(function* (
  scope: McpSettingsRead,
) {
  yield* authorize(scope);
  return yield* (yield* McpSettings).load(scope);
});
export const mutateMcpSettings = Effect.fn("McpSettings.mutateAuthorized")(function* (
  input: McpSettingsMutation,
) {
  yield* authorize(input);
  const value = yield* (yield* McpSettings).mutate(input);
  const sessions = yield* CakeSessionRuntimes;
  yield* (
    input.projectPath ? sessions.reloadWorkingDirectory(input.projectPath) : sessions.reloadAll()
  ).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Pi reload failed after saving MCP settings", cause),
    ),
    Effect.mapError(
      () =>
        new McpSettingsError({
          message:
            "Configuration was saved, but Pi reload failed. Refresh settings and use Reload Pi to retry.",
        }),
    ),
  );
  return value;
});
