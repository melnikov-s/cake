import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { splitModelReferences } from "../../../src/contracts/model-presets/model-reference";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { createCakeModelOperations } from "../../../src/domain/model-presets/cake-model-operations";
import { resolveCakeModelSelection } from "../../../src/domain/model-presets/cake-model-selection";
import { makeIntegrationModelControl } from "../../../src/domain/model-presets/integration-model-control";
import type { CakeIntegration } from "../../../src/integration-sdk";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";

const context = { signal: new AbortController().signal, toolCallId: "call-1", runtime: {} };
const preset = (index: number) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  name: `Sol-${index}`,
  provider: "openai-codex",
  modelId: "gpt-5.6-sol",
  thinkingLevel: "high" as const,
  fastMode: index % 2 === 0,
});
const presets = Array.from({ length: 61 }, (_, index) => preset(index));
const registry = () =>
  new CakeOperationRegistry(
    createCakeModelOperations(() => ({ presets, defaultPresetId: preset(0).id })),
  );

async function result(command: string, input = {}) {
  return JSON.parse((await registry().invoke({ command, input }, context)).text);
}

describe("Cake model discovery", () => {
  it("lists names and defaults without execution details", async () => {
    const page = await registry().invoke({ command: "models.list" }, context);
    expect(page.text).toBe(
      [
        "61 presets; next=20",
        "default\tname",
        ...presets.slice(0, 20).map(({ name }, index) => `${index === 0 ? 1 : 0}\t${name}`),
      ].join("\n"),
    );
    expect(page.details).toMatchObject({
      result: {
        total: 61,
        offset: 0,
        nextOffset: 20,
        presets: presets.slice(0, 20).map(({ name }, index) => ({ name, default: index === 0 })),
      },
    });
  });

  it("filters before paginating and marks the final page", async () => {
    const page = await registry().invoke(
      { command: "models.list", input: { query: "SOL-1", limit: 2, offset: 2 } },
      context,
    );
    expect(page.text).toBe("11 presets; next=4\ndefault\tname\n0\tSol-11\n0\tSol-12");
    expect(page.details).toMatchObject({
      result: {
        total: 11,
        offset: 2,
        nextOffset: 4,
        presets: [
          { name: "Sol-11", default: false },
          { name: "Sol-12", default: false },
        ],
      },
    });
    const last = await registry().invoke(
      { command: "models.list", input: { limit: 50, offset: 50 } },
      context,
    );
    expect(last.text).toContain("61 presets\ndefault\tname\n");
    expect(last.text.split("\n")).toHaveLength(13);
    expect(last.details).toMatchObject({ result: { nextOffset: null } });
    const empty = await registry().invoke(
      { command: "models.list", input: { query: "absent" } },
      context,
    );
    expect(empty.text).toBe("0 presets");
    expect(empty.details).toMatchObject({
      result: { total: 0, offset: 0, nextOffset: null, presets: [] },
    });
  });

  it("inspects a discovered exact name without credentials or internal identifiers", async () => {
    const page = await registry().invoke({ command: "models.list", input: { limit: 1 } }, context);
    expect(page.text).toContain("1\tSol-0");
    expect(await result("models.info", { name: "Sol-0" })).toEqual({
      name: "Sol-0",
      provider: "openai-codex",
      modelId: "gpt-5.6-sol",
      thinkingLevel: "high",
      fastMode: true,
      default: true,
    });
    await expect(
      registry().invoke({ command: "models.info", input: { name: "Sol" } }, context),
    ).rejects.toThrow("Unknown model preset");
  });

  it("creates a preset reference with usable identity and exact effort/Fast settings", async () => {
    const { text } = await result("models.reference", { model: "Sol-0" });
    expect(splitModelReferences(text)[0]?.model).toEqual({
      provider: "openai-codex",
      modelId: "gpt-5.6-sol",
      thinkingLevel: "high",
      fastMode: true,
      preset: { id: preset(0).id },
      presetName: "Sol-0",
    });
  });

  it("creates an explicit reference without inferring a preset or enabling Fast", async () => {
    const model = {
      provider: "openai-codex",
      modelId: "gpt-5.6-sol",
      thinkingLevel: "off",
      fastMode: false,
    };
    const { text } = await result("models.reference", { model });
    expect(splitModelReferences(text)[0]?.model).toEqual(model);
    await expect(
      registry().invoke({ command: "models.reference", input: { model: "missing" } }, context),
    ).rejects.toThrow("Unknown model preset");
  });

  it.each([{ limit: 0 }, { limit: 51 }, { offset: -1 }, { unexpected: true }])(
    "rejects invalid list input %j",
    async (input) => {
      await expect(registry().invoke({ command: "models.list", input }, context)).rejects.toThrow();
    },
  );
});

