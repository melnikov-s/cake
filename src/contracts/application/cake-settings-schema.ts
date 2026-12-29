import { Schema } from "effect";
import { AppearanceMode, ColorThemeChoice } from "../themes/color-theme";
import { localThemeTimePattern } from "../themes/local-theme-time";
import { cakeHotkeyActionIds, cakeSettingsSectionIds } from "./cake-settings-data";

const CakeSettingsSectionId = Schema.Literals(cakeSettingsSectionIds);

export const CakeSettingsGetInput = Schema.Struct({
  section: CakeSettingsSectionId,
});

const LocalThemeTime = Schema.String.check(Schema.isPattern(localThemeTimePattern));
const AppearanceChanges = Schema.Struct({
  theme: Schema.optionalKey(AppearanceMode),
  dynamicThemeEnabled: Schema.optionalKey(Schema.Boolean),
  darkStart: Schema.optionalKey(LocalThemeTime),
  darkEnd: Schema.optionalKey(LocalThemeTime),
  blindersEnabled: Schema.optionalKey(Schema.Boolean),
  lightTheme: Schema.optionalKey(ColorThemeChoice),
  darkTheme: Schema.optionalKey(ColorThemeChoice),
  projectAvatarsEnabled: Schema.optionalKey(Schema.Boolean),
  sessionAvatarsEnabled: Schema.optionalKey(Schema.Boolean),
  sidebarCharactersEnabled: Schema.optionalKey(Schema.Boolean),
  workLogViewMode: Schema.optionalKey(Schema.Literals(["auto", "diff", "log"])),
  workLogsExpansion: Schema.optionalKey(
    Schema.Literals(["collapsed", "expanded", "fully-expanded"]),
  ),
}).check(
  Schema.makeFilter((changes) => Object.values(changes).some((value) => value !== undefined), {
    expected: "at least one appearance setting",
  }),
);

const HotkeyBindingChange = Schema.Struct({
  action: Schema.Literals(cakeHotkeyActionIds),
  binding: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
});

const HotkeyChanges = Schema.Struct({
  bindings: Schema.Array(HotkeyBindingChange)
    .check(Schema.isMinLength(1), Schema.isMaxLength(cakeHotkeyActionIds.length))
    .check(
      Schema.makeFilter(
        (bindings) => new Set(bindings.map((binding) => binding.action)).size === bindings.length,
        { expected: "unique hotkey actions" },
      ),
    ),
});

export const CakeSettingsUpdateInput = Schema.Union([
  Schema.Struct({ section: Schema.Literal("appearance"), changes: AppearanceChanges }),
  Schema.Struct({ section: Schema.Literal("hotkeys"), changes: HotkeyChanges }),
]);

export const windowSettingsGetHelp = {
  topic: "settings",
  summary:
    "Read one per-window settings section (appearance, hotkeys) in the Cake window showing the calling chat.",
};

export const windowSettingsUpdateHelp = {
  topic: "settings",
  summary:
    "Patch one per-window settings section in the Cake window showing the calling chat and return its committed settings.",
  guidance: [
    "Call settings.window.get before updating a section. Unspecified fields remain unchanged.",
    "Appearance: Dynamic Theme overrides the fallback theme while enabled. darkStart and darkEnd are local HH:mm (24-hour); equal times mean always light. Blinders only shade chat images in effective dark mode.",
    "workLogViewMode and workLogsExpansion set how every chat shows its work logs. Settings calls expanded Compact and fully-expanded Full.",
    "For hotkeys, null restores the default binding and an empty string disables the shortcut.",
    "Standalone side-specific Option/Alt taps use AltRight or AltLeft (not generic Alt). The toggle-dictation-mute action is unbound by default.",
    "Backend and Pi settings use settings.list/get/update instead.",
  ],
  examples: [
    {
      input: { section: "appearance", changes: { theme: "dark" } },
      description: "Use Cake's dark appearance in this window.",
    },
  ],
};
