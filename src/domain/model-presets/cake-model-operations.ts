import { Schema } from "effect";
import { isRetiredModel } from "../../contracts/model-presets/retired-model";
import { compactDiscoveryGuidance } from "../../contracts/agent/discovery-result-text";
import {
  CakeModelSelection,
  isPiSelection,
  type CakeModelPresetCatalog,
} from "../../contracts/model-presets/cake-model-selection";
import {
  modelReference,
  serializeModelReference,
} from "../../contracts/model-presets/model-reference";
import type { IntegrationModelControl } from "../../contracts/models/integration-model-control";
import { IntegrationId } from "../../contracts/models/integration-model-data";
import { isSecretOption } from "../../contracts/models/model-options";
import { toJsonValue } from "../../utils/to-json-value";
import { resolveCakeModelSelection } from "./cake-model-selection";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import { AgentListInput, agentListPage } from "../../contracts/agent/agent-list-data";

const matches = (query: string | undefined, ...values: readonly string[]) =>
  !query || values.some((value) => value.toLowerCase().includes(query.toLowerCase()));

/** One integration's models, each as the object that launches it. */
async function integrationModelPage(
  integrations: IntegrationModelControl,
  integration: string,
  input: AgentListInput,
  signal: AbortSignal,
) {
  const { info, models } = await integrations.catalog(integration, signal);
  const model = { integration: info.integration, thinkingLevel: "off" };
  const { items, ...page } = agentListPage(
    models.filter((row) => matches(input.query, row.name, row.id, row.provider)),
    input,
  );
  const { provider, modelId } = info.defaults ?? {};
  const open = (options: typeof info.options) => options?.filter((option) => !option.secret) ?? [];
  return {
    integration: info.integration,
    name: info.name,
    default: { model, uses: provider && modelId ? `${provider}/${modelId}` : null },
    options: open(info.options),
    ...page,
    models: items.map((row) => ({
      name: row.name,
      available: row.available,
      model: { ...model, provider: row.provider, modelId: row.id },
      // The catalog repeats the shared options on every model.
      options: open(row.options).filter((option) => !info.options?.includes(option)),
    })),
  };
}

