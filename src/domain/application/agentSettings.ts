import { Effect, Schema, Struct } from "effect";
import type { AgentSettingsInvocation } from "../../contracts/application/agent-settings-schema";
import type { SessionLabelMutation } from "../../contracts/application/application-data";
import type { NonChatModelType } from "../../contracts/models/non-chat-model-data";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { listNonChatModels } from "../images/imageModels";

import { readResourceIncident, readResourceUse } from "./resourceUse";
import { WidgetPackages } from "../../services/widgets/WidgetPackages";
import * as application from "./application";
import * as projects from "../projects/projects";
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

const catalog = Effect.fn("AgentSettings.catalog")(function* (
  integration?: string,
  type?: "chat" | NonChatModelType,
) {
  // An integration without an agent has image models but no directory of chat models.
  const { models, integrations } =
    type === "image" ? { models: [], integrations: [] } : yield* modelDirectory(integration);
  return {
    integrations,
    chat: models.map(({ supportedThinkingLevels, ...model }) => ({
      ...model,
      availableThinkingLevels: supportedThinkingLevels,
    })),
    nonChat: yield* listNonChatModels(integration),
  };
});

interface AgentSettingsCaller {
  readonly kind: "project-session" | "cake-chat" | "widget";
  readonly projectPath?: string;
  readonly workingDirectory?: string;
}

const updateLabels = Effect.fn("AgentSettings.updateLabels")(function* (
  {
    projectPath,
    mutation: requested,
  }: Extract<AgentSettingsInvocation, { readonly name: "settings.labels.update" }>["arguments"],
  caller?: AgentSettingsCaller,
) {
  if (
    projectPath !== undefined &&
    caller?.kind === "cake-chat" &&
    caller.projectPath !== undefined &&
    caller.projectPath !== projectPath
  )
    return yield* new AgentControlError({
      message: "A Project Chat can only edit its own Project's labels.",
    });
  if (
    requested._tag === "UpdateLabel" &&
    requested.name === undefined &&
    requested.color === undefined
  )
    return yield* new AgentControlError({ message: "Provide a name or color to update." });
  const mutation: SessionLabelMutation =
    requested._tag === "AddLabel"
      ? {
          ...requested,
          label: { ...requested.label, id: requested.label.id ?? crypto.randomUUID() },
        }
      : requested;
  const state = (yield* ApplicationState).snapshot();
  const before =
    projectPath === undefined
      ? state.globalSessionLabels
      : (state.projects.find((project) => project.path === projectPath)?.workflow?.labels ?? []);
  const labels =
    projectPath === undefined
      ? (yield* application.mutateGlobalSessionLabels(mutation)).globalSessionLabels
      : (yield* projects.mutateWorkflow({ projectPath, mutation })).labels;
  const id = mutation._tag === "AddLabel" ? mutation.label.id : mutation.labelId;
  const label = [...labels, ...before].find((item) => item.id === id);
  return {
    value: labels,
    label: {
      ...label,
      scope: projectPath === undefined ? "global" : "project",
      ...(projectPath === undefined ? null : { projectPath }),
    },
    change: labelChanges[mutation._tag],
  };
});

const labelChanges = {
  AddLabel: "added",
  UpdateLabel: "updated",
  MoveLabel: "reordered",
  DeleteLabel: "removed",
} as const;

export const invoke = Effect.fn("AgentSettings.invoke")(function* (
  invocation: AgentSettingsInvocation,
  caller?: AgentSettingsCaller,
) {
  if (invocation.name === "settings.labels.update")
    return toJsonValue({
      ok: true,
      command: invocation.name,
      ...(yield* updateLabels(invocation.arguments, caller)),
    });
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
          speechEndModel: state.speechEndModel ?? null,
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
        const { chat, nonChat, integrations } = yield* catalog(
          invocation.arguments.integration,
          invocation.arguments.type,
        );
        const input = invocation.arguments;
        const query = input.query?.toLowerCase();
        const entries = [...chat.map((model) => ({ ...model, type: "chat" as const })), ...nonChat]
          .filter(
            (model) =>
              (!input.provider || model.provider === input.provider) &&
              (!input.type || model.type === input.type) &&
              (!query ||
                [
                  model.id,
                  model.name,
                  model.provider,
                  model.providerName,
                  (model.type !== "chat" && model.integrationName) || "",
                ].some((value) => value.toLowerCase().includes(query))),
          )
          .map((model) => ({
            ...(model.integration ? { integration: model.integration } : null),
            id: model.id,
            provider: model.provider,
            name: agentListLabel(model.name),
            type: model.type,
            authenticated: model.authenticated,
            available: model.available,
          }));
        return {
          ...agentListPage(entries, input),
          ...(input.integration && integrations[0] ? { catalog: integrations[0] } : null),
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
            : (yield* listNonChatModels(integration)).filter((model) => model.type === type);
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
