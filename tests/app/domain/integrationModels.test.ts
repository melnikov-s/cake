import { assert, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { modelHandlers } from "../../../src/ipc/server/ModelHandlers";
import { ModelPresetCreateInput } from "../../../src/contracts/model-presets/model-preset-data";
import { ModelPreset } from "../../../src/contracts/application/application-data";
import { modelPresetConfiguration } from "../../../src/contracts/model-presets/cake-model-selection";
import {
  authenticateProvider,
  inheritIntegrationModel,
  listIntegrationModels,
  modelDirectory,
  resolveIntegrationModel,
} from "../../../src/domain/model-preferences/integration-models";
import { makePiModelsLayer } from "../../../src/services/pi/PiModels";
import { withPiModelRegistry } from "../../helpers/fakes/piModels";
import type { CakeIntegration, ModelSelection } from "../../../src/integration-sdk";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";

it.effect(
  "coordinator discovery reads only Pi, without enumerating or querying installed plugins",
  () => {
    const reads: string[] = [];
    const registry = makeIntegrationRegistry(fixture("pi", reads, []));
    return Effect.gen(function* () {
      yield* registry.register(fixture("other", reads, []));
      const directory = yield* modelHandlers["models.coordinatorList"]().pipe(
        Effect.provideService(IntegrationRegistry, {
          ...registry,
          list: () => Effect.die("unexpected discovery"),
        }),
      );
      assert.deepStrictEqual(
        directory.integrations.map((owner) => owner.integration),
        ["pi"],
      );
      assert.deepStrictEqual(
        directory.models.map((row) => row.name),
        ["pi"],
      );
      assert.deepStrictEqual(reads, ["pi:load"]);
      const ordinary = yield* modelHandlers["models.list"]().pipe(
        Effect.provideService(IntegrationRegistry, registry),
      );
      assert.deepStrictEqual(
        ordinary.models.map((row) => row.name),
        ["pi", "other"],
      );
    });
  },
);

const identity = { provider: "same", modelId: "model" };
const selection = { ...identity, thinkingLevel: "off" as const, fastMode: false };
const fixture = (id: string, reads: string[], validated: ModelSelection[]): CakeIntegration => ({
  id,
  name: id,
  open: async () => {
    throw new Error("Model discovery must not open sessions");
  },
  models: {
    async catalog(request) {
      reads.push(`${id}:${request?.refresh ? "refresh" : "load"}`);
      return {
        providers: [{ id: identity.provider, name: id, authTypes: ["oauth"] }],
        models: [
          {
            provider: identity.provider,
            id: identity.modelId,
            name: id,
            options: [
              { id: "mode", label: "Mode", type: "select", choices: ["a", "b"], default: "a" },
            ],
          },
        ],
        options: [{ id: "limit", label: "Limit", type: "number", default: 1 }],
        defaults: { ...identity, options: { limit: 2 } },
      };
    },
    async validate(value) {
      validated.push(value);
      if (value.options?.mode === "invalid") throw new Error("Unsupported mode");
    },
    async inherit(value) {
      return { ...value, options: { mode: "b" } };
    },
    async authenticate(request) {
      reads.push(`${id}:${request.action}`);
    },
  },
});

it.effect(
  "scopes discovery, validation, inheritance, auth and refresh to the selected owner",
  () => {
    const reads: string[] = [];
    const validated: ModelSelection[] = [];
    const registry = makeIntegrationRegistry(fixture("pi", reads, validated));
    return Effect.gen(function* () {
      const plugin = fixture("other", reads, validated);
      yield* registry.register(plugin);
      assert.deepStrictEqual(reads, []);
      const input = yield* Schema.decodeUnknownEffect(ModelPresetCreateInput)({
        integration: "other",
        name: "My preset",
        options: { limit: 4 },
      });
      const preset = yield* Schema.decodeUnknownEffect(ModelPreset)({
        ...input,
        id: "00000000-0000-4000-8000-000000000001",
      });
      const resolved = yield* resolveIntegrationModel(modelPresetConfiguration(preset));
      assert.deepStrictEqual(resolved, {
        ...selection,
        integration: "other",
        preset: { id: preset.id },
        options: { limit: 4, mode: "a" },
      });
      assert.deepStrictEqual(validated, [{ ...identity, options: { limit: 4, mode: "a" } }]);
      const inherited = yield* inheritIntegrationModel(resolved);
      assert.deepStrictEqual(inherited?.options, { limit: 2, mode: "b" });
      assert.strictEqual(inherited?.integration, "other");
      yield* authenticateProvider("other", "same", "logout");
      yield* listIntegrationModels("other", true);
      assert.deepStrictEqual(reads, ["other:load", "other:load", "other:logout", "other:refresh"]);
      assert.match(
        (yield* Effect.flip(resolveIntegrationModel({ ...resolved, options: { mode: "invalid" } })))
          .message,
        /Unsupported mode/,
      );
      const rows = yield* listIntegrationModels();
      assert.deepStrictEqual(
        rows.map((row) => [row.integration, row.provider, row.id]),
        [
          [undefined, "same", "model"],
          ["other", "same", "model"],
        ],
      );
      yield* registry.remove("other");
      const before = reads.length;
      assert.match(
        (yield* Effect.flip(resolveIntegrationModel(resolved))).message,
        /unavailable: other/,
      );
      yield* Effect.flip(authenticateProvider("other", "same", "logout"));
      assert.strictEqual(reads.length, before);
      yield* registry.register(plugin);
      assert.deepStrictEqual(yield* resolveIntegrationModel(resolved), resolved);
    }).pipe(Effect.provideService(IntegrationRegistry, registry));
  },
);

it.effect(
  "discovery retains offline errors and providers that publish models only after login",
  () => {
    const reads: string[] = [];
    const registry = makeIntegrationRegistry(fixture("pi", reads, []));
    return Effect.gen(function* () {
      yield* registry.register({
        ...fixture("down", reads, []),
        models: {
          catalog: async () => {
            throw new Error("offline");
          },
        },
      });
      const metadata = {
        providers: [
          { id: "same", name: "Locked", authenticated: false, authTypes: ["oauth" as const] },
        ],
        options: [{ id: "limit", label: "Limit", type: "number" as const }],
        defaults: { options: { limit: 1 } },
      };
      yield* registry.register({
        ...fixture("locked", reads, []),
        models: { catalog: async () => ({ ...metadata, models: [] }) },
      });
      yield* registry.register(fixture("healthy", reads, []));
      const result = yield* modelDirectory();
      assert.deepStrictEqual(
        result.models.map((row) => row.name),
        ["pi", "healthy"],
      );
      assert.match(result.integrations[1]?.error ?? "", /down: offline/);
      assert.deepStrictEqual(result.integrations[2], {
        integration: "locked",
        name: "locked",
        ...metadata,
      });
      yield* Effect.flip(modelDirectory("down"));
      yield* Effect.flip(modelDirectory(undefined, true));
      assert.deepStrictEqual(reads, ["pi:load", "healthy:load", "pi:refresh", "healthy:refresh"]);
    }).pipe(Effect.provideService(IntegrationRegistry, registry));
  },
);

it.effect("validating an explicit Pi selection probes its provider catalog once", () => {
  let probes = 0;
  const layer = withPiModelRegistry(
    makePiModelsLayer({
      loadCatalog: () =>
        Effect.sync(() => {
          probes++;
          return [
            {
              provider: "same",
              providerName: "Same",
              id: "model",
              name: "Test",
              reasoning: false,
              supportedThinkingLevels: ["off"],
              fastMode: false,
              input: ["text"],
              authenticated: true,
              available: true,
              authTypes: [],
            },
          ];
        }),
      loadNonChatCatalog: () => Effect.succeed([]),
      refreshCatalog: () => Effect.void,
      login: () => Effect.void,
      logout: () => Effect.void,
      complete: () => Effect.die("not expected"),
    }),
  );
  return Effect.gen(function* () {
    assert.strictEqual(probes, 0);
    assert.deepStrictEqual(yield* resolveIntegrationModel(selection), selection);
    assert.strictEqual(probes, 1);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "supports model-less integrations, rejecting unsupported explicit selection or auth",
  () => {
    const registry = makeIntegrationRegistry(fixture("pi", [], []));
    return Effect.gen(function* () {
      yield* registry.register({
        id: "simple",
        name: "Simple",
        open: async () => {
          throw new Error("unexpected open");
        },
      });
      const simple = { ...selection, provider: "", modelId: "", integration: "simple" };
      assert.deepStrictEqual(yield* resolveIntegrationModel(simple), simple);
      assert.strictEqual(yield* inheritIntegrationModel(simple), undefined);
      yield* Effect.flip(resolveIntegrationModel({ ...simple, ...identity }));
      yield* Effect.flip(authenticateProvider("simple", "same", "logout"));
    }).pipe(Effect.provideService(IntegrationRegistry, registry));
  },
);

it.effect("keeps a credential's default in the backend, where launches still use it", () => {
  const registry = makeIntegrationRegistry(fixture("pi", [], []));
  return Effect.gen(function* () {
    yield* registry.register({
      ...fixture("vault", [], []),
      models: {
        catalog: async () => ({
          providers: [],
          models: [],
          options: [
            { id: "phrase", label: "Phrase", type: "string", default: "hush", secret: true },
            { id: "accessToken", label: "Token", type: "string", default: "hush" },
            { id: "tokenLabel", label: "Token label", type: "string", default: "shown" },
            { id: "password", label: "Password", type: "string", default: "shown", secret: false },
          ],
          defaults: { options: { accessToken: "hush", tokenLabel: "own" } },
        }),
      },
    });
    const { integrations } = yield* modelDirectory("vault");
    assert.deepStrictEqual(integrations[0]?.options, [
      { id: "phrase", label: "Phrase", type: "string", secret: true },
      { id: "accessToken", label: "Token", type: "string", secret: true },
      { id: "tokenLabel", label: "Token label", type: "string", default: "shown" },
      { id: "password", label: "Password", type: "string", default: "shown", secret: false },
    ]);
    assert.deepStrictEqual(integrations[0]?.defaults, { options: { tokenLabel: "own" } });
    const launched = yield* resolveIntegrationModel({
      ...selection,
      integration: "vault",
      provider: "",
      modelId: "",
    });
    assert.deepStrictEqual(launched.options, {
      phrase: "hush",
      accessToken: "hush",
      tokenLabel: "own",
      password: "shown",
    });
  }).pipe(Effect.provideService(IntegrationRegistry, registry));
});