/** Preset discovery is separate from exact execution settings; neither exposes credentials. */
export function createCakeModelOperations(
  readPresets: () => CakeModelPresetCatalog,
  integrations?: IntegrationModelControl,
): CakeOperationDefinition[] {
  const infoInput = Schema.Struct({
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  });
  const referenceInput = Schema.Struct({ model: CakeModelSelection });
  const listInput = Schema.Struct({
    ...AgentListInput.fields,
    integration: Schema.optionalKey(
      IntegrationId.annotate({ description: "List this integration's models instead of presets." }),
    ),
  });
  return [
    {
      command: "models.reference",
      topic: "models",
      summary: "Create model reference; no launch",
      inputSchema: referenceInput,
      examples: [{ input: { model: "Sol" } }],
      result:
        "text: the canonical reference token to insert into an existing message body. Presets retain identity and a settings snapshot.",
      guidance: [
        "Use the returned text with ordinary message-send operations. Native caret placement and opening the picker are local editing actions; this operation creates the same reference without controlling the desktop.",
        "For an integration's model, pass a model from models.list {integration}. Fails if the integration is off or does not offer it.",
      ],
      execute: async (raw, { signal }) => {
        const { model } = Schema.decodeUnknownSync(referenceInput)(raw);
        const catalog = readPresets();
        const selection = resolveCakeModelSelection(model, catalog);
        const preset = catalog.presets.find((preset) => preset.id === selection.preset?.id);
        const presetName = preset ? { presetName: preset.name } : null;
        if (isPiSelection(selection) || !selection.integration)
          return { text: serializeModelReference(modelReference(selection, { ...presetName })) };
        if (!integrations) throw new Error("Integrations are unavailable here.");
        await integrations.check(selection, signal);
        const { info, models } = await integrations.catalog(selection.integration, signal);
        const row = models.find(
          (row) => row.provider === selection.provider && row.id === selection.modelId,
        );
        const reference = modelReference(
          selection,
          { ...presetName, integrationName: info.name },
          row?.options ?? info.options,
        );
        // Only a preset can supply a credential later; one passed here would be lost.
        const lost = reference.withheldOptions?.filter((id) => !(id in (preset?.options ?? {})));
        if (lost?.length)
          throw new Error(
            `${lost.join(", ")} holds a credential, which cannot go into a message. Ask the user to save it in a model preset, then reference that preset.`,
          );
        return { text: serializeModelReference(reference) };
      },
    },
    {
      command: "models.list",
      topic: "models",
      summary: "List model presets and integrations; {integration} lists its models",
      guidance: [
        "Without integration: presets, then the integrations that are turned on. Filter names with query; use models.info for one preset's execution settings.",
        "With integration (ID or name): each model as the object to pass as model to sessions.create, plus the options you may add to it. Omit provider and modelId to let the integration choose. Credential options are left out; only users set those, in presets.",
        "An integration that is not listed is off, failed to start or is not installed; settings.integrations.list says which. Report it; never use another integration or Pi instead, which can change who gets billed.",
        compactDiscoveryGuidance,
      ],
      inputSchema: listInput,
      examples: [{}, { input: { integration: "example" } }],
      result:
        "Compact default/name rows and turned-on integrations, or one integration's models and options; total and next=N when another page exists.",
      execute: async (raw, { signal }) => {
        const { integration, ...input } = Schema.decodeUnknownSync(listInput)(raw);
        if (integration !== undefined) {
          if (!integrations) throw new Error("Integrations are unavailable here.");
          return toJsonValue(await integrationModelPage(integrations, integration, input, signal));
        }
        const state = readPresets();
        const presets = state.presets.filter(
          (preset) => !isRetiredModel(preset) && matches(input.query, preset.name),
        );
        const enabled = ((await integrations?.list(signal)) ?? []).filter((entry) =>
          matches(input.query, entry.id, entry.name),
        );
        const { items, ...page } = agentListPage(presets, input);
        return {
          ...page,
          presets: items.map(({ id, name }) => ({ name, default: id === state.defaultPresetId })),
          ...(enabled.length
            ? { integrations: enabled.map(({ id, name }) => ({ integration: id, name })) }
            : null),
        };
      },
    },
    {
      command: "models.info",
      topic: "models",
      summary: "Inspect model preset",
      inputSchema: infoInput,
      examples: [{ input: { name: "Sol" } }],
      result:
        "The preset's integration and options when it has them, provider, model ID, thinking level, Fast mode, optional prompt file reference and default flag. withheldOptions names credentials without their values.",
      execute: async (raw, { signal }) => {
        const { name } = Schema.decodeUnknownSync(infoInput)(raw);
        const state = readPresets();
        const preset = state.presets.find((candidate) => candidate.name === name);
        if (!preset)
          throw new Error(`Unknown model preset "${name}". Discover names with models.list.`);
        const { integration, options = {} } = preset;
        const ids = Object.keys(options);
        // Unless it is off, the integration itself says which of its options are credentials.
        const fields =
          integration && ids.length
            ? await integrations?.catalog(integration, signal).then(
                ({ info, models }) => [
                  ...(info.options ?? []),
                  ...models.flatMap((row) => row.options ?? []),
                ],
                () => undefined,
              )
            : undefined;
        const withheld = ids.filter((id) => isSecretOption(id, fields));
        const open = Object.entries(options).filter(([id]) => !withheld.includes(id));
        return {
          name: preset.name,
          ...(integration ? { integration } : null),
          ...(open.length ? { options: Object.fromEntries(open) } : null),
          ...(withheld.length ? { withheldOptions: withheld } : null),
          provider: preset.provider,
          modelId: preset.modelId,
          thinkingLevel: preset.thinkingLevel,
          fastMode: preset.fastMode,
          ...(preset.promptFile === undefined ? null : { promptFile: preset.promptFile }),
          default: preset.id === state.defaultPresetId,
        };
      },
    },
  ];
}
