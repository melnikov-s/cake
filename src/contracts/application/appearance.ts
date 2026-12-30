import { Option, Schema, Struct } from "effect";
import type { JsonObject, JsonValue } from "../serialization/json-contract";
import {
  AppearanceMode,
  ColorThemeChoice,
  ImportedColorTheme,
  type ColorScheme,
} from "../themes/color-theme";
import {
  defaultDarkEnd,
  defaultDarkStart,
  localThemeTimePattern,
} from "../themes/local-theme-time";
import { DEFAULT_TODO_LIST_LAYOUT, TodoListLayout } from "./application-data";

const LocalThemeTime = Schema.String.check(Schema.isPattern(localThemeTimePattern));

export const appearanceFields = {
  theme: AppearanceMode,
  dynamicThemeEnabled: Schema.Boolean,
  darkStart: LocalThemeTime,
  darkEnd: LocalThemeTime,
  blindersEnabled: Schema.Boolean,
  lightTheme: ColorThemeChoice,
  darkTheme: ColorThemeChoice,
  projectAvatarsEnabled: Schema.Boolean,
  sessionAvatarsEnabled: Schema.Boolean,
  sidebarCharactersEnabled: Schema.Boolean,
  workLogViewMode: Schema.Literals(["auto", "diff", "log"]),
  workLogsExpansion: Schema.Literals(["collapsed", "expanded", "fully-expanded"]),
  todoListLayout: TodoListLayout,
} as const;

const AppearanceValues = Schema.Struct(appearanceFields);
export interface AppearanceValues extends Schema.Schema.Type<typeof AppearanceValues> {}
export type AppearanceKey = keyof AppearanceValues;

export const defaultAppearanceValues: AppearanceValues = {
  theme: "system",
  dynamicThemeEnabled: false,
  darkStart: defaultDarkStart,
  darkEnd: defaultDarkEnd,
  blindersEnabled: false,
  lightTheme: "bundled:cake-light",
  darkTheme: "bundled:cake-dark",
  projectAvatarsEnabled: true,
  sessionAvatarsEnabled: true,
  sidebarCharactersEnabled: false,
  workLogViewMode: "auto",
  workLogsExpansion: "collapsed",
  todoListLayout: DEFAULT_TODO_LIST_LAYOUT,
};
export const appearanceKeys: readonly AppearanceKey[] = Struct.keys(defaultAppearanceValues);

export const scheduleKeys = ["dynamicThemeEnabled", "darkStart", "darkEnd"] as const;
/** The schedule is one setting: times from one place and the switch from another mean nothing. */
export const settingKeys = (key: AppearanceKey): readonly AppearanceKey[] =>
  scheduleKeys.some((member) => member === key) ? scheduleKeys : [key];

/** A missing key was never set here, which differs from a key set to the value it would have. */
const AppearanceChoices = Schema.Struct({
  theme: Schema.optionalKey(appearanceFields.theme),
  dynamicThemeEnabled: Schema.optionalKey(appearanceFields.dynamicThemeEnabled),
  darkStart: Schema.optionalKey(appearanceFields.darkStart),
  darkEnd: Schema.optionalKey(appearanceFields.darkEnd),
  blindersEnabled: Schema.optionalKey(appearanceFields.blindersEnabled),
  lightTheme: Schema.optionalKey(appearanceFields.lightTheme),
  darkTheme: Schema.optionalKey(appearanceFields.darkTheme),
  projectAvatarsEnabled: Schema.optionalKey(appearanceFields.projectAvatarsEnabled),
  sessionAvatarsEnabled: Schema.optionalKey(appearanceFields.sessionAvatarsEnabled),
  sidebarCharactersEnabled: Schema.optionalKey(appearanceFields.sidebarCharactersEnabled),
  workLogViewMode: Schema.optionalKey(appearanceFields.workLogViewMode),
  workLogsExpansion: Schema.optionalKey(appearanceFields.workLogsExpansion),
  todoListLayout: Schema.optionalKey(appearanceFields.todoListLayout),
});
export interface AppearanceChoices extends Schema.Schema.Type<typeof AppearanceChoices> {}

/** What Cake or one device has chosen, with the themes that were imported there. */
export const Appearance = Schema.Struct({
  values: AppearanceChoices,
  importedThemes: Schema.Array(ImportedColorTheme),
});
export interface Appearance extends Schema.Schema.Type<typeof Appearance> {}
export const emptyAppearance: Appearance = { values: {}, importedThemes: [] };

export const CakeAppearance = Schema.Struct({ revision: Schema.Int, appearance: Appearance });
export interface CakeAppearance extends Schema.Schema.Type<typeof CakeAppearance> {}

export const AppearanceChange = Schema.Struct({
  values: Schema.optionalKey(AppearanceChoices),
  addTheme: Schema.optionalKey(ImportedColorTheme),
  removeTheme: Schema.optionalKey(ColorThemeChoice),
});
export interface AppearanceChange extends Schema.Schema.Type<typeof AppearanceChange> {}

export class AppearanceChangeError extends Schema.TaggedError<AppearanceChangeError>()(
  "AppearanceChangeError",
  { message: Schema.String },
) {}

/** Reads each saved value on its own, so that one that is unknown here doesn't lose the others. */
export function readAppearance(
  values: JsonObject,
  importedThemes: JsonValue | undefined,
): Appearance {
  const themes: readonly unknown[] = Array.isArray(importedThemes) ? importedThemes : [];
  return {
    values: Object.fromEntries(
      appearanceKeys.flatMap((key) => {
        const field: Schema.ConstraintDecoder<unknown, never> = appearanceFields[key];
        return Option.toArray(Schema.decodeUnknownOption(field)(values[key])).map(
          (value) => [key, value] as const,
        );
      }),
    ),
    importedThemes: themes.flatMap((theme) =>
      Option.toArray(Schema.decodeUnknownOption(ImportedColorTheme)(theme)),
    ),
  };
}

export const importedChoice = (theme: ImportedColorTheme): ColorThemeChoice =>
  `imported:${theme.id}`;
export const themeKey = (mode: ColorScheme) => (mode === "light" ? "lightTheme" : "darkTheme");

export const withoutChoices = (
  values: AppearanceChoices,
  keys: readonly AppearanceKey[],
): AppearanceChoices =>
  Object.fromEntries(
    Object.entries(values).filter(([key]) => !keys.some((removed) => removed === key)),
  );

/** Applies the same way in the backend and in the window that shows it before it is saved. */
export function changeAppearance(current: Appearance, change: AppearanceChange): Appearance {
  const { values, addTheme, removeTheme } = change;
  let next = current;
  if (addTheme && !next.importedThemes.some(({ id }) => id === addTheme.id))
    next = { ...next, importedThemes: [...next.importedThemes, addTheme] };
  if (removeTheme)
    next = {
      values: withoutChoices(
        next.values,
        (["lightTheme", "darkTheme"] as const).filter((key) => next.values[key] === removeTheme),
      ),
      importedThemes: next.importedThemes.filter((theme) => importedChoice(theme) !== removeTheme),
    };
  return values ? { ...next, values: { ...next.values, ...values } } : next;
}
