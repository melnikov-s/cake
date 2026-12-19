import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  InstallIntegration,
  IntegrationPluginError,
  IntegrationPluginsList,
  RemoveIntegration,
} from "../../contracts/integrations/plugins";

const result = { success: IntegrationPluginsList, error: IntegrationPluginError };
export const IntegrationPluginsRpc = RpcGroup.make(
  Rpc.make("integrationPlugins.list", { payload: Schema.Struct({}), ...result }),
  Rpc.make("integrationPlugins.install", { payload: InstallIntegration, ...result }),
  Rpc.make("integrationPlugins.remove", { payload: RemoveIntegration, ...result }),
);
