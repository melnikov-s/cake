import { Schema } from "effect";
import type { JsonObject } from "../serialization/json-contract";

/**
 * The little guy in Settings. The model runs in the backend, and its tools run in the window that
 * asked, because only that window has the appearance, hotkey and voice settings and can show them.
 */

const text = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum));
const words = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));

export const HELPER_MESSAGE_LIMIT = 4_000;
/** Enough for any follow-up. Older turns are dropped first. */
export const HELPER_TURN_LIMIT = 40;

const say = Schema.optionalKey(text(1_000));

export const settingsHelperTools = {
  change_setting: Schema.Struct({ key: words(200), value: Schema.Json, say }),
  read_setting: Schema.Struct({ key: words(200) }),
  show_setting: Schema.Struct({ key: words(200), say }),
  change_word: Schema.Struct({
    word: words(80),
    heardAs: Schema.optionalKey(Schema.Array(text(80)).check(Schema.isMaxLength(5))),
    remove: Schema.optionalKey(Schema.Boolean),
    say,
  }),
  put_back: Schema.Struct({ change: words(20), say }),
} as const;
export type SettingsHelperToolName = keyof typeof settingsHelperTools;

const call = <Name extends SettingsHelperToolName>(name: Name) =>
  Schema.Struct({ tool: Schema.Literal(name), input: settingsHelperTools[name] });

export const SettingsHelperCall = Schema.Union([
  call("change_setting"),
  call("read_setting"),
  call("show_setting"),
  call("change_word"),
  call("put_back"),
]);
export type SettingsHelperCall = typeof SettingsHelperCall.Type;

export const SettingsHelperCallResult = Schema.Struct({
  ok: Schema.Boolean,
  /** For the model. */
  text: text(100_000),
  /** What the model asked to say is true now, so it need not be asked again. */
  done: Schema.optionalKey(Schema.Boolean),
});
export interface SettingsHelperCallResult extends Schema.Schema.Type<
  typeof SettingsHelperCallResult
> {}

/** One setting as it is while the user asks. */
export const SettingsHelperRow = Schema.Struct({
  key: words(200),
  label: text(200),
  section: text(100),
  about: text(2_000),
  type: text(4_000),
  value: Schema.Json,
  /** Why he can only show it. */
  showOnly: Schema.optionalKey(text(300)),
});
export interface SettingsHelperRow extends Schema.Schema.Type<typeof SettingsHelperRow> {}

export const SettingsHelperTurn = Schema.Struct({
  role: Schema.Literals(["user", "helper"]),
  text: text(HELPER_MESSAGE_LIMIT),
  /** What he changed in this turn, with the words that a follow-up needs. */
  changes: Schema.optionalKey(Schema.Array(text(1_000)).check(Schema.isMaxLength(50))),
});
export interface SettingsHelperTurn extends Schema.Schema.Type<typeof SettingsHelperTurn> {}

export const SettingsHelperAsk = Schema.Struct({
  askId: words(64),
  message: words(HELPER_MESSAGE_LIMIT),
  conversation: Schema.Array(SettingsHelperTurn).check(Schema.isMaxLength(HELPER_TURN_LIMIT)),
  settings: Schema.Array(SettingsHelperRow).check(Schema.isMaxLength(400)),
});
export interface SettingsHelperAsk extends Schema.Schema.Type<typeof SettingsHelperAsk> {}

export const SettingsHelperAnswer = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("Answered"), text: Schema.String }),
  Schema.Struct({ _tag: Schema.Literal("NoModel"), reason: Schema.String }),
]);
export type SettingsHelperAnswer = typeof SettingsHelperAnswer.Type;

/** A setting with a backend authority, whole. */
export const BackendSetting = Schema.Struct({
  key: Schema.String,
  category: Schema.String,
  label: Schema.String,
  description: Schema.String,
  type: Schema.String,
  value: Schema.Json,
  default: Schema.Json,
  /** What to write to get exactly this state again. A prompt can be unset, which reads as text. */
  stored: Schema.Json,
});
export interface BackendSetting extends Schema.Schema.Type<typeof BackendSetting> {}

export const BackendSettingWrite = Schema.Struct({
  key: Schema.String,
  value: Schema.Json,
  /** Refuses the write if the setting is not in this state any more. */
  expected: Schema.optionalKey(Schema.Json),
});
export interface BackendSettingWrite extends Schema.Schema.Type<typeof BackendSettingWrite> {}

export class SettingsHelperError extends Schema.TaggedError<SettingsHelperError>()(
  "SettingsHelperError",
  { message: Schema.String },
) {}

interface SettingsHelperToolGuide {
  readonly description: string;
  readonly properties: JsonObject;
  readonly required: string[];
}
type SettingsHelperToolGuides = {
  readonly [Name in SettingsHelperToolName]: SettingsHelperToolGuide;
};

/** The schema of a call, for the model. `value` depends on the setting, so it stays open. */
export const settingsHelperToolGuides: SettingsHelperToolGuides = {
  change_setting: {
    description:
      "Change one setting. value replaces the whole value, in the setting's type. The user sees the change at once and can undo it.",
    properties: {
      key: { type: "string" },
      value: { description: "The new value, as JSON of the setting's type." },
      say: {
        type: "string",
        description: "What you tell the user once it worked. Then you need no reply.",
      },
    },
    required: ["key", "value"],
  },
  read_setting: {
    description:
      "Read one setting in full: the whole text, its default, what it does and its choices.",
    properties: { key: { type: "string" } },
    required: ["key"],
  },
  show_setting: {
    description: "Open the place of a setting and point at it, without changing it.",
    properties: {
      key: { type: "string" },
      say: {
        type: "string",
        description: "What you tell the user there. Then you need no reply.",
      },
    },
    required: ["key"],
  },
  change_word: {
    description:
      "Teach dictation a word or phrase, or correct or remove one. heardAs are the wrong spellings that dictation writes instead; it replaces the earlier ones.",
    properties: {
      word: { type: "string", description: "The right spelling, 3 to 80 characters." },
      heardAs: { type: "array", items: { type: "string" }, maxItems: 5 },
      remove: { type: "boolean" },
      say: {
        type: "string",
        description: "What you tell the user once it worked. Then you need no reply.",
      },
    },
    required: ["word"],
  },
  put_back: {
    description:
      "Undo one of your changes: the setting gets exactly the value it had before. Your later changes to it go back too. Refused if it was changed again since.",
    properties: {
      change: { type: "string", description: "The number of the change, such as c2." },
      say: {
        type: "string",
        description: "What you tell the user once it worked. Then you need no reply.",
      },
    },
    required: ["change"],
  },
};
