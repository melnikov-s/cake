import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { SetIntegrationIcon } from "../../contracts/integrations/icons";
import {
  InstallIntegration,
  IntegrationPluginError,
  IntegrationPluginsList,
  RemoveIntegration,
  SetIntegrationEnabled,
  UpdateIntegration,
} from "../../contracts/integrations/plugins";

const result = { success: IntegrationPluginsList, error: IntegrationPluginError };
export const IntegrationPluginsRpc = RpcGroup.make(
  Rpc.make("integrationPlugins.list", { payload: Schema.Struct({}), ...result }),
  Rpc.make("integrationPlugins.install", { payload: InstallIntegration, ...result }),
  Rpc.make("integrationPlugins.update", { payload: UpdateIntegration, ...result }),
  Rpc.make("integrationPlugins.remove", { payload: RemoveIntegration, ...result }),
  Rpc.make("integrationPlugins.setEnabled", { payload: SetIntegrationEnabled, ...result }),
  Rpc.make("integrationPlugins.setIcon", { payload: SetIntegrationIcon, ...result }),
);
