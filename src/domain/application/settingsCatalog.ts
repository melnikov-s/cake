import { Effect, Schema } from "effect";
import { isRetiredModel, retiredModelMessage } from "../../contracts/model-presets/retired-model";
import {
  normalizeLeftToolbarPreferences,
  defaultLeftToolbarPreferences,
  defaultRecentCount,
} from "../../utils/left-toolbar-preferences";
import {
  LeftToolbarLayout,
  RecentConversationCount,
  TodoListLayout,
  DEFAULT_TODO_LIST_LAYOUT,
  DictationCleanupMinimumCharacters,
  DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS,
} from "../../contracts/application/application-data";
import type {
  BackendSetting,
  BackendSettingWrite,
} from "../../contracts/application/settings-helper";
import {
  CakePromptKey,
  settingTypeSummary,
  settingsCatalog,
  settingsCategories,
  settingsElsewhere,
  settingsNotAgentWritable,
  type SettingDefinition,
  type SettingsGetInput,
  type SettingsListInput,
  type SettingsUpdateInput,
} from "../../contracts/application/settings-catalog";
import {
  CakeChatPreferences,
  TemporaryModelDefault,
  UtilityModel,
  type ApplicationState as ApplicationStateValue,
} from "../../contracts/application/application-data";
import {
  defaultCakePrompts,
  resolveCakePrompts,
} from "../../contracts/application/cake-prompt-defaults";
import {
  DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
  cakeChatModelSettingDefaults,
  defaultCakeChatPreferences,
} from "../../contracts/cake-chats/cake-chat-preferences";
import { CakeModelChoice } from "../../contracts/model-presets/cake-model-selection";
import { isActiveDefault } from "../../contracts/model-presets/default-presets";
import { NonChatModelReference } from "../../contracts/models/non-chat-model-data";
import {
  piSettingUpdateSchema,
  type PiSettings as PiSettingsValue,
} from "../../contracts/conversations/session-contract";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { PiSettings } from "../../services/pi/PiSettings";
import { toJsonValue } from "../../utils/to-json-value";
import * as application from "./application";
import * as browserPreferences from "../browser/browserPreferences";
import { BrowserFavorites, BrowserHomeAddress } from "../../contracts/browser/browser-preferences";
import * as piSettings from "./piSettings";
import * as modelPresets from "../model-presets/modelPresets";
import { updateNonChatModelPreference } from "../model-preferences/non-chat-model-preferences";

export class SettingsCatalogError extends Schema.TaggedError<SettingsCatalogError>()(
  "SettingsCatalogError",
  { message: Schema.String },
) {}

/** Long text is previewed in list rows and update echoes; settings.get returns it in full. */
const LIST_TEXT_LIMIT = 60;
const ECHO_TEXT_LIMIT = 200;

const definitionFor = (key: string): Effect.Effect<SettingDefinition, SettingsCatalogError> => {
  const definition = settingsCatalog.find((candidate) => candidate.key === key);
  return definition
    ? Effect.succeed(definition)
    : Effect.fail(
        new SettingsCatalogError({
          message: `Unknown setting: ${key}. Find keys with settings.list (categories) or settings.list {query}.`,
        }),
      );
};

/** Narrow an already-validated value to the authority's own type, without casts. */
const typed = <T>(schema: Schema.ConstraintDecoder<T, never>, key: string, value: JsonValue) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(
      (cause) =>
        new SettingsCatalogError({ message: `Invalid value for ${key}: ${cause.message}` }),
    ),
  );

function piValue(settings: PiSettingsValue, key: string): JsonValue {
  return toJsonValue(Object.entries(settings).find(([name]) => name === key)?.[1] ?? null);
}

