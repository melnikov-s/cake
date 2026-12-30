import { Schema } from "effect";
import type { JsonValue } from "../serialization/json-contract";
import { appearanceFields } from "./appearance";
import { cakeHotkeyActionIds, cakeSettingsSectionIds } from "./cake-settings-data";

const CakeSettingsSectionId = Schema.Literals(cakeSettingsSectionIds);

export const CakeSettingsGetInput = Schema.Struct({
  section: CakeSettingsSectionId,
});

const choiceOrNull = <Value extends Schema.Constraint>(value: Value) =>
  Schema.optionalKey(Schema.NullOr(value));
const AppearanceChanges = Schema.Struct({
  theme: choiceOrNull(appearanceFields.theme),
  dynamicThemeEnabled: choiceOrNull(appearanceFields.dynamicThemeEnabled),
  darkStart: choiceOrNull(appearanceFields.darkStart),
  darkEnd: choiceOrNull(appearanceFields.darkEnd),
  blindersEnabled: choiceOrNull(appearanceFields.blindersEnabled),
  lightTheme: choiceOrNull(appearanceFields.lightTheme),
  darkTheme: choiceOrNull(appearanceFields.darkTheme),
  projectAvatarsEnabled: choiceOrNull(appearanceFields.projectAvatarsEnabled),
  sessionAvatarsEnabled: choiceOrNull(appearanceFields.sessionAvatarsEnabled),
  sidebarCharactersEnabled: choiceOrNull(appearanceFields.sidebarCharactersEnabled),
  workLogViewMode: choiceOrNull(appearanceFields.workLogViewMode),
  workLogsExpansion: choiceOrNull(appearanceFields.workLogsExpansion),
  todoListLayout: choiceOrNull(appearanceFields.todoListLayout),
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
    "Read the appearance of the device that sent the request, or the hotkeys of the Cake window.",
};

export const windowSettingsUpdateHelp = {
  topic: "settings",
  summary:
    "Change the appearance of the device that sent the request, or the hotkeys of the Cake window, and return the committed settings.",
  guidance: [
    "Call settings.window.get before updating a section. Unspecified fields remain unchanged.",
    "Appearance belongs to the device that the user's message came from, also in a chat that the Mac app controls. Cake refuses when it can't tell the device, such as in a turn that another session or a schedule started, or one with messages from several devices: tell the user what the error says to do. The result's scope says what changed: cake is Cake's own appearance, set in the Mac app and followed by other devices. device is only the named phone, browser or remote desktop; own lists the settings chosen there, and the others follow Cake. On a device, null follows Cake again. A device never changes Cake's value: say so if the user wanted it everywhere.",
    "Appearance: Dynamic Theme overrides the fallback theme while enabled. darkStart and darkEnd are local HH:mm (24-hour); equal times mean always light. These three follow or differ together. Blinders only shade chat images in effective dark mode.",
    "workLogViewMode and workLogsExpansion set how every chat shows its work logs. Settings calls expanded Compact and fully-expanded Full.",
    "todoListLayout is flat or project, for Cake Chat's To-dos.",
    "Hotkeys belong to the Mac app's window. For hotkeys, null restores the default binding and an empty string disables the shortcut.",
    "Standalone side-specific Option/Alt taps use AltRight or AltLeft (not generic Alt). The toggle-dictation-mute action is unbound by default.",
    "Backend and Pi settings use settings.list/get/update instead.",
  ],
  examples: [
    {
      input: { section: "appearance", changes: { theme: "dark" } },
      description: "Use dark mode on the device that sent the request.",
    },
  ],
};

const isAppearanceInput = Schema.is(Schema.Struct({ section: Schema.Literal("appearance") }));

/** Appearance belongs to each device, so these also act on a phone or other browser. Every other
 * window control needs the desktop app. */
export const isAppearanceControl = (command: string, input: JsonValue | undefined) =>
  command.startsWith("themes.") ||
  ((command === "settings.window.get" || command === "settings.window.update") &&
    isAppearanceInput(input));