describe("Integration discovery for agents", () => {
  const open = async () => {
    throw new Error("Discovery must not open sessions");
  };
  const region = {
    id: "region",
    label: "Region",
    type: "select" as const,
    choices: ["north", "south"],
    default: "north",
  };
  const catalog = vi.fn(async () => ({
    providers: [
      {
        id: "same",
        name: "Harbor",
        authenticated: true,
        authLabel: "captain@harbor.example",
        authSource: "HARBOR_ACCOUNT",
      },
    ],
    models: [
      { provider: "same", id: "swift", name: "Harbor Swift" },
      {
        provider: "same",
        id: "deep",
        name: "Harbor Deep",
        options: [{ id: "effort", label: "Effort", type: "select" as const, choices: ["low"] }],
      },
      { provider: "same", id: "gone", name: "Harbor Gone", available: false },
    ],
    options: [
      region,
      // One is declared; the other predates `secret` and is known by its name.
      { id: "phrase", label: "Phrase", type: "string" as const, default: "hush-1", secret: true },
      { id: "apiKey", label: "Key", type: "string" as const, default: "hush-2" },
      { id: "maxTokens", label: "Max tokens", type: "number" as const, default: 5 },
    ],
    defaults: {
      provider: "same",
      modelId: "swift",
      options: { region: "south", apiKey: "hush-3" },
    },
  }));
  const harbor: CakeIntegration = { id: "harbor", name: "Harbor", open, models: { catalog } };
  const fleet = {
    id: "00000000-0000-4000-8000-00000000f1ee",
    name: "Fleet",
    integration: "harbor",
    options: { effort: "low", apiKey: "hush-4" },
    provider: "same",
    modelId: "deep",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  const presetCatalog = { presets: [preset(1), fleet] };
  const integrations = makeIntegrationRegistry({ id: "pi", name: "Pi", open });
  Effect.runSync(integrations.register(harbor));
  const operations = new CakeOperationRegistry(
    createCakeModelOperations(
      () => presetCatalog,
      makeIntegrationModelControl(
        (effect, signal) =>
          Effect.runPromise(effect.pipe(Effect.provideService(IntegrationRegistry, integrations)), {
            signal,
          }),
        () => presetCatalog,
      ),
    ),
  );
  const call = async (command: string, input = {}) => {
    const { text, json } = await operations.invoke({ command, input }, context);
    // Nothing an agent reads may hold a credential or say whose account it is.
    expect(text + JSON.stringify(json)).not.toMatch(/hush|captain@|HARBOR_ACCOUNT/);
    return { text, json };
  };

  it("lists turned-on integrations without contacting them, then one's models and options", async () => {
    expect((await call("models.list")).text).toBe(
      [
        "2 presets",
        "default\tname",
        "0\tSol-1",
        "0\tFleet",
        'Integrations; models.list {"integration":id} lists models and options',
        "id\tname",
        "harbor\tHarbor",
      ].join("\n"),
    );
    expect((await call("models.list", { query: "harb" })).text).toContain("harbor\tHarbor");
    expect((await call("models.list", { query: "sol" })).text).not.toContain("Harbor");
    expect(catalog).not.toHaveBeenCalled();

    // A person says the name; only the ID launches it.
    const { text, json } = await call("models.list", { integration: "harbor" });
    expect((await call("models.list", { integration: "HARBOR" })).text).toBe(text);
    expect(text).toBe(
      [
        "Harbor: 3 models",
        'Launch with model: {"integration":"harbor","provider":…,"modelId":…,"thinkingLevel":"off","options":{…}}. Leave out provider and modelId for its default, same/swift.',
        "Options for every model: region=north|south (default north); maxTokens=number (default 5)",
        "available\tprovider\tmodelId\tname\tmore options",
        "1\tsame\tswift\tHarbor Swift\t-",
        "1\tsame\tdeep\tHarbor Deep\teffort=low",
        "0\tsame\tgone\tHarbor Gone\t-",
      ].join("\n"),
    );
    expect(json).toMatchObject({
      default: { model: { integration: "harbor", thinkingLevel: "off" }, uses: "same/swift" },
      models: [
        { model: { integration: "harbor", provider: "same", modelId: "swift" } },
        { model: { integration: "harbor", provider: "same", modelId: "deep" } },
        { available: false },
      ],
    });
    const page = await call("models.list", { integration: "harbor", query: "deep", limit: 1 });
    expect(page.json).toMatchObject({
      total: 1,
      nextOffset: null,
      models: [{ name: "Harbor Deep" }],
    });
  });

  it("creates references that launch the same model, and refuses what cannot run", async () => {
    const model = {
      integration: "harbor",
      provider: "same",
      modelId: "deep",
      options: { region: "south" },
      thinkingLevel: "off",
      fastMode: false,
    };
    const reference = async (input: object | string) => {
      const { json } = await call("models.reference", { model: input });
      return splitModelReferences((json as { text: string }).text)[0]!.model!;
    };
    const direct = await reference(model);
    expect(direct).toEqual({ ...model, integrationName: "Harbor" });
    expect(resolveCakeModelSelection(direct, presetCatalog)).toEqual(model);
    // Passing a reference on makes the same reference.
    expect(await reference(direct)).toEqual(direct);

    const fromPreset = await reference("Fleet");
    expect(fromPreset).toMatchObject({
      options: { effort: "low" },
      withheldOptions: ["apiKey"],
      presetName: "Fleet",
      preset: { id: fleet.id },
    });
    expect(await reference(fromPreset)).toEqual(fromPreset);
    expect(resolveCakeModelSelection(fromPreset, presetCatalog)).toEqual({
      ...model,
      options: fleet.options,
      preset: { id: fleet.id },
    });
    // The preset now belongs to another integration: its credential is not this one's.
    expect(() =>
      resolveCakeModelSelection(fromPreset, { presets: [{ ...fleet, integration: "other" }] }),
    ).toThrow("relies on apiKey");
    expect((await call("models.info", { name: "Fleet" })).json).toMatchObject({
      integration: "harbor",
      options: { effort: "low" },
      withheldOptions: ["apiKey"],
    });

    const refuse = (input: object, reason: string) =>
      expect(call("models.reference", { model: input })).rejects.toThrow(reason);
    await refuse({ ...model, options: { phrase: "typed" } }, "phrase holds a credential");
    await refuse({ ...model, modelId: "missing" }, "Unknown model same/missing");
    await refuse({ ...model, modelId: "gone" }, "Unavailable model same/gone");
    await refuse({ ...model, integration: "Harbor" }, "Integration unavailable: Harbor");
    await expect(call("models.list", { integration: "absent" })).rejects.toThrow(
      "Turned on now: harbor (Harbor).",
    );
    Effect.runSync(integrations.explainMissing("dock", "Dock is turned off."));
    await expect(call("models.list", { integration: "dock" })).rejects.toThrow(
      "Dock is turned off. Turned on now: harbor (Harbor).",
    );
  });
});