function applicationValue(state: ApplicationStateValue, key: string) {
  const chat = state.cakeChatPreferences ?? defaultCakeChatPreferences();
  if (key === "prompts.postProcessOnSend") return state.postProcessPromptsOnSend;
  const prompt = key.startsWith("prompts.") ? key.slice("prompts.".length) : undefined;
  if (prompt !== undefined)
    return Object.entries(resolveCakePrompts(state.cakePrompts)).find(
      ([name]) => name === prompt,
    )?.[1];
  switch (key) {
    case "execution.keepAwakeWhileAgentsWork":
      return state.keepAwakeWhileAgentsWork;
    case "browser.homePage":
      return state.browserHomeUrl ?? "";
    case "browser.favorites":
      return state.browserFavorites ?? [];
    case "execution.resourceAlerts":
      return state.resourceAlerts;
    case "appearance.todoListLayout":
      return state.todoListLayout ?? DEFAULT_TODO_LIST_LAYOUT;
    case "appearance.leftToolbar.autoHide":
      return normalizeLeftToolbarPreferences(state.leftToolbar).autoHide;
    case "appearance.leftToolbar.layout":
      return normalizeLeftToolbarPreferences(state.leftToolbar).layout;
    case "appearance.leftToolbar.recentCount":
      return state.leftToolbar?.recentCount ?? defaultRecentCount;
    case "cakeChat.contextLimitTokens":
      return chat.contextLimitTokens ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS;
    case "cakeChat.subagentDefaultModel":
      return chat.subagentDefaultModel ?? cakeChatModelSettingDefaults.subagentDefaultModel;
    case "models.defaultPreset":
      return state.defaultModelPresetId ?? null;
    case "models.temporaryDefaults":
      return (state.temporaryModelDefaults ?? []).filter((entry) =>
        isActiveDefault(entry, Date.now()),
      );
    case "dictation.cleanupMinimumCharacters":
      return state.dictationCleanupMinimumCharacters;
    case "models.utility":
      return state.utilityModel ?? null;
    case "models.memoryRecall":
      return state.memoryRecallModel ?? null;
    case "models.imagePreference":
      return state.nonChatModelPreferences?.image ?? null;
    case "models.classifierPreference":
      return state.nonChatModelPreferences?.classifier ?? null;
    case "instructions.global":
      return state.globalCustomInstructions;
    case "instructions.userSessions":
      return state.userSessionInstructions;
    case "instructions.delegatedSessions":
      return state.delegatedSessionInstructions;
    case "instructions.durableChats":
      return chat.instructions;
  }
  return undefined;
}

function defaultValue(key: string, piDefaults: PiSettingsValue | undefined) {
  if (key.startsWith("pi.")) return piDefaults ? piValue(piDefaults, key.slice(3)) : null;
  if (key === "prompts.postProcessOnSend") return false;
  if (key.startsWith("prompts."))
    return Object.entries(defaultCakePrompts()).find(
      ([name]) => name === key.slice("prompts.".length),
    )?.[1];
  switch (key) {
    case "execution.keepAwakeWhileAgentsWork":
    case "execution.resourceAlerts":
      return true;
    case "browser.homePage":
      return "";
    case "browser.favorites":
      return [];
    case "appearance.todoListLayout":
      return DEFAULT_TODO_LIST_LAYOUT;
    case "appearance.leftToolbar.autoHide":
      return defaultLeftToolbarPreferences().autoHide;
    case "appearance.leftToolbar.layout":
      return defaultLeftToolbarPreferences().layout;
    case "appearance.leftToolbar.recentCount":
      return defaultRecentCount;
    case "cakeChat.contextLimitTokens":
      return DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS;
    case "cakeChat.subagentDefaultModel":
      return cakeChatModelSettingDefaults.subagentDefaultModel;
    case "instructions.global":
    case "instructions.userSessions":
    case "instructions.delegatedSessions":
    case "instructions.durableChats":
      return "";
    case "dictation.cleanupMinimumCharacters":
      return DEFAULT_DICTATION_CLEANUP_MINIMUM_CHARACTERS;
  }
  return null;
}

