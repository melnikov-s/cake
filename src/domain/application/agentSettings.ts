import { Effect, Schema, Struct } from "effect";
import type { AgentSettingsInvocation } from "../../contracts/application/agent-settings-schema";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { PiModels } from "../../services/pi/PiModels";

import { readResourceIncident, readResourceUse } from "./resourceUse";
import { WidgetPackages } from "../../services/widgets/WidgetPackages";
import * as application from "./application";
import * as piSettings from "./piSettings";
import * as settingsCatalog from "./settingsCatalog";
import {
  authenticateProvider,
  listIntegrationModels,
  modelDirectory,
} from "../model-preferences/integration-models";
import * as modelPresets from "../model-presets/modelPresets";
import { loadMcpSettings, mutateMcpSettings } from "../mcp/mcp-settings";
import { toJsonValue } from "../../utils/to-json-value";
import { agentListLabel, agentListPage } from "../../contracts/agent/agent-list-data";

const catalog = Effect.fn("AgentSettings.catalog")(function* (integration?: string) {
  const { models, integrations } = yield* modelDirectory(integration);
  return {
    integrations,
    chat: models.map(({ supportedThinkingLevels, ...model }) => ({
      ...model,
      availableThinkingLevels: supportedThinkingLevels,
    })),
    nonChat: !integration || integration === "pi" ? yield* (yield* PiModels).listNonChat() : [],
  };
});

export const invoke = Effect.fn("AgentSettings.invoke")(function* (
  invocation: AgentSettingsInvocation,
  caller?: { readonly kind: "project-session" | "cake-chat"; readonly workingDirectory?: string },
) {
  const value = yield* Effect.gen(function* () {
    switch (invocation.name) {
      case "settings.widgets.list": {
        const snapshot = yield* (yield* WidgetPackages).list();
        const query = invocation.arguments.query?.toLowerCase();
        const packages = snapshot.packages.filter(
          (item) => !query || item.name.toLowerCase().includes(query),
        );
        return { directory: snapshot.directory, ...agentListPage(packages, invocation.arguments) };
      }
      case "settings.widgets.install":
        yield* (yield* WidgetPackages).install(invocation.arguments.specifier);
        return { installed: true, specifier: invocation.arguments.specifier };
      case "settings.widgets.remove":
        yield* (yield* WidgetPackages).remove(invocation.arguments.name);
        return { removed: true, name: invocation.arguments.name };
      case "settings.resources.get":
        return yield* readResourceUse();
      case "settings.resources.incident":
        return yield* readResourceIncident(invocation.arguments.id);
      case "settings.pi.reload":
        return yield* piSettings.reload();
      case "settings.models.get": {
        const state = (yield* ApplicationState).snapshot();
        return {
          presets: state.modelPresets,
          defaultPresetId: state.defaultModelPresetId ?? null,
          temporaryDefaults: state.temporaryModelDefaults ?? [],
          utilityModel: state.utilityModel ?? null,
          memoryRecallModel: state.memoryRecallModel ?? null,
          nonChatPreferences: state.nonChatModelPreferences ?? {},
        };
      }
      case "settings.presets.prompt":
        return yield* modelPresets.readPrompt(invocation.arguments.id);
      case "settings.presets.create":
        return yield* modelPresets.create(invocation.arguments);
      case "settings.presets.update":
        return yield* modelPresets.update(invocation.arguments);
      case "settings.presets.reorder":
        return yield* modelPresets.reorder(invocation.arguments);
      case "settings.presets.remove":
        return yield* modelPresets.remove(invocation.arguments.id);
      case "settings.providers.list": {
        const { chat, nonChat, integrations } = yield* catalog(invocation.arguments.integration);
        const input = invocation.arguments;
        const query = input.query?.toLowerCase();
        const entries = [...chat.map((model) => ({ ...model, type: "chat" as const })), ...nonChat]
          .filter(
            (model) =>
              (!input.provider || model.provider === input.provider) &&
              (!input.type || model.type === input.type) &&
              (!query ||
                [model.id, model.name, model.provider, model.providerName].some((value) =>
                  value.toLowerCase().includes(query),
                )),
          )
          .map((model) => ({
            ...(model.type === "chat" && model.integration
              ? { integration: model.integration }
              : null),
            id: model.id,
            provider: model.provider,
            name: agentListLabel(model.name),
            type: model.type,
            authenticated: model.authenticated,
            available: model.available,
          }));
        return {
          ...agentListPage(entries, input),
          ...(input.integration ? { catalog: integrations[0] } : null),
        };
      }
      case "settings.providers.info": {
        const { provider, modelId, type, integration = "pi" } = invocation.arguments;
        const entries =
          type === "chat"
            ? (yield* listIntegrationModels(integration)).map(
                ({ supportedThinkingLevels, ...model }) => ({
                  ...model,
                  availableThinkingLevels: supportedThinkingLevels,
                }),
              )
            : integration === "pi"
              ? (yield* (yield* PiModels).listNonChat()).filter((model) => model.type === type)
              : [];
        const model = entries.find((entry) => entry.provider === provider && entry.id === modelId);
        if (!model)
          return yield* new AgentControlError({
            message: `Unknown ${type} model: ${provider}/${modelId}`,
          });
        return model;
      }
      case "settings.providers.refresh": {
        yield* listIntegrationModels(invocation.arguments.integration, true);
        return { refreshed: true };
      }
      case "settings.providers.logout": {
        yield* authenticateProvider(
          invocation.arguments.integration,
          invocation.arguments.provider,
          "logout",
        );
        return { provider: invocation.arguments.provider, disconnected: true };
      }
      case "settings.mcp.get":
      case "settings.mcp.update": {
        const { scope } = invocation.arguments;
        const projectPath =
          scope === "project" && caller?.kind === "project-session"
            ? caller.workingDirectory
            : undefined;
        if (scope === "project" && !projectPath)
          return yield* new AgentControlError({
            message: "Project MCP scope requires the calling Project Session's Working Directory.",
          });
        if (invocation.name === "settings.mcp.get")
          return yield* loadMcpSettings({
            ...(projectPath ? { projectPath } : null),
            revealSecrets: false,
          });
        const mutation = Struct.omit(invocation.arguments, ["scope"]);
        return yield* mutateMcpSettings({ ...mutation, ...(projectPath ? { projectPath } : null) });
      }
      case "settings.list":
        return yield* settingsCatalog.list(invocation.arguments);
      case "settings.get":
        return yield* settingsCatalog.get(invocation.arguments);
      case "settings.update":
        return yield* settingsCatalog.update(invocation.arguments);
      case "settings.labels.get":
        return (yield* ApplicationState).snapshot().globalSessionLabels;
      case "settings.labels.update":
        return (yield* application.mutateGlobalSessionLabels(invocation.arguments.mutation))
          .globalSessionLabels;
      default:
        return yield* new AgentControlError({
          message: `${invocation.name} requires the originating device`,
        });
    }
  });
  return toJsonValue({ ok: true, command: invocation.name, value });
});

export class AgentControlError extends Schema.TaggedError<AgentControlError>()(
  "AgentControlError",
  { message: Schema.String },
) {}
