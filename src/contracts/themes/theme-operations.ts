import { Schema } from "effect";
import { appearanceKeys } from "../application/appearance";
import {
  AppearanceMode,
  ColorThemeChoice,
  ImportedColorTheme,
  VsCodeThemeSource,
} from "./color-theme";

/** Whose appearance this is: Cake's own, or one device's with the settings chosen there. */
const appearanceScopeFields = {
  scope: Schema.Literals(["cake", "device"]),
  device: Schema.optionalKey(Schema.String),
  own: Schema.optionalKey(Schema.Array(Schema.Literals(appearanceKeys))),
};
const ColorScheme = Schema.Literals(["light", "dark"]);
const ThemeSummary = Schema.Struct({
  choice: ColorThemeChoice,
  name: Schema.NonEmptyString,
  type: ColorScheme,
});
const ThemeDetail = Schema.Struct({
  ...ThemeSummary.fields,
  theme: Schema.Union([ColorScheme, ImportedColorTheme]),
});
export const ThemeState = Schema.Struct({
  appearance: AppearanceMode,
  dynamicThemeEnabled: Schema.Boolean,
  systemColorScheme: ColorScheme,
  lightTheme: ColorThemeChoice,
  darkTheme: ColorThemeChoice,
  effective: ThemeSummary,
  ...appearanceScopeFields,
});
export interface ThemeState extends Schema.Schema.Type<typeof ThemeState> {}

const name = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200));
export const ThemeAddInput = Schema.Union([
  Schema.Struct({ name, theme: VsCodeThemeSource }),
  Schema.Struct({
    name,
    entry: Schema.NonEmptyString,
    files: Schema.Record(Schema.String, Schema.String),
  }),
]);
export type ThemeAddInput = Schema.Schema.Type<typeof ThemeAddInput>;
export const ThemeApplyInput = Schema.Struct({
  choice: ColorThemeChoice,
  application: Schema.Literals(["now", "when-active"]),
});
export interface ThemeApplyInput extends Schema.Schema.Type<typeof ThemeApplyInput> {}

const commonGuidance = [
  "Acts on the device that the user's message came from: the Mac app, or a phone or browser. Refused when Cake can't tell which one that is. state.scope says which: cake is Cake's own appearance, which other devices follow; device is only the named one. own lists the settings chosen there, and the others follow Cake. Never edit settings files.",
  "Themes saved in the Mac app can be chosen on every device. A theme added on a device is saved only there. settings.window.update with null follows Cake again.",
  "Use exact choice IDs from list/read/add, not display names. Custom names may repeat; add creates a new ID and never overwrites a theme. Only saved themes can be read or applied.",
  "State reports saved Light/Dark slots, fallback appearance (Light/Dark/System), whether Dynamic Theme is on, OS scheme, and the effective live theme. Cake and embedded editors use the existing shared live theme projection; this is not an editor-render acknowledgement.",
  "A persistence failure is not success and can leave live in-memory changes. Read back before retrying; add always creates a new theme.",
];

export const themeOperationDefinitions = {
  "themes.list": {
    command: "themes.list",
    args: Schema.Struct({}),
    output: Schema.Struct({ themes: Schema.Array(ThemeSummary), state: ThemeState }),
    scope: "global",
    discovery: {
      topic: "themes",
      summary: "List saved bundled/custom Cake themes and the effective appearance on this device.",
      guidance: commonGuidance,
    },
  },
  "themes.read": {
    command: "themes.read",
    args: Schema.Struct({ choice: ColorThemeChoice }),
    output: Schema.Struct({ theme: ThemeDetail, state: ThemeState }),
    scope: "global",
    discovery: {
      topic: "themes",
      summary: "Read one saved theme by exact choice ID, including palette and syntax data.",
      guidance: [
        ...commonGuidance,
        "Cake Light/Dark return their built-in mode string; other themes return full normalized palette and syntax data.",
      ],
    },
  },
  "themes.add": {
    command: "themes.add",
    args: ThemeAddInput,
    output: Schema.Struct({ theme: ThemeDetail, state: ThemeState }),
    scope: "global",
    discovery: {
      topic: "themes",
      summary:
        "Create/add/import a named custom theme from validated palette or VS Code color-theme data, without applying it.",
      guidance: [
        ...commonGuidance,
        "Supply name and theme palette/syntax. Keys use VS Code roles; colors are hex. Missing roles use defaults; type is light/dark or inferred.",
        "Alternatively supply name, entry, and files:{relativePath:JSON/JSONC text}. Includes resolve only within those supplied files. No filesystem reads, downloads, or extension code execution. A package manifest is not a color theme.",
        "Add only saves. For 'create and apply', use the returned theme.choice with themes.apply application:now, then verify its returned effective state.",
      ],
      examples: [
        {
          input: {
            name: "Halloween",
            theme: {
              type: "dark",
              colors: {
                "editor.background": "#191322",
                "editor.foreground": "#f4e6d5",
                "button.background": "#ed8a27",
                "button.foreground": "#191322",
              },
            },
          },
        },
      ],
    },
  },
  "themes.apply": {
    command: "themes.apply",
    args: ThemeApplyInput,
    output: Schema.Struct({
      theme: ThemeDetail,
      previous: ThemeState,
      state: ThemeState,
      visible: Schema.Boolean,
    }),
    scope: "global",
    discovery: {
      topic: "themes",
      summary:
        "Select a saved theme for its Light/Dark slot, explicitly applying now or only when that mode is active.",
      guidance: [
        ...commonGuidance,
        "application: now shows the theme, turning off Dynamic Theme and switching Light/Dark only if needed; when-active selects its slot only. Opposite slot stays unchanged.",
        "when-active saves the theme's own slot without changing Light/Dark/System appearance. It is visible now only if that mode is active. Check visible and state.effective; never claim an inactive-slot selection is visible.",
        "Use settings.window.update section:appearance changes:{theme:system|light|dark} to change the fallback independently of selected themes. To override a running schedule, also set dynamicThemeEnabled:false.",
      ],
      examples: [{ input: { choice: "bundled:nord", application: "now" } }],
    },
  },
} as const;

export type ThemeCommand = keyof typeof themeOperationDefinitions;
export type ThemeControlSuccess = {
  [K in ThemeCommand]: { ok: true; command: K } & Schema.Schema.Type<
    (typeof themeOperationDefinitions)[K]["output"]
  >;
}[ThemeCommand];
export type ThemeList = Schema.Schema.Type<
  (typeof themeOperationDefinitions)["themes.list"]["output"]
>;
export type ThemeRead = Schema.Schema.Type<
  (typeof themeOperationDefinitions)["themes.read"]["output"]
>;
export type ThemeApply = Schema.Schema.Type<
  (typeof themeOperationDefinitions)["themes.apply"]["output"]
>;

export const themeControlOutput = (definition: (typeof themeOperationDefinitions)[ThemeCommand]) =>
  Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(true),
      command: Schema.Literal(definition.command),
      ...definition.output.fields,
    }),
    Schema.Struct({
      ok: Schema.Literal(false),
      command: Schema.optionalKey(Schema.String),
      error: Schema.String,
    }),
  ]);