/** Read every value from its authority; Pi's settings file is read once per call. */
const snapshot = Effect.fn("SettingsCatalog.snapshot")(function* (keys: readonly string[]) {
  const state = (yield* ApplicationState).snapshot();
  const needsPi = keys.some((key) => key.startsWith("pi."));
  const pi = needsPi ? yield* PiSettings : undefined;
  const current = pi ? yield* pi.load() : undefined;
  const defaults = pi ? yield* pi.defaults() : undefined;
  return {
    value: (key: string): JsonValue =>
      toJsonValue(
        key.startsWith("pi.") && current
          ? piValue(current, key.slice(3))
          : (applicationValue(state, key) ?? null),
      ),
    defaultValue: (key: string): JsonValue => toJsonValue(defaultValue(key, defaults) ?? null),
    reloadPending: current?.reloadPending ?? false,
  };
});

const preview = (value: JsonValue, limit: number): JsonValue =>
  Schema.is(Schema.String)(value) && value.length > limit
    ? `${value.slice(0, limit)}… (${value.length} chars)`
    : value;

const same = (left: JsonValue, right: JsonValue) => JSON.stringify(left) === JSON.stringify(right);

/** Only where the effective result says more than the stored value. */
function effectiveValue(key: string, value: JsonValue, reloadPending: boolean) {
  if (key === "cakeChat.contextLimitTokens") return { effective: { configuredLimitTokens: value } };
  if (key.startsWith("pi.") && reloadPending) return { effective: { reloadPending: true } };
  return null;
}

const matches = (definition: SettingDefinition, query: string) =>
  [definition.key, definition.label, definition.description, definition.category].some((part) =>
    part.toLowerCase().includes(query.toLowerCase()),
  );

/** Without arguments: categories and where other settings live. With category/query: rows. */
export const list = Effect.fn("SettingsCatalog.list")(function* (input: SettingsListInput) {
  const { category, query } = input;
  const selected =
    category === undefined && query === undefined
      ? settingsCatalog
      : settingsCatalog.filter(
          (definition) =>
            (category === undefined || definition.category === category) &&
            (query === undefined || matches(definition, query)),
        );
  const values = yield* snapshot(selected.map((definition) => definition.key));
  const changed = (definition: SettingDefinition) =>
    !same(values.value(definition.key), values.defaultValue(definition.key));
  if (category === undefined && query === undefined)
    return {
      categories: settingsCategories.map((name) => {
        const members = selected.filter((definition) => definition.category === name);
        return {
          category: name,
          settings: members.length,
          changed: members.filter(changed).length,
        };
      }),
      elsewhere: settingsElsewhere,
      notAgentWritable: settingsNotAgentWritable,
    };
  return {
    elsewhere:
      query === undefined
        ? []
        : settingsElsewhere.filter((entry) =>
            entry.some((part) => part.toLowerCase().includes(query.toLowerCase())),
          ),
    settings: selected.map((definition) => {
      const value = values.value(definition.key);
      return {
        key: definition.key,
        value: preview(value, LIST_TEXT_LIMIT),
        ...(changed(definition)
          ? { default: preview(values.defaultValue(definition.key), LIST_TEXT_LIMIT) }
          : null),
        type: settingTypeSummary(definition),
      };
    }),
  };
});

export const get = Effect.fn("SettingsCatalog.get")(function* (input: SettingsGetInput) {
  const definition = yield* definitionFor(input.key);
  const values = yield* snapshot([definition.key]);
  const value = values.value(definition.key);
  return {
    key: definition.key,
    category: definition.category,
    label: definition.label,
    description: definition.description,
    type: settingTypeSummary(definition),
    value,
    default: values.defaultValue(definition.key),
    ...effectiveValue(definition.key, value, values.reloadPending),
  };
});

