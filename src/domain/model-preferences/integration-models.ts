import { Effect, Schema, Result } from "effect";
import {
  CatalogModel,
  type ModelSelection,
  IntegrationCatalogInfo,
  catalogRows,
  optionDescriptors,
} from "../../contracts/models/catalog";
import {
  IntegrationDefaults,
  IntegrationOption,
} from "../../contracts/models/integration-model-data";
import {
  ModelCatalogError,
  ModelResolutionError,
  ProviderAuthError,
} from "../../contracts/models/model-errors";
import type {
  AuthenticationInteraction,
  IntegrationCatalog,
  IntegrationModels,
  ModelSelection as NativeSelection,
} from "../../integration-sdk";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { publicCatalog } from "../../contracts/models/model-options";
import { announceCatalogChange } from "./model-catalog-changes";

const catalogSchema = Schema.Struct({
  providers: IntegrationCatalogInfo.fields.providers,
  models: Schema.Array(
    Schema.Struct({
      provider: CatalogModel.fields.provider,
      id: CatalogModel.fields.id,
      name: CatalogModel.fields.name,
      options: CatalogModel.fields.options,
      input: Schema.optionalKey(CatalogModel.fields.input),
      available: Schema.optionalKey(Schema.Boolean),
      reasoning: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  options: Schema.optionalKey(Schema.Array(IntegrationOption)),
  defaults: Schema.optionalKey(IntegrationDefaults),
});

const failure =
  (integration: string, operation: "load" | "refresh" = "load") =>
  (cause: unknown) =>
    new ModelCatalogError({
      operation,
      message: `${integration}: ${cause instanceof Error ? cause.message : String(cause)}`,
    });

const load = Effect.fn("Models.catalog")(function* (id: string, refresh = false, cached = false) {
  const fail = failure(id, refresh ? "refresh" : "load");
  const integration = yield* (yield* IntegrationRegistry).get(id).pipe(Effect.mapError(fail));
  const api = integration.models;
  if (!api) return { api, catalog: { providers: [], models: [] } satisfies IntegrationCatalog };
  const raw = yield* Effect.tryPromise({
    // Without its own check, an integration cannot look again before an old list refuses a model.
    try: (signal) => api.catalog({ refresh, cached: cached && !!api.validate, signal }),
    catch: fail,
  });
  const catalog = yield* Schema.decodeUnknownEffect(catalogSchema)(raw).pipe(Effect.mapError(fail));
  return { api, catalog };
});

/** A broken owner cannot suppress healthy catalogs. Named requests still fail directly. */
export const modelDirectory = Effect.fn("Models.directory")(function* (
  integration?: string,
  refresh = false,
) {
  const registry = yield* IntegrationRegistry;
  const targets =
    integration === undefined
      ? yield* registry.list()
      : [
          yield* registry
            .get(integration)
            .pipe(Effect.mapError(failure(integration, refresh ? "refresh" : "load"))),
        ];
  const integrations: IntegrationCatalogInfo[] = [];
  const models: CatalogModel[] = [];
  const errors: ModelCatalogError[] = [];
  for (const { id, name } of targets) {
    const outcome = yield* Effect.result(load(id, refresh));
    if (Result.isFailure(outcome)) {
      if (integration !== undefined) return yield* outcome.failure;
      errors.push(outcome.failure);
      integrations.push({ integration: id, name, providers: [], error: outcome.failure.message });
      continue;
    }
    const catalog = publicCatalog(outcome.success.catalog);
    const { models: _models, ...metadata } = catalog;
    integrations.push({ integration: id, name, ...metadata });
    models.push(...catalogRows(id, catalog));
  }
  if (refresh && errors.length)
    return yield* new ModelCatalogError({
      operation: "refresh",
      message: errors.map((error) => error.message).join("; "),
    });
  return { integrations, models };
});

export const listIntegrationModels = Effect.fn("Models.list")((
  integration?: string,
  refresh = false,
) => {
  const models = modelDirectory(integration, refresh).pipe(
    Effect.map((directory) => directory.models),
  );
  // Owners update independently, so a failed or canceled refresh may still have changed some.
  return refresh ? models.pipe(Effect.ensuring(announceCatalogChange())) : models;
});

export function nativeSelection(selection: ModelSelection): NativeSelection {
  const options =
    (selection.integration ?? "pi") === "pi"
      ? {
          ...selection.options,
          thinkingLevel: selection.thinkingLevel,
          fastMode: selection.fastMode,
        }
      : selection.options;
  return {
    ...(selection.provider ? { provider: selection.provider } : null),
    ...(selection.modelId ? { modelId: selection.modelId } : null),
    ...(options ? { options } : null),
  };
}

const optionTypes = {
  boolean: Schema.is(Schema.Boolean),
  number: Schema.is(Schema.Finite),
  string: Schema.is(Schema.String),
};
const isResolutionError = Schema.is(ModelResolutionError);
export const resolveIntegrationModel = Effect.fn("Models.resolve")(function* (
  selection: ModelSelection,
  cached = false,
) {
  const id = selection.integration ?? "pi";
  const fail = failure(id);
  const { api, catalog }: { api: IntegrationModels | undefined; catalog: IntegrationCatalog } =
    yield* load(id, false, cached);
  const provider = selection.provider || catalog.defaults?.provider || "";
  const modelId = selection.modelId || catalog.defaults?.modelId || "";
  const model = catalog.models.find((row) => row.provider === provider && row.id === modelId);
  if (!api?.validate && (provider || modelId) && !model)
    return yield* fail(`Unknown model ${provider}/${modelId}`);
  if (
    !api?.validate &&
    (model?.available === false ||
      catalog.providers.find((p) => p.id === provider)?.authenticated === false)
  )
    return yield* fail(`Unavailable model ${provider}/${modelId}`);
  const descriptors = optionDescriptors(catalog, model);
  const options: Record<string, Schema.Json> = {};
  for (const option of descriptors)
    if (option.default !== undefined) options[option.id] = option.default;
  Object.assign(options, catalog.defaults?.options, nativeSelection(selection).options);
  if (!api?.validate)
    for (const [key, value] of Object.entries(options)) {
      const option = descriptors.find((descriptor) => descriptor.id === key);
      if (
        !option ||
        (option.type === "select"
          ? !optionTypes.string(value) || !option.choices?.includes(value)
          : !optionTypes[option.type](value))
      )
        return yield* fail(`Unsupported model option: ${key}`);
    }
  const resolved: ModelSelection = {
    ...selection,
    provider,
    modelId,
    ...(id !== "pi" && Object.keys(options).length ? { options } : null),
  };
  const validate = api?.validate?.bind(api);
  if (validate)
    yield* Effect.tryPromise({
      try: (signal) => validate(nativeSelection(resolved), signal, catalog),
      catch: (cause) => (isResolutionError(cause) ? cause : fail(cause)),
    });
  return resolved;
});

export const inheritIntegrationModel = Effect.fn("Models.inherit")(function* (
  parent: ModelSelection,
) {
  const id = parent.integration ?? "pi";
  const fail = failure(id);
  const { models } = yield* (yield* IntegrationRegistry).get(id).pipe(Effect.mapError(fail));
  const inherit = models?.inherit?.bind(models);
  if (!inherit) return undefined;
  const raw = yield* Effect.tryPromise({
    try: () => inherit(nativeSelection(parent)),
    catch: fail,
  });
  if (!raw) return undefined;
  const inherited = yield* Schema.decodeUnknownEffect(IntegrationDefaults)(raw).pipe(
    Effect.mapError(fail),
  );
  return yield* resolveIntegrationModel({
    ...parent,
    provider: inherited.provider ?? "",
    modelId: inherited.modelId ?? "",
    ...(id === "pi" ? null : { options: inherited.options ?? {} }),
  });
});

export const authenticateProvider = Effect.fn("Models.authenticate")(function* (
  integration: string | undefined,
  provider: string,
  action: "login" | "logout",
  login?: {
    readonly authType: "api_key" | "oauth";
    readonly interaction: AuthenticationInteraction;
  },
) {
  const fail = (cause: unknown) =>
    new ProviderAuthError({
      operation: action,
      provider,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  const { models } = yield* (yield* IntegrationRegistry)
    .get(integration)
    .pipe(Effect.mapError(fail));
  const authenticate = models?.authenticate?.bind(models);
  if (!authenticate)
    return yield* fail("This integration does not support provider authentication.");
  yield* Effect.tryPromise({
    try: (signal) => authenticate({ provider, action, ...login, signal }),
    catch: fail,
  });
  yield* announceCatalogChange();
});
