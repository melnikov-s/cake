import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream, SynchronizedRef } from "effect";
import { TestClock } from "effect/testing";
import { describe } from "vitest";
import {
  create,
  list,
  remove,
  reorder,
  resolve,
  readPrompt,
  setDefault,
  setTemporaryDefaults,
  update,
} from "../../../src/domain/model-presets/modelPresets";
import { cakeModelCatalog } from "../../../src/domain/model-presets/cake-model-selection";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationStateValue,
} from "../../../src/contracts/application/application-data";
import {
  setCakeChatPreferences,
  updateCakeChatPreferences,
} from "../../../src/domain/application/application";
import { withPiModelRegistry } from "../../helpers/fakes/piModels";
import type { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { makePiModelsLayer, type PiModels } from "../../../src/services/pi/PiModels";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import type { ModelPresetPrompts } from "../../../src/services/storage/ModelPresetPrompts";
import { modelPresetPromptsTestLayer } from "../helpers/modelPresetPrompts";
import { ApplicationWriteError } from "../../../src/contracts/storage/application-storage-errors";

const input = (name = "Deep review") => ({
  name,
  provider: "openai-codex",
  modelId: "gpt-5.6-sol",
  thinkingLevel: "high" as const,
  fastMode: true,
});

const model = {
  provider: "openai-codex",
  providerName: "OpenAI Codex",
  id: "gpt-5.6-sol",
  name: "GPT-5.6 Sol",
  reasoning: true,
  supportedThinkingLevels: ["off", "high"] as const,
  fastMode: true,
  input: ["text"] as const,
  authenticated: true,
  available: true,
  authTypes: ["oauth"] as const,
};

const makeTestLayer = (options?: {
  initial?: ApplicationStateValue;
  failSave?: boolean;
  saveDelayMs?: number;
}) => {
  let persisted = options?.initial ?? defaultApplicationState();
  let activeSaves = 0;
  let maximumActiveSaves = 0;
  const storage = ApplicationStorage.of({
    load: Effect.fn("ApplicationStorage.Test.load")(() =>
      Effect.succeed({ state: persisted, source: "current" as const }),
    ),
    save: Effect.fn("ApplicationStorage.Test.save")(function* (state) {
      if (options?.failSave)
        return yield* new ApplicationWriteError({
          stage: "write",
          message: "injected save failure",
        });
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          activeSaves += 1;
          maximumActiveSaves = Math.max(maximumActiveSaves, activeSaves);
        }),
        () =>
          // test-time: virtual — TestClock drives the slow storage fixture, including the zero-delay case.
          Effect.sleep(options?.saveDelayMs ?? 0).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                persisted = state;
              }),
            ),
          ),
        () =>
          Effect.sync(() => {
            activeSaves -= 1;
          }),
      );
    }),
  });
  const applicationLayer = ApplicationState.layer.pipe(
    Layer.provide(Layer.succeed(ApplicationStorage)(storage)),
  );
  const modelsLayer = makePiModelsLayer({
    loadCatalog: () => Effect.succeed([model]),
    loadNonChatCatalog: () => Effect.succeed([]),
    refreshCatalog: () => Effect.void,
    login: () => Effect.void,
    logout: () => Effect.void,
    complete: () => Effect.succeed(""),
  });
  return {
    layer: Layer.mergeAll(
      applicationLayer,
      withPiModelRegistry(modelsLayer),
      modelPresetPromptsTestLayer,
    ),
    persisted: () => persisted,
    maximumActiveSaves: () => maximumActiveSaves,
  };
};

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    ApplicationState | PiModels | IntegrationRegistry | ModelPresetPrompts
  >,
  options?: Parameters<typeof makeTestLayer>[0],
) => {
  const test = makeTestLayer(options);
  return {
    test,
    effect: Effect.gen(function* () {
      yield* (yield* ApplicationState).initialize();
      return yield* effect;
    }).pipe(Effect.provide(test.layer)),
  };
};

const createOne = Effect.gen(function* () {
  yield* create(input());
  const preset = (yield* list()).presets[0];
  assert.ok(preset);
  return preset;
});