/** Persist one validated value through the same domain operation the Settings UI uses. */
const write = Effect.fn("SettingsCatalog.write")(function* (key: string, value: JsonValue) {
  if (key.startsWith("pi.")) {
    const piKey = key.slice(3);
    const update = yield* typed(piSettingUpdateSchema, key, { key: piKey, value });
    yield* piSettings.update(update);
    return;
  }
  if (key === "prompts.postProcessOnSend") {
    yield* application.setPostProcessPromptsOnSend(yield* typed(Schema.Boolean, key, value));
    return;
  }
  if (key.startsWith("prompts.")) {
    const promptKey = yield* typed(CakePromptKey, key, key.slice("prompts.".length));
    yield* application.setCakePrompt(
      promptKey,
      yield* typed(Schema.NullOr(Schema.String), key, value),
    );
    return;
  }
  switch (key) {
    case "execution.resourceAlerts":
      yield* application.setResourceAlerts(yield* typed(Schema.Boolean, key, value));
      return;
    case "execution.keepAwakeWhileAgentsWork":
      yield* application.setKeepAwakeWhileAgentsWork(yield* typed(Schema.Boolean, key, value));
      return;
    case "browser.homePage":
      yield* browserPreferences.change({
        _tag: "SetHome",
        scope: null,
        url: yield* typed(BrowserHomeAddress, key, value),
      });
      return;
    case "browser.favorites":
      yield* browserPreferences.setFavorites(yield* typed(BrowserFavorites, key, value));
      return;
    case "appearance.todoListLayout":
      yield* application.setTodoListLayout(yield* typed(TodoListLayout, key, value));
      return;
    case "appearance.leftToolbar.autoHide":
      yield* application.setLeftToolbarPreferences({
        autoHide: yield* typed(Schema.Boolean, key, value),
      });
      return;
    case "appearance.leftToolbar.recentCount":
      yield* application.setLeftToolbarPreferences({
        recentCount: yield* typed(RecentConversationCount, key, value),
      });
      return;
    case "appearance.leftToolbar.layout":
      yield* application.setLeftToolbarPreferences({
        layout: yield* typed(LeftToolbarLayout, key, value),
      });
      return;
    case "cakeChat.contextLimitTokens": {
      const contextLimitTokens = yield* typed(
        CakeChatPreferences.fields.contextLimitTokens,
        key,
        value,
      );
      yield* application.updateCakeChatPreferences((current) => ({
        ...current,
        contextLimitTokens,
      }));
      return;
    }
    case "cakeChat.subagentDefaultModel": {
      const choice = yield* typed(CakeModelChoice, key, value);
      const state = (yield* ApplicationState).snapshot();
      const defaultPresetId = state.defaultModelPresetId;
      const chosen =
        choice.source === "model"
          ? choice.model
          : choice.source === "utility"
            ? state.utilityModel
            : choice.source === "inherit"
              ? undefined
              : state.modelPresets.find(
                  (preset) =>
                    preset.id === (choice.source === "preset" ? choice.presetId : defaultPresetId),
                );
      if (isRetiredModel(chosen))
        return yield* new SettingsCatalogError({ message: retiredModelMessage });
      if (choice.source === "preset" && !chosen)
        return yield* new SettingsCatalogError({
          message: `Unknown preset ${choice.presetId}; use an ID from settings.models.get.`,
        });
      // Choosing the setting's default source stores nothing, matching Settings.
      yield* application.updateCakeChatPreferences((current) => {
        const next = { ...current };
        delete next.subagentDefaultModel;
        return choice.source === cakeChatModelSettingDefaults.subagentDefaultModel.source
          ? next
          : { ...next, subagentDefaultModel: choice };
      });
      return;
    }
    case "models.defaultPreset": {
      const id = yield* typed(Schema.NullOr(Schema.String), key, value);
      yield* modelPresets.setDefault(id ?? undefined);
      return;
    }
    case "models.temporaryDefaults":
      yield* modelPresets.setTemporaryDefaults(
        yield* typed(Schema.Array(TemporaryModelDefault), key, value),
      );
      return;
    case "dictation.cleanupMinimumCharacters":
      yield* application.setDictationCleanupMinimumCharacters(
        yield* typed(DictationCleanupMinimumCharacters, key, value),
      );
      return;
    case "models.utility": {
      const model = yield* typed(Schema.NullOr(UtilityModel), key, value);
      yield* application.setUtilityModel(model ?? undefined);
      return;
    }
    case "models.memoryRecall": {
      const model = yield* typed(Schema.NullOr(UtilityModel), key, value);
      yield* application.setMemoryRecallModel(model ?? undefined);
      return;
    }
    case "models.imagePreference":
    case "models.classifierPreference": {
      const preference = yield* typed(Schema.NullOr(NonChatModelReference), key, value);
      yield* updateNonChatModelPreference({
        type: key === "models.imagePreference" ? "image" : "classifier",
        preference,
      });
      return;
    }
    case "instructions.userSessions":
    case "instructions.delegatedSessions": {
      yield* application.setSessionInstructions(
        key === "instructions.userSessions" ? "user" : "delegated",
        yield* typed(Schema.String, key, value),
      );
      return;
    }
    case "instructions.durableChats": {
      const instructions = yield* typed(Schema.String, key, value);
      yield* application.updateCakeChatPreferences((current) => ({ ...current, instructions }));
      return;
    }
    case "instructions.global": {
      yield* application.setGlobalCustomInstructions(yield* typed(Schema.String, key, value));
      return;
    }
  }
  return yield* new SettingsCatalogError({ message: `Setting ${key} is not writable` });
});

