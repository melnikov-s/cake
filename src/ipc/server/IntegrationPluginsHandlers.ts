import { Effect } from "effect";
import { IntegrationPluginError } from "../../contracts/integrations/plugins";
import { ClientConnections } from "../../services/clients/ClientConnections";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { IntegrationPlugins } from "../../services/integrations/plugins/IntegrationPlugins";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { IntegrationPluginsRpc } from "../protocol/IntegrationPluginsRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";

const change = Effect.fn("IntegrationPlugins.change")(function* (
  action: "install" | "remove",
  value: string,
) {
  const { connectionId } = yield* RendererConnection;
  const connections = yield* ClientConnections;
  if (connections.kind(connectionId) !== "desktop")
    return yield* new IntegrationPluginError({
      message: "Use Cake desktop to manage integrations.",
    });
  const requests = yield* RendererRequestCoordinator;
  const plugins = yield* IntegrationPlugins;
  const events = yield* ClientEvents;
  yield* plugins[action](
    value,
    (title, message) =>
      requests
        .requestUiForConnection(connectionId, "integration-plugins", {
          kind: "confirm",
          title,
          message,
          signal: connections.signal(connectionId),
        })
        .pipe(
          Effect.mapError((error) => new IntegrationPluginError({ message: error.message })),
          Effect.map((answer) => answer === "true"),
        ),
    () => events.broadcast({ type: "integration-plugins-changed" }),
  );
  return yield* plugins.list();
});

export const integrationPluginsHandlers = IntegrationPluginsRpc.of({
  "integrationPlugins.list": () => Effect.flatMap(IntegrationPlugins, (plugins) => plugins.list()),
  "integrationPlugins.install": ({ path }) => change("install", path),
  "integrationPlugins.remove": ({ id }) => change("remove", id),
});
