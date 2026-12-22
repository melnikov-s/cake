import { Effect, Predicate } from "effect";
import {
  IntegrationPluginError,
  type SetIntegrationEnabled,
  type UpdateIntegration,
} from "../../contracts/integrations/plugins";
import type { SetIntegrationIcon } from "../../contracts/integrations/icons";
import { readProjectIconFile } from "../../domain/projects/projectIconFile";
import { ClientConnections } from "../../services/clients/ClientConnections";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { IntegrationPlugins } from "../../services/integrations/plugins/IntegrationPlugins";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { IntegrationPluginsRpc } from "../protocol/IntegrationPluginsRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";

type Action =
  | { readonly action: "install" | "remove"; readonly value: string }
  | { readonly action: "update"; readonly value: UpdateIntegration }
  | { readonly action: "setEnabled"; readonly value: SetIntegrationEnabled }
  | { readonly action: "setIcon"; readonly value: SetIntegrationIcon };

const change = Effect.fn("IntegrationPlugins.change")(function* (request: Action) {
  const { connectionId } = yield* RendererConnection;
  const connections = yield* ClientConnections;
  if (connections.kind(connectionId) !== "desktop")
    return yield* new IntegrationPluginError({
      message: "Use Cake desktop to manage integrations.",
    });
  const requests = yield* RendererRequestCoordinator;
  const plugins = yield* IntegrationPlugins;
  const events = yield* ClientEvents;
  const confirm = (title: string, message: string) =>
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
      );
  if (request.action === "setIcon") {
    const { id, icon } = request.value;
    const chosen = Predicate.hasProperty(icon, "path")
      ? yield* readProjectIconFile(icon.path).pipe(
          Effect.mapError((message) => new IntegrationPluginError({ message })),
        )
      : icon;
    yield* plugins.setIcon(id, chosen);
    events.broadcast({ type: "integration-plugins-changed", iconsOnly: true });
    return yield* plugins.list();
  }
  const changed = () => events.broadcast({ type: "integration-plugins-changed" });
  yield* request.action === "update"
    ? plugins.update(request.value, confirm, changed)
    : request.action === "setEnabled"
      ? plugins.setEnabled(request.value, confirm, changed)
      : plugins[request.action](request.value, confirm, changed);
  return yield* plugins.list();
});

export const integrationPluginsHandlers = IntegrationPluginsRpc.of({
  "integrationPlugins.list": () => Effect.flatMap(IntegrationPlugins, (plugins) => plugins.list()),
  "integrationPlugins.install": ({ path }) => change({ action: "install", value: path }),
  "integrationPlugins.update": (value) => change({ action: "update", value }),
  "integrationPlugins.remove": ({ id }) => change({ action: "remove", value: id }),
  "integrationPlugins.setEnabled": (value) => change({ action: "setEnabled", value }),
  "integrationPlugins.setIcon": (value) => change({ action: "setIcon", value }),
});
