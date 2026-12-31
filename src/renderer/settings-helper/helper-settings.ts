import { Predicate } from "effect";
import type {
  BackendSetting,
  SettingsHelperRow,
} from "../../contracts/application/settings-helper";
import type { VocabularyEntry, VocabularyWord } from "../../contracts/dictation/vocabulary";
import { parseVocabularyWord } from "../../contracts/dictation/vocabulary";
import type { SettingsPageId } from "../../contracts/application/settings-navigation";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { Client } from "../client/Client";
import { SETTINGS_NAV_GROUPS } from "../lib/settings-search";
import type { SettingsStore } from "../stores/SettingsStore";
import { backendPlace, shownPlaces, type HelperPlace } from "./places";
import { windowSettings, type WindowSetting } from "./window-settings";

/** One setting that is different now. A change can take others along, such as a taken hotkey. */
export interface ChangedSetting {
  readonly key: string;
  readonly label: string;
  readonly place: HelperPlace | undefined;
  /** What to write to get exactly the earlier state again. */
  readonly before: JsonValue;
  readonly after: JsonValue;
  readonly beforeText: string;
  readonly afterText: string;
  /** Prose is compared as text instead of named in a few words. */
  readonly prose: boolean;
}

export interface FoundSetting {
  readonly key: string;
  readonly label: string;
  readonly place: HelperPlace | undefined;
  readonly showOnly?: string;
}

/** He can only do this on the Mac: the message says why. */
const onlyOnMac = "only on the Mac: this can't be changed from a browser or phone";
const wordKey = "dictation.vocabulary";
const wordPlace: HelperPlace = { page: "voice", targetId: "setting-dictation-vocabulary" };
const PREVIEW = 160;

const same = (left: JsonValue, right: JsonValue) => JSON.stringify(left) === JSON.stringify(right);
const plainText = (value: JsonValue) => (Predicate.isString(value) ? value : JSON.stringify(value));
const isProse = (key: string) =>
  key.startsWith("instructions.") ||
  (key.startsWith("prompts.") && key !== "prompts.postProcessOnSend");
/** Text written for other agents only gets to him when a request is about it. */
const proseSummary = (value: JsonValue) => {
  const length = plainText(value).trim().length;
  return length ? `${length} characters, read_setting shows them` : "";
};
const comparable = (text: string) => text.normalize("NFKC").trim().toLowerCase();

const pageLabels = new Map(
  SETTINGS_NAV_GROUPS.flatMap((group) => group.items).map(({ page, label }) => [page, label]),
);
const section = (page: SettingsPageId | undefined) =>
  (page && pageLabels.get(page)) ?? "No control in Settings";

interface WindowState {
  readonly value: JsonValue;
  readonly stored: JsonValue;
}
const windowState = (setting: WindowSetting): WindowState => {
  const value = setting.read();
  return { value, stored: setting.stored ? setting.stored() : value };
};

/** Everything the little guy can read and change, through the authorities of the controls. */
export class HelperSettings {
  constructor(
    private readonly settings: SettingsStore,
    private readonly client: Pick<Client, "settingsHelper" | "dictation">,
    private readonly onMac: boolean,
  ) {}

  private get window(): readonly WindowSetting[] {
    return windowSettings(this.settings);
  }

  private describeBackend({ key, value }: Pick<BackendSetting, "key" | "value">): string {
    const { presets } = this.settings.modelPresets;
    if (key === "models.defaultPreset")
      return presets.find(({ id }) => id === value)?.name ?? "None";
    if (Predicate.isBoolean(value)) return value ? "On" : "Off";
    if (value === null || value === "") return "None";
    if (Predicate.isNumber(value)) return value.toLocaleString();
    if (Predicate.isObject(value) && "modelId" in value) {
      const model = this.settings.providers.catalog.models.find(
        ({ id, provider }) => id === value.modelId && provider === value.provider,
      );
      return model?.name ?? String(value.modelId);
    }
    return plainText(value);
  }

  private describeWindow(setting: WindowSetting, { value, stored }: WindowState): string {
    const text = setting.describe
      ? setting.describe(value)
      : Predicate.isBoolean(value)
        ? value
          ? "On"
          : "Off"
        : plainText(value);
    return setting.stored && stored === null ? `${text} (Cake's setting)` : text;
  }

  private async words(signal?: AbortSignal) {
    const read = (offset: number) =>
      this.client.dictation.listVocabulary({ offset, limit: 50 }, { signal });
    let page = await read(0);
    // Of the first page, so that a change while the others load is refused when he writes.
    const { revision } = page;
    const entries = [...page.entries];
    while (page.nextOffset !== null) {
      page = await read(page.nextOffset);
      entries.push(...page.entries);
    }
    return { entries, revision };
  }

