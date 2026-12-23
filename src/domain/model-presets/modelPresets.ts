import { isRetiredModel, retiredModelMessage } from "../../contracts/model-presets/retired-model";
import { Clock, Effect, Schema } from "effect";
import {
  ModelPreset,
  type ApplicationState,
  type ModelPreset as ModelPresetValue,
  type TemporaryModelDefault,
} from "../../contracts/application/application-data";
import { isActiveDefault } from "../../contracts/model-presets/default-presets";
import { resolveIntegrationModel } from "../model-preferences/integration-models";
import {
  isPiSelection,
  modelPresetConfiguration,
} from "../../contracts/model-presets/cake-model-selection";
import { requireLaunchModel } from "./launch-model";
import { ModelPresetPrompts } from "../../services/storage/ModelPresetPrompts";
import { ApplicationState as ApplicationStateOwner } from "../../services/storage/ApplicationState";
import type {
  ModelPresetCreateInput,
  ModelPresetUpdateInput,
  ModelPresetOrderInput,
  ModelPresetProjection,
} from "../../contracts/model-presets/model-preset-data";
import {
  ModelPresetValidationError,
  ModelPresetNotFoundError,
  DefaultModelPresetNotFoundError,
  DuplicateModelPresetIdError,
  ModelPresetLimitError,
} from "../../contracts/model-presets/model-preset-data";

type ModelPresetDomainError =
  | ModelPresetValidationError
  | ModelPresetNotFoundError
  | DefaultModelPresetNotFoundError
  | DuplicateModelPresetIdError
  | ModelPresetLimitError;

const project = (state: ApplicationState): ModelPresetProjection => ({
  presets: state.modelPresets,
  defaultPresetId: state.defaultModelPresetId,
  ...(state.temporaryModelDefaults ? { temporaryDefaults: state.temporaryModelDefaults } : null),
});

const withTemporaryDefaults = (
  { temporaryModelDefaults: _previous, ...state }: ApplicationState,
  defaults: readonly TemporaryModelDefault[],
): ApplicationState => ({
  ...state,
  ...(defaults.length ? { temporaryModelDefaults: defaults } : null),
});

const duplicateId = (presets: ReadonlyArray<ModelPresetValue>): string | undefined => {
  const seen = new Set<string>();
  for (const preset of presets) {
    if (seen.has(preset.id)) return preset.id;
    seen.add(preset.id);
  }
  return undefined;
};

const ensureIntegrity = Effect.fn("ModelPresets.ensureIntegrity")(function* (
  state: ApplicationState,
) {
  const duplicate = duplicateId(state.modelPresets);
  if (duplicate) return yield* new DuplicateModelPresetIdError({ id: duplicate });
  return state;
});

const decodePreset = Effect.fn("ModelPresets.decodePreset")((value: ModelPresetValue) =>
  isRetiredModel(value)
    ? Effect.fail(new ModelPresetValidationError({ message: retiredModelMessage }))
    : Schema.decodeUnknownEffect(ModelPreset)(value).pipe(
        Effect.mapError((cause) => new ModelPresetValidationError({ message: cause.message })),
      ),
);

const transact = Effect.fn("ModelPresets.transact")(function* (
  transition: (
    current: ApplicationState,
  ) => Effect.Effect<ApplicationState, ModelPresetDomainError>,
) {
  const owner = yield* ApplicationStateOwner;
  const state = yield* owner.transact((current) =>
    ensureIntegrity(current).pipe(Effect.flatMap(transition)),
  );
  return project(state);
});

export const list = Effect.fn("ModelPresets.list")(function* () {
  const owner = yield* ApplicationStateOwner;
  return project(yield* owner.current());
});

export const create = Effect.fn("ModelPresets.create")(function* (input: ModelPresetCreateInput) {
  const prompts = yield* ModelPresetPrompts;
  return yield* transact(
    Effect.fn("ModelPresets.createTransition")(function* (current: ApplicationState) {
      if (current.modelPresets.length >= 100)
        return yield* new ModelPresetLimitError({ limit: 100 });
      let id = crypto.randomUUID();
      while (current.modelPresets.some((preset) => preset.id === id)) id = crypto.randomUUID();
      let preset = yield* decodePreset({ ...input, id, name: input.name.trim() });
      if (input.prompt !== undefined) {
        const promptFile = yield* prompts.write(input.prompt, input.promptFile);
        preset = { ...preset, promptFile };
      } else if (preset.promptFile) yield* prompts.read(preset.promptFile);
      return {
        ...current,
        modelPresets: [...current.modelPresets, preset],
        defaultModelPresetId: current.defaultModelPresetId ?? current.modelPresets[0]?.id ?? id,
      };
    }),
  );
});

export const update = Effect.fn("ModelPresets.update")(function* (input: ModelPresetUpdateInput) {
  const prompts = yield* ModelPresetPrompts;
  return yield* transact(
    Effect.fn("ModelPresets.updateTransition")(function* (current: ApplicationState) {
      const previous = current.modelPresets.find((preset) => preset.id === input.id);
      if (!previous) return yield* new ModelPresetNotFoundError({ id: input.id });
      // Updates are full selections. Never carry options or an owner across a switch.
      let preset = yield* decodePreset({
        ...(previous.promptFile ? { promptFile: previous.promptFile } : null),
        ...input,
        name: input.name.trim(),
      });
      if (input.prompt !== undefined) {
        const promptFile = yield* prompts.write(input.prompt, preset.promptFile);
        preset = { ...preset, promptFile };
      } else if (preset.promptFile) yield* prompts.read(preset.promptFile);
      return {
        ...current,
        modelPresets: current.modelPresets.map((candidate) =>
          candidate.id === preset.id ? preset : candidate,
        ),
      };
    }),
  );
});

