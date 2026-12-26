import { Schema } from "effect";
import type {
  ChatConfiguration,
  ModelOption,
  ThinkingLevel,
} from "../../contracts/conversations/session-contract";
import { isEffortOption } from "../../contracts/models/model-options";

type OptionField = NonNullable<ModelOption["options"]>[number];
type OptionValue = Schema.Schema.Type<typeof Schema.Json>;

/** What a model lets the user set. Pi states levels and Fast mode, an integration its options. */
export interface ModelCapabilities {
  readonly thinkingLevels?: readonly ThinkingLevel[];
  readonly fastMode?: boolean;
  readonly options?: ModelOption["options"];
}

export interface ModelSettingValues {
  readonly thinkingLevel: ThinkingLevel;
  readonly fastMode: boolean;
  readonly options?: ChatConfiguration["options"];
}

/** One row of the model dialog, whatever the model runs on. */
export interface ModelSetting {
  readonly id: string;
  readonly label: string;
  readonly help?: string;
  readonly control: "choice" | "switch" | "text" | "number" | "secret";
  /** Empty while the user leaves it to the model. */
  readonly value: string;
  readonly choices?: readonly { readonly value: string; readonly label: string }[];
  /** How leaving it alone reads. A setting without this always has a value. */
  readonly unset?: string;
  /** The value's label, if the model no longer offers that choice. */
  readonly unavailable?: string;
  change(value: string): ModelSettingValues;
}

export const effortLabel = (level: string = "off") =>
  `${level.charAt(0).toUpperCase()}${level.slice(1)}`;

export function optionText(value: OptionValue) {
  if (value === true) return "On";
  if (value === false) return "Off";
  return Schema.is(Schema.String)(value) ? value : JSON.stringify(value);
}

/** How hard an integration's model thinks: what the agent reports, otherwise what the user chose.
 * If neither says, it is the default, and Cake does not guess which level that is. */
export function effortSummary(
  fields: ModelOption["options"],
  options: ChatConfiguration["options"],
  reported?: ChatConfiguration["options"],
) {
  const field = fields?.find(({ id }) => isEffortOption(id));
  const id = field?.id ?? Object.keys({ ...options, ...reported }).find(isEffortOption);
  if (id === undefined) return undefined;
  const label = field?.label ?? "Effort";
  const value = reported?.[id] ?? options?.[id] ?? field?.default;
  if (value == null) return { id, label, text: `Default ${label.toLowerCase()}` };
  const text = optionText(value);
  return Schema.is(Schema.String)(value)
    ? { id, label, text: effortLabel(text) }
    : { id, label, text: `${label} ${text.toLowerCase()}` };
}

const unavailableChoice = (
  value: string,
  choices: NonNullable<ModelSetting["choices"]>,
  label = value,
) => (value && !choices.some((choice) => choice.value === value) ? label : undefined);

function piEffort(
  levels: readonly ThinkingLevel[],
  values: ModelSettingValues,
): ModelSetting | undefined {
  // A model that cannot reason still lists "off".
  if (levels.every((level) => level === "off")) return undefined;
  const choices = levels.map((level) => ({ value: level, label: effortLabel(level) }));
  return {
    id: "effort",
    label: "Effort",
    control: "choice",
    value: values.thinkingLevel,
    choices,
    unavailable: unavailableChoice(
      values.thinkingLevel,
      choices,
      effortLabel(values.thinkingLevel),
    ),
    change: (value) => ({
      ...values,
      thinkingLevel: levels.find((level) => level === value) ?? values.thinkingLevel,
    }),
  };
}

function optionSetting(
  field: OptionField,
  values: ModelSettingValues,
  effort = false,
): ModelSetting {
  const text = (value: OptionValue) =>
    effort && Schema.is(Schema.String)(value) ? effortLabel(value) : optionText(value);
  const current = values.options?.[field.id];
  const value = current == null ? "" : String(current);
  const setting = {
    id: `option:${field.id}`,
    label: effort ? "Effort" : field.label,
    value,
    unset: field.default == null ? "Default" : `Default (${text(field.default)})`,
    change(next: string) {
      const options = { ...values.options };
      if (next === "") delete options[field.id];
      else
        options[field.id] =
          field.type === "number"
            ? Number(next)
            : field.type === "boolean"
              ? next === "true"
              : next;
      return { ...values, options };
    },
  };
  if (field.type === "select" || field.type === "boolean") {
    const choices =
      field.type === "boolean"
        ? [true, false].map((choice) => ({ value: String(choice), label: optionText(choice) }))
        : (field.choices ?? []).map((choice) => ({ value: choice, label: text(choice) }));
    return {
      ...setting,
      control: "choice",
      choices,
      unavailable: unavailableChoice(value, choices, text(value)),
    };
  }
  return {
    ...setting,
    control: field.type === "number" ? "number" : field.secret ? "secret" : "text",
  };
}

/** The settings of a model in the order they are shown: effort, Fast mode, then its own options. */
export function describeModelSettings(
  { thinkingLevels = [], fastMode, options = [] }: ModelCapabilities,
  values: ModelSettingValues,
) {
  const effortField = options.find(({ id, type }) => type === "select" && isEffortOption(id));
  const effort =
    piEffort(thinkingLevels, values) ??
    (effortField?.choices?.length ? optionSetting(effortField, values, true) : undefined);
  const fast: ModelSetting | undefined = fastMode
    ? {
        id: "fast-mode",
        label: "Fast mode",
        help: "Uses priority processing for this model.",
        control: "switch",
        value: String(values.fastMode),
        change: (value) => ({ ...values, fastMode: value === "true" }),
      }
    : undefined;
  return {
    effort,
    settings: [
      ...(effort ? [effort] : []),
      ...(fast ? [fast] : []),
      ...options
        .filter((field) => field !== effortField)
        .map((field) => optionSetting(field, values)),
    ],
  };
}