describe("Model Presets domain", () => {
  it.effect("preserves prompts through unrelated updates and supports explicit clearing", () => {
    const { test, effect } = run(
      Effect.gen(function* () {
        const created = (yield* create({ ...input(), prompt: "Review carefully." })).presets[0]!;
        const withoutPrompt = { id: created.id, ...input() };
        const renamed = (yield* update({ ...withoutPrompt, name: "Renamed" })).presets[0]!;
        assert.equal((yield* readPrompt(renamed.id)).prompt, "Review carefully.");
        assert.equal(renamed.promptFile, created.promptFile);
        assert.deepEqual((yield* resolve(created.id)).preset, {
          id: created.id,
          promptFile: created.promptFile,
        });
        const copy = (yield* create({
          ...input("Copy"),
          prompt: (yield* readPrompt(renamed.id)).prompt,
        })).presets[1]!;
        assert.equal((yield* readPrompt(copy.id)).prompt, "Review carefully.");
        assert.notEqual(copy.promptFile, renamed.promptFile);
        assert.notEqual(copy.id, created.id);
        yield* update({ ...renamed, prompt: "" });
        assert.equal((yield* readPrompt(created.id)).prompt, "");
        assert.equal((yield* readPrompt(copy.id)).prompt, "Review carefully.");
      }),
    );
    return effect.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          assert.ok(
            test.persisted().modelPresets.every((preset) => preset.promptFile?.endsWith(".md")),
          );
          assert.ok(test.persisted().modelPresets.every((preset) => !("prompt" in preset)));
        }),
      ),
    );
  });
  it.effect("lists empty and populated presets and creates main-owned IDs", () => {
    const { effect } = run(
      Effect.gen(function* () {
        assert.deepEqual(yield* list(), { presets: [], defaultPresetId: undefined });
        const created = yield* create(input());
        assert.equal(created.presets.length, 1);
        const preset = created.presets[0];
        assert.ok(preset);
        assert.match(preset.id, /^[0-9a-f-]{36}$/);
        assert.equal(preset.name, "Deep review");
      }),
    );
    return effect;
  });

  it.effect("trims names and rejects empty or overlong names", () => {
    const { effect } = run(
      Effect.gen(function* () {
        const trimmed = yield* create(input("  Review  "));
        assert.equal(trimmed.presets[0]?.name, "Review");
        assert.equal((yield* Effect.flip(create(input("   "))))._tag, "ModelPresetValidationError");
        assert.equal(
          (yield* Effect.flip(create(input("x".repeat(81)))))._tag,
          "ModelPresetValidationError",
        );
      }),
    );
    return effect;
  });

  it.effect("updates presets, preserves the default reference, and rejects missing IDs", () => {
    const { effect } = run(
      Effect.gen(function* () {
        const preset = yield* createOne;
        yield* setDefault(preset.id);
        const changed = yield* update({ ...preset, name: "Updated" });
        assert.equal(changed.presets[0]?.name, "Updated");
        assert.equal(changed.defaultPresetId, preset.id);
        const missing = yield* Effect.flip(
          update({ ...preset, id: "00000000-0000-4000-8000-000000000099" }),
        );
        assert.equal(missing._tag, "ModelPresetNotFoundError");
      }),
    );
    return effect;
  });

  it.effect("reorders presets and rejects incomplete or duplicate orders", () => {
    const { effect } = run(
      Effect.gen(function* () {
        const first = (yield* create(input("First"))).presets[0];
        const second = (yield* create(input("Second"))).presets[1];
        const third = (yield* create(input("Third"))).presets[2];
        assert.ok(first && second && third);

        const reordered = yield* reorder({ ids: [third.id, first.id, second.id] });
        assert.deepEqual(
          reordered.presets.map((preset) => preset.name),
          ["Third", "First", "Second"],
        );
        assert.equal(
          (yield* Effect.flip(reorder({ ids: [first.id, second.id] })))._tag,
          "ModelPresetValidationError",
        );
        assert.equal(
          (yield* Effect.flip(reorder({ ids: [first.id, first.id, third.id] })))._tag,
          "ModelPresetValidationError",
        );
      }),
    );
    return effect;
  });

  it.effect("removes presets and clears the current default", () => {
    const { effect } = run(
      Effect.gen(function* () {
        const preset = yield* createOne;
        yield* setDefault(preset.id);
        assert.deepEqual(yield* remove(preset.id), {
          presets: [],
          defaultPresetId: undefined,
        });
      }),
    );
    return effect;
  });

  it.effect(
    "defaults the first preset, preserves it on addition and reorder, and promotes a remaining preset after deletion",
    () => {
      const { effect } = run(
        Effect.gen(function* () {
          const first = yield* create(input("First"));
          const firstId = first.presets[0]!.id;
          assert.equal(first.defaultPresetId, firstId);
          const second = yield* create(input("Second"));
          const secondId = second.presets[1]!.id;
          assert.equal(second.defaultPresetId, firstId);
          const third = yield* create(input("Third"));
          const thirdId = third.presets[2]!.id;
          assert.equal(
            (yield* reorder({ ids: [thirdId, firstId, secondId] })).defaultPresetId,
            firstId,
          );
          assert.equal((yield* setDefault(secondId)).defaultPresetId, secondId);
          assert.equal(
            (yield* Effect.flip(setDefault(undefined)))._tag,
            "ModelPresetValidationError",
          );
          const error = yield* Effect.flip(setDefault("00000000-0000-4000-8000-000000000099"));
          assert.equal(error._tag, "DefaultModelPresetNotFoundError");
          assert.equal((yield* remove(secondId)).defaultPresetId, thirdId);
        }),
      );
      return effect;
    },
  );

  it.effect("stacks temporary defaults, drops expired ones, and falls back to the go-to", () => {
    const at = (hours: number) => new Date(hours * 60 * 60_000).toISOString();
    const { effect } = run(
      Effect.gen(function* () {
        const goTo = (yield* create(input("GPT Fast"))).presets[0]!.id;
        const plain = (yield* create(input("GPT"))).presets[1]!.id;
        const claude = (yield* create(input("Claude"))).presets[2]!.id;
        const stack = [
          { presetId: claude, until: at(5) },
          { presetId: plain, until: at(200) },
        ];
        const saved = yield* setTemporaryDefaults(stack);
        assert.equal(saved.defaultPresetId, goTo);
        assert.deepEqual(saved.temporaryDefaults, stack);

        const state = (yield* ApplicationState).snapshot();
        const defaultAt = (hours: number) =>
          cakeModelCatalog(state, hours * 60 * 60_000).defaultPresetId;
        assert.deepEqual([4, 5, 199, 200].map(defaultAt), [claude, plain, plain, goTo]);

        // A saved entry may expire while another changes; a new one must end in the future.
        yield* TestClock.adjust("6 hours");
        const past = yield* Effect.flip(setTemporaryDefaults([{ presetId: plain, until: at(1) }]));
        assert.equal(past._tag, "ModelPresetValidationError");
        assert.deepEqual((yield* setTemporaryDefaults(stack)).temporaryDefaults, [stack[1]]);
      }),
    );
    return effect;
  });

  it.effect("rejects unusable temporary defaults and removes them with their preset", () => {
    const { effect } = run(
      Effect.gen(function* () {
        const goTo = (yield* create(input("GPT Fast"))).presets[0]!.id;
        const plain = (yield* create(input("GPT"))).presets[1]!.id;
        const claude = (yield* create(input("Claude"))).presets[2]!.id;
        const twice = yield* Effect.flip(
          setTemporaryDefaults([{ presetId: plain }, { presetId: plain }]),
        );
        assert.equal(twice._tag, "ModelPresetValidationError");
        const unknown = yield* Effect.flip(
          setTemporaryDefaults([{ presetId: "00000000-0000-4000-8000-000000000099" }]),
        );
        assert.equal(unknown._tag, "DefaultModelPresetNotFoundError");
        assert.equal((yield* list()).temporaryDefaults, undefined);

        yield* setTemporaryDefaults([{ presetId: claude }, { presetId: plain }]);
        assert.deepEqual((yield* remove(claude)).temporaryDefaults, [{ presetId: plain }]);
        const always = yield* setDefault(goTo);
        assert.equal(always.defaultPresetId, goTo);
        assert.equal(always.temporaryDefaults, undefined);
      }),
    );
    return effect;
  });

  it.effect("rejects duplicate IDs and the 100-preset limit", () =>
    Effect.gen(function* () {
      const duplicate = {
        ...input(),
        id: "00000000-0000-4000-8000-000000000001",
      };
      const duplicateState = {
        ...defaultApplicationState(),
        modelPresets: [duplicate, duplicate],
      } satisfies ApplicationStateValue;
      const stateRef = yield* SynchronizedRef.make<ApplicationStateValue>(duplicateState);
      const duplicateOwner = ApplicationState.of({
        todoLifecycle: ApplicationState.makeTodoLifecycle(),
        initialize: Effect.fn("ApplicationState.Test.initialize")(() =>
          Effect.succeed(duplicateState),
        ),
        current: Effect.fn("ApplicationState.Test.current")(() => SynchronizedRef.get(stateRef)),
        snapshot: () => SynchronizedRef.getUnsafe(stateRef),
        changes: () =>
          Stream.fromEffect(
            SynchronizedRef.get(stateRef).pipe(Effect.map((state) => ({ revision: 0, state }))),
          ),
        transact: (transition) => SynchronizedRef.updateAndGetEffect(stateRef, transition),
      });
      const duplicateError = yield* Effect.flip(update({ ...duplicate, name: "Changed" })).pipe(
        Effect.provide(
          Layer.merge(Layer.succeed(ApplicationState)(duplicateOwner), modelPresetPromptsTestLayer),
        ),
      );
      assert.equal(duplicateError._tag, "DuplicateModelPresetIdError");

      const fullState: ApplicationStateValue = {
        ...defaultApplicationState(),
        modelPresets: Array.from({ length: 100 }, (_, index) => ({
          ...input(`Preset ${index}`),
          id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        })),
      };
      const { effect } = run(Effect.flip(create(input("Overflow"))), { initial: fullState });
      assert.equal((yield* effect)._tag, "ModelPresetLimitError");
    }),
  );

  it.effect("persists unresolved presets and resolves exact available presets", () => {
    const { test, effect } = run(
      Effect.gen(function* () {
        const known = yield* createOne;
        assert.deepEqual(yield* resolve(known.id), {
          preset: { id: known.id },
          provider: known.provider,
          modelId: known.modelId,
          thinkingLevel: known.thinkingLevel,
          fastMode: known.fastMode,
        });
        const unknownState = yield* create({ ...input("Unavailable"), modelId: "missing" });
        const unknown = unknownState.presets.find((preset) => preset.modelId === "missing");
        assert.ok(unknown);
        assert.equal((yield* Effect.flip(resolve(unknown.id)))._tag, "UnknownPiModelError");
        return unknown;
      }),
    );
    return Effect.gen(function* () {
      const unknown = yield* effect;
      assert.ok(test.persisted().modelPresets.some((preset) => preset.id === unknown.id));
    });
  });

  it.effect("does not publish a failed persistence mutation", () => {
    const { effect } = run(
      Effect.gen(function* () {
        const owner = yield* ApplicationState;
        const before = yield* owner.current();
        assert.equal((yield* Effect.flip(create(input())))._tag, "ApplicationWriteError");
        assert.deepEqual(yield* owner.current(), before);
      }),
      { failSave: true },
    );
    return effect;
  });

  it.effect("serializes concurrent mutations", () => {
    const { test, effect } = run(
      Effect.all([create(input("One")), create(input("Two"))], { concurrency: "unbounded" }),
      { saveDelayMs: 10 },
    );
    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(effect);
      yield* TestClock.adjust(20);
      const states = yield* Fiber.join(fiber);
      assert.equal(states.at(-1)?.presets.length, 2);
      assert.equal(test.persisted().modelPresets.length, 2);
      assert.equal(test.maximumActiveSaves(), 1);
    });
  });
});
