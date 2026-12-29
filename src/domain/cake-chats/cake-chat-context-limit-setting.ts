import { Option, Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { activeContextLimit } from "../../utils/chat-session-end";

const CONTEXT_LIMIT_KEY = "cakeChat.contextLimitTokens";

/** What `context.status` says about the model the chat runs on now. */
const ModelWindow = Schema.Struct({ limit: Schema.Int });
const ConfiguredLimit = Schema.Struct({ configuredLimitTokens: Schema.Int });
const JsonRecord = Schema.Record(Schema.String, Schema.Json);
const SettingResult = Schema.Struct({
  ok: Schema.Literal(true),
  command: Schema.String,
  value: JsonRecord,
});

/**
 * A permanent chat knows its own model window, so its settings.get/update results for the
 * context limit also report where this chat's next message starts fresh. A small window lowers it.
 */
export function withChatContextLimit(
  operations: readonly CakeOperationDefinition[],
  contextStatus: () => Promise<JsonValue>,
): CakeOperationDefinition[] {
  return operations.map((operation) =>
    operation.command !== "settings.get" && operation.command !== "settings.update"
      ? operation
      : {
          ...operation,
          async execute(input, context) {
            const result = await operation.execute(input, context);
            const decoded = Schema.decodeUnknownOption(SettingResult)(result);
            if (Option.isNone(decoded) || decoded.value.value.key !== CONTEXT_LIMIT_KEY)
              return result;
            const effective = Schema.decodeUnknownOption(JsonRecord)(decoded.value.value.effective);
            if (Option.isNone(effective)) return result;
            const configured = Schema.decodeUnknownOption(ConfiguredLimit)(effective.value);
            // Only Pi knows the window during a turn. The setting itself was read or saved.
            const status = await (async () => contextStatus())().catch(() => undefined);
            const window = Schema.decodeUnknownOption(ModelWindow)(status);
            if (Option.isNone(configured) || Option.isNone(window)) return result;
            const { configuredLimitTokens } = configured.value;
            const { limit: modelLimitTokens } = window.value;
            return {
              ...decoded.value,
              value: {
                ...decoded.value.value,
                effective: {
                  ...effective.value,
                  thisChat: {
                    limitTokens: activeContextLimit(configuredLimitTokens, modelLimitTokens),
                    configuredLimitTokens,
                    modelLimitTokens,
                  },
                },
              },
            };
          },
        },
  );
}