  /** How everything is right now. */
  async rows(signal: AbortSignal): Promise<SettingsHelperRow[]> {
    const [backend, vocabulary] = await Promise.all([
      this.client.settingsHelper.settings({ signal }),
      this.onMac ? this.words(signal) : undefined,
    ]);
    const short = (value: JsonValue): JsonValue =>
      Predicate.isString(value) && value.length > PREVIEW
        ? `${value.slice(0, PREVIEW)}… (${value.length} characters, read_setting shows all)`
        : value;
    const { presets } = this.settings.modelPresets;
    const presetNames =
      presets.map(({ id, name }) => `${id} = ${name}`).join(", ") ||
      "there are no presets yet, the user adds one at Model presets";
    return [
      ...backend.map(({ key, label, description, type, value }) => ({
        key,
        label,
        section: section(backendPlace(key, this.settings)?.page),
        about: description,
        type:
          (key.startsWith("models.") && key.includes("efault")) || key === "models.mergeQueue"
            ? `${type}: ${presetNames}`
            : type,
        value: isProse(key) ? proseSummary(value) : short(value),
      })),
      ...this.window.map((setting) => ({
        key: setting.key,
        label: setting.label,
        section: setting.targetId ? section(setting.page) : section(undefined),
        about: setting.about,
        type: setting.type,
        value: this.unavailable(setting) ? null : short(setting.read()),
        ...(this.unavailable(setting) ? { showOnly: onlyOnMac } : null),
      })),
      {
        key: wordKey,
        label: "Custom vocabulary",
        section: section("voice"),
        about: "Names and terms that dictation should spell this way. Change it with change_word.",
        type: "[{word, heardAs}]",
        value: (vocabulary?.entries ?? []).map(({ text, aliases }) => ({
          word: text,
          heardAs: [...aliases],
        })),
        ...(this.onMac ? null : { showOnly: onlyOnMac }),
      },
      ...shownPlaces.map(({ key, label, page, about, showOnly, macOnly }) => ({
        key,
        label,
        section: section(page),
        about,
        type: "",
        value: null,
        showOnly: macOnly && !this.onMac ? `${showOnly}, ${onlyOnMac}` : showOnly,
      })),
    ].map((row) => ({ ...row, about: row.about.slice(0, 400), type: row.type.slice(0, 4_000) }));
  }

  private unavailable({ macOnly }: { readonly macOnly?: boolean }) {
    return macOnly === true && !this.onMac;
  }

  /** The only lookup by key. A key that is not here has no tool that reaches it. */
  async find(key: string, signal: AbortSignal): Promise<FoundSetting> {
    const shown = shownPlaces.find((candidate) => candidate.key === key);
    if (shown)
      return {
        key,
        label: shown.label,
        place: shown,
        showOnly: this.unavailable(shown) ? `${shown.showOnly}, ${onlyOnMac}` : shown.showOnly,
      };
    if (key === wordKey)
      return {
        key,
        label: "Custom vocabulary",
        place: wordPlace,
        ...(this.onMac ? null : { showOnly: onlyOnMac }),
      };
    const own = this.window.find((candidate) => candidate.key === key);
    if (own)
      return {
        key,
        label: own.label,
        place: own.targetId ? own : undefined,
        ...(this.unavailable(own) ? { showOnly: onlyOnMac } : null),
      };
    const backend = (await this.client.settingsHelper.settings({ signal })).find(
      (candidate) => candidate.key === key,
    );
    if (!backend) throw new Error(`There is no setting ${key}. Use a key from the list.`);
    return { key, label: backend.label, place: backendPlace(key, this.settings) };
  }

  async read(key: string, signal: AbortSignal): Promise<JsonValue> {
    const { label, showOnly } = await this.find(key, signal);
    if (showOnly) throw new Error(`${label} can't be read here: ${showOnly}.`);
    const own = this.window.find((candidate) => candidate.key === key);
    if (own) {
      const choices = own.choices?.();
      return {
        key,
        label,
        value: own.read(),
        type: own.type,
        about: own.about,
        ...(choices ? { choices: [...choices] } : null),
      };
    }
    if (key === wordKey)
      return {
        key,
        label,
        value: (await this.words(signal)).entries.map(({ text, aliases }) => ({
          word: text,
          heardAs: [...aliases],
        })),
      };
    const [backend, choices] = await Promise.all([
      this.client.settingsHelper.settings({ signal }),
      this.modelChoices(key),
    ]);
    const setting = backend.find((candidate) => candidate.key === key);
    if (!setting) throw new Error(`There is no setting ${key}.`);
    return {
      key,
      label,
      value: setting.value,
      default: setting.default,
      type: setting.type,
      about: setting.description,
      ...(choices ? { choices } : null),
    };
  }

