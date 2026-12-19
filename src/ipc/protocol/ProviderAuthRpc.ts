import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { ProviderAuthError } from "../../contracts/models/model-errors";
import { IntegrationId } from "../../contracts/models/integration-model-data";
import {
  SessionChatError,
  SessionChatTarget,
} from "../../contracts/conversations/conversation-data";

/** Integration authentication is server-owned; interactive prompts target the initiating desktop client. */
export const ProviderAuthRpc = RpcGroup.make(
  Rpc.make("models.login", {
    payload: {
      integration: Schema.optionalKey(IntegrationId),
      provider: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      authType: Schema.Literals(["api_key", "oauth"]),
    },
    error: ProviderAuthError,
  }),
  Rpc.make("models.logout", {
    payload: {
      integration: Schema.optionalKey(IntegrationId),
      provider: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    },
    error: ProviderAuthError,
  }),
  Rpc.make("sessionChats.login", {
    payload: {
      ...SessionChatTarget.fields,
      provider: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      authType: Schema.Literals(["api_key", "oauth"]),
    },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.logout", {
    payload: {
      ...SessionChatTarget.fields,
      provider: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    },
    error: SessionChatError,
  }),
);