export const update = Effect.fn("SettingsCatalog.update")(function* (input: SettingsUpdateInput) {
  const definition = yield* definitionFor(input.key);
  // The catalog schema carries the Settings UI's limits (e.g. the offered context limits).
  yield* typed(definition.value, definition.key, input.value);
  const previous = (yield* snapshot([definition.key])).value(definition.key);
  yield* write(definition.key, input.value);
  const committed = yield* snapshot([definition.key]);
  const next = committed.value(definition.key);
  return {
    key: definition.key,
    label: definition.label,
    previous: preview(previous, ECHO_TEXT_LIMIT),
    value: preview(next, ECHO_TEXT_LIMIT),
    ...effectiveValue(definition.key, next, committed.reloadPending),
  };
});

const stored = (state: ApplicationStateValue, key: string, value: JsonValue): JsonValue =>
  key.startsWith("prompts.") && key !== "prompts.postProcessOnSend"
    ? (Object.entries(state.cakePrompts ?? {}).find(
        ([name]) => name === key.slice("prompts.".length),
      )?.[1] ?? null)
    : value;

/** Every catalog setting in full, for the window that shows them. */
export const all = Effect.fn("SettingsCatalog.all")(function* () {
  const values = yield* snapshot(settingsCatalog.map(({ key }) => key));
  const state = (yield* ApplicationState).snapshot();
  return settingsCatalog.map((definition): BackendSetting => {
    const value = values.value(definition.key);
    return {
      key: definition.key,
      category: definition.category,
      label: definition.label,
      description: definition.description,
      type: settingTypeSummary(definition),
      value,
      default: values.defaultValue(definition.key),
      stored: stored(state, definition.key, value),
    };
  });
});

/**
 * Writes settings in order, after a check that each still is what the caller saw. Returns every
 * setting that differs afterwards: some take others along, such as the default preset, which ends
 * the temporary ones.
 */
export const change = Effect.fn("SettingsCatalog.change")(function* (
  writes: readonly BackendSettingWrite[],
) {
  const before = yield* all();
  for (const { key, value, expected } of writes) {
    const definition = yield* definitionFor(key);
    yield* typed(definition.value, key, value);
    const current = before.find((setting) => setting.key === key);
    if (expected !== undefined && !same(current?.stored ?? null, expected))
      return yield* new SettingsCatalogError({
        message: `${definition.label} was changed again since.`,
      });
  }
  for (const { key, value } of writes) yield* write(key, value);
  const after = yield* all();
  return after.flatMap((setting, index) => {
    const previous = before[index];
    return previous && !same(previous.stored, setting.stored)
      ? [{ before: previous, after: setting }]
      : [];
  });
});