  private async modelChoices(key: string): Promise<string[] | undefined> {
    if (
      ![
        "models.utility",
        "models.memoryRecall",
        "models.speechEnd",
        "models.mergeQueue",
        "cakeChat.subagentDefaultModel",
      ].includes(key)
    )
      return undefined;
    const { catalog } = this.settings.providers;
    await catalog.ensureLoaded();
    if (key === "models.speechEnd")
      return [
        ...catalog.classifiersByProvider.flatMap(({ models }) =>
          models.map(({ provider, id, name }) => `classifier ${provider}/${id} = ${name}`),
        ),
        ...catalog.models.map(({ provider, id, name }) => `chat ${provider}/${id} = ${name}`),
      ];
    return catalog.models.map(({ provider, id, name }) => `${provider}/${id} = ${name}`);
  }

  /** Changes one setting and says what is different afterwards, itself first. */
  async change(
    key: string,
    value: JsonValue,
    { signal, read }: { readonly signal: AbortSignal; readonly read: ReadonlySet<string> },
  ): Promise<ChangedSetting[]> {
    const { label, showOnly } = await this.find(key, signal);
    if (showOnly)
      throw new Error(`You can't change ${label} (${showOnly}). Use show_setting to open it.`);
    if (key === wordKey) throw new Error("Use change_word for the vocabulary.");
    if (isProse(key) && !read.has(key))
      throw new Error(
        `Read ${label} with read_setting first, then pass its whole new text, also what stays.`,
      );
    try {
      return await this.write(key, value, signal);
    } catch (error) {
      signal.throwIfAborted();
      // Some models write the JSON of a value as text.
      const parsed = Predicate.isString(value) ? parseJson(value) : undefined;
      if (parsed === undefined) throw error;
      return this.write(key, parsed, signal);
    }
  }

  private async write(
    key: string,
    value: JsonValue,
    signal: AbortSignal,
  ): Promise<ChangedSetting[]> {
    // Not cancelled from here on: a write that went through needs its Undo.
    signal.throwIfAborted();
    const own = this.window.find((candidate) => candidate.key === key);
    if (!own) {
      const changed = await this.client.settingsHelper.change({ writes: [{ key, value }] });
      return primaryFirst(
        key,
        changed.map(({ before, after }) => ({
          key: after.key,
          label: after.label,
          place: backendPlace(after.key, this.settings),
          before: before.stored,
          after: after.stored,
          beforeText: isProse(after.key) ? plainText(before.value) : this.describeBackend(before),
          afterText: isProse(after.key) ? plainText(after.value) : this.describeBackend(after),
          prose: isProse(after.key),
        })),
      );
    }
    const before = this.readWindow();
    await own.write(value);
    return primaryFirst(key, this.windowChanges(key, before));
  }

  private readWindow() {
    return new Map(
      this.window.flatMap((setting) =>
        this.unavailable(setting) ? [] : [[setting.key, windowState(setting)] as const],
      ),
    );
  }

  private windowChanges(key: string, before: ReadonlyMap<string, WindowState>): ChangedSetting[] {
    return this.window.flatMap((setting) => {
      const previous = before.get(setting.key);
      if (previous === undefined) return [];
      const next = windowState(setting);
      // The times of a schedule become the device's own with it, and still look the same.
      if (
        same(previous.value, next.value) &&
        (setting.key !== key || same(previous.stored, next.stored))
      )
        return [];
      return [
        {
          key: setting.key,
          label: setting.label,
          place: setting.targetId ? setting : undefined,
          before: previous.stored,
          after: next.stored,
          beforeText: this.describeWindow(setting, previous),
          afterText: this.describeWindow(setting, next),
          prose: false,
        },
      ];
    });
  }

  async changeWord(
    { word, heardAs, remove }: { word: string; heardAs?: readonly string[]; remove?: boolean },
    signal: AbortSignal,
  ): Promise<ChangedSetting[]> {
    if (!this.onMac) throw new Error(`You can't change the vocabulary: ${onlyOnMac}.`);
    const { entries, revision } = await this.words(signal);
    const spelling = comparable(word);
    const current =
      entries.find(({ text }) => comparable(text) === spelling) ??
      entries.find(({ aliases }) => aliases.some((alias) => comparable(alias) === spelling));
    if (remove) {
      if (!current) throw new Error(`${word} is not in the vocabulary.`);
      await this.client.dictation.changeVocabulary({
        action: "remove",
        id: current.id,
        expectedRevision: revision,
      });
      return [wordChange(current, undefined)];
    }
    const next = parseVocabularyWord({
      text: word,
      aliases: heardAs ? heardAs.filter((alias) => alias.trim()) : (current?.aliases ?? []),
    });
    if (!next) throw new Error("A word has 3 to 80 characters, and at most 5 wrong spellings.");
    await this.client.dictation.changeVocabulary(
      current
        ? { action: "update", id: current.id, expectedRevision: revision, ...next }
        : { action: "add", expectedRevision: revision, ...next },
    );
    const saved = (await this.words()).entries.find(
      ({ text }) => comparable(text) === comparable(next.text),
    );
    if (!saved) throw new Error("The word was not saved.");
    return current && same(wordValue(current), wordValue(saved))
      ? []
      : [wordChange(current, saved)];
  }