export const readPrompt = Effect.fn("ModelPresets.readPrompt")(function* (id: string) {
  const state = yield* list();
  const preset = state.presets.find((candidate) => candidate.id === id);
  if (!preset) return yield* new ModelPresetNotFoundError({ id });
  const prompts = yield* ModelPresetPrompts;
  const prompt = preset.promptFile ? yield* prompts.read(preset.promptFile) : "";
  return { ...(preset.promptFile ? { promptFile: preset.promptFile } : null), prompt };
});

export const reorder = Effect.fn("ModelPresets.reorder")(function* (input: ModelPresetOrderInput) {
  return yield* transact((current) => {
    const currentIds = new Set(current.modelPresets.map((preset) => preset.id));
    const orderedIds = new Set(input.ids);
    if (
      orderedIds.size !== input.ids.length ||
      orderedIds.size !== currentIds.size ||
      input.ids.some((id) => !currentIds.has(id))
    )
      return Effect.fail(
        new ModelPresetValidationError({
          message: "Preset order must contain every preset exactly once",
        }),
      );
    const indexById = new Map(input.ids.map((id, index) => [id, index]));
    return Effect.succeed({
      ...current,
      modelPresets: [...current.modelPresets].sort(
        (left, right) => (indexById.get(left.id) ?? 0) - (indexById.get(right.id) ?? 0),
      ),
    });
  });
});

export const remove = Effect.fn("ModelPresets.remove")(function* (id: string) {
  return yield* transact((current) => {
    if (!current.modelPresets.some((preset) => preset.id === id))
      return Effect.fail(new ModelPresetNotFoundError({ id }));
    const { defaultModelPresetId, ...withoutDefault } = current;
    const modelPresets = current.modelPresets.filter((preset) => preset.id !== id);
    const nextDefault = defaultModelPresetId === id ? modelPresets[0]?.id : defaultModelPresetId;
    return Effect.succeed(
      withTemporaryDefaults(
        {
          ...withoutDefault,
          modelPresets,
          ...(nextDefault ? { defaultModelPresetId: nextDefault } : null),
        },
        (current.temporaryModelDefaults ?? []).filter((entry) => entry.presetId !== id),
      ),
    );
  });
});

/** Sets the go-to default. It applies right away, so temporary defaults end. */
export const setDefault = Effect.fn("ModelPresets.setDefault")(function* (id: string | undefined) {
  return yield* transact((current) => {
    const preset = current.modelPresets.find((preset) => preset.id === id);
    if (isRetiredModel(preset))
      return Effect.fail(new ModelPresetValidationError({ message: retiredModelMessage }));
    if (id !== undefined && !preset)
      return Effect.fail(new DefaultModelPresetNotFoundError({ id }));
    if (id === undefined)
      return current.modelPresets.length
        ? Effect.fail(
            new ModelPresetValidationError({
              message:
                "Choose a default preset. The default cannot be cleared while presets exist.",
            }),
          )
        : Effect.succeed(current);
    return Effect.succeed(withTemporaryDefaults({ ...current, defaultModelPresetId: id }, []));
  });
});

/** Replaces the temporary defaults, newest first. Entries that have expired are dropped. */
export const setTemporaryDefaults = Effect.fn("ModelPresets.setTemporaryDefaults")(function* (
  defaults: readonly TemporaryModelDefault[],
) {
  const now = yield* Clock.currentTimeMillis;
  return yield* transact(
    Effect.fn("ModelPresets.setTemporaryDefaultsTransition")(function* (current) {
      if (new Set(defaults.map((entry) => entry.presetId)).size !== defaults.length)
        return yield* new ModelPresetValidationError({
          message: "A preset can only be a temporary default once.",
        });
      for (const entry of defaults) {
        const preset = current.modelPresets.find(({ id }) => id === entry.presetId);
        if (!preset) return yield* new DefaultModelPresetNotFoundError({ id: entry.presetId });
        if (isRetiredModel(preset))
          return yield* new ModelPresetValidationError({ message: retiredModelMessage });
        // An entry that was already saved may expire while the user changes another one.
        const saved = current.temporaryModelDefaults?.some(
          (known) => known.presetId === entry.presetId && known.until === entry.until,
        );
        if (!saved && !isActiveDefault(entry, now))
          return yield* new ModelPresetValidationError({
            message: `Choose a future time for “${preset.name}”.`,
          });
      }
      return withTemporaryDefaults(
        current,
        defaults.filter((entry) => isActiveDefault(entry, now)),
      );
    }),
  );
});

export const resolve = Effect.fn("ModelPresets.resolve")(function* (id: string) {
  const state = yield* list();
  const preset = state.presets.find((candidate) => candidate.id === id);
  if (!preset) return yield* new ModelPresetNotFoundError({ id });
  const selection = modelPresetConfiguration(preset);
  return yield* isPiSelection(selection)
    ? resolveIntegrationModel(selection)
    : requireLaunchModel(selection, state);
});