  /** Whether saved words do anything yet. */
  get vocabularyReady() {
    return this.settings.dictation.state?.vocabularyInstalled === true;
  }

  /**
   * Puts every setting back exactly as it was, or changes nothing: if one of them is not what he
   * left, the user changed it since.
   */
  async restore(changed: readonly ChangedSetting[], signal: AbortSignal): Promise<void> {
    const own = this.window;
    const inWindow = changed.flatMap((item) => {
      const setting = own.find(({ key }) => key === item.key);
      return setting ? [{ item, setting }] : [];
    });
    for (const { item, setting } of inWindow)
      if (!same(windowState(setting).stored, item.after)) throw changedAgain(item.label);
    const word = changed.find(({ key }) => key.startsWith(`${wordKey}/`));
    if (word) {
      await this.restoreWord(word, signal, () => changedAgain(word.label));
      return;
    }
    if (inWindow.length) {
      // Two passes: a value can be limited by another one that is not back yet.
      for (let pass = 0; pass < 2; pass++)
        for (const { item, setting } of inWindow)
          if (!same(windowState(setting).stored, item.before)) await setting.write(item.before);
      const stuck = inWindow.find(
        ({ item, setting }) => !same(windowState(setting).stored, item.before),
      );
      if (stuck) throw new Error(`${stuck.item.label} could not be put back.`);
      return;
    }
    signal.throwIfAborted();
    await this.client.settingsHelper.change({
      writes: changed.map(({ key, before, after }) => ({ key, value: before, expected: after })),
    });
  }

  private async restoreWord(
    { before, after }: ChangedSetting,
    signal: AbortSignal,
    again: () => Error,
  ) {
    const { entries, revision } = await this.words(signal);
    const now = asWord(after);
    const earlier = asWord(before);
    const current = entries.find(
      ({ text }) => comparable(text) === comparable((now ?? earlier)?.text ?? ""),
    );
    if (now ? !current || !same(wordValue(current), after) : current) throw again();
    if (!earlier && current)
      await this.client.dictation.changeVocabulary({
        action: "remove",
        id: current.id,
        expectedRevision: revision,
      });
    else if (earlier)
      await this.client.dictation.changeVocabulary(
        current
          ? { action: "update", id: current.id, expectedRevision: revision, ...earlier }
          : { action: "add", expectedRevision: revision, ...earlier },
      );
  }
}

const changedAgain = (label: string) => new Error(`${label} was changed again since, so it stays.`);

/** Several changes as one, from the oldest state to the newest. */
export function joinChanges(changes: readonly (readonly ChangedSetting[])[]): ChangedSetting[] {
  const joined = new Map<string, ChangedSetting>();
  for (const setting of changes.flat()) {
    const earlier = joined.get(setting.key);
    // The user changed it between two of his changes, and going back would skip that.
    if (earlier && !same(earlier.after, setting.before)) throw changedAgain(setting.label);
    joined.set(
      setting.key,
      earlier ? { ...setting, before: earlier.before, beforeText: earlier.beforeText } : setting,
    );
  }
  return [...joined.values()];
}

const primaryFirst = (key: string, changed: readonly ChangedSetting[]) =>
  changed.toSorted((left, right) => Number(right.key === key) - Number(left.key === key));

const wordValue = ({ text, aliases }: VocabularyWord): JsonValue => ({
  text,
  aliases: [...aliases],
});
const asWord = (value: JsonValue): VocabularyWord | undefined => {
  if (!Predicate.isObject(value) || !("text" in value)) return undefined;
  const { text, aliases } = value;
  return Predicate.isString(text) && Array.isArray(aliases)
    ? { text, aliases: aliases.map(String) }
    : undefined;
};
const wordText = (entry: VocabularyWord | undefined) =>
  !entry
    ? "Not in the vocabulary"
    : entry.aliases.length
      ? `${entry.text}, heard as ${entry.aliases.join(", ")}`
      : entry.text;
const wordChange = (
  before: VocabularyEntry | undefined,
  after: VocabularyEntry | undefined,
): ChangedSetting => ({
  // Two words are two things to put back.
  key: `${wordKey}/${comparable((after ?? before)?.text ?? "")}`,
  label: (after ?? before)?.text ?? "Custom vocabulary",
  place: wordPlace,
  before: before ? wordValue(before) : null,
  after: after ? wordValue(after) : null,
  beforeText: wordText(before),
  afterText: wordText(after),
  prose: false,
});

function parseJson(text: string): JsonValue | undefined {
  try {
    // JSON.parse only makes JSON values.
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
