import type { AppearanceKey, AppearanceValues } from "./appearance";

export const cakeSettingsSectionIds = ["appearance", "hotkeys"] as const;
export type CakeSettingsSectionId = (typeof cakeSettingsSectionIds)[number];

export const cakeHotkeyActionIds = [
  "new-session",
  "toggle-agent-editor",
  "open-editor",
  "open-changes",
  "toggle-browser",
  "toggle-terminal",
  "new-terminal-tab",
  "toggle-sidebar",
  "toggle-session-tree",
  "return-to-project-chat",
  "history-back",
  "history-forward",
  "next-active-session",
  "previous-active-session",
  "show-ui-hints",
  "toggle-work-logs",
  "cycle-work-log-view",
  "open-hovered-message",
  "scroll-to-bottom",
  "toggle-dictation-mute",
  "open-settings",
] as const;

export type CakeHotkeyActionId = (typeof cakeHotkeyActionIds)[number];

/** What an appearance change in a window applies to. */
export type AppearanceScope =
  | { readonly scope: "cake" }
  | {
      readonly scope: "device";
      /** The device's name in Settings. */
      readonly device: string;
      /** The settings chosen there. The others follow Cake. */
      readonly own: readonly AppearanceKey[];
    };

/** `null` drops the device's own choice, so that it follows Cake again. */
export type AppearanceUpdate = {
  readonly [Key in AppearanceKey]?: AppearanceValues[Key] | null;
};

interface CakeHotkeySetting {
  readonly action: CakeHotkeyActionId;
  readonly label: string;
  readonly description: string;
  readonly defaultBinding: string;
  readonly binding: string;
  readonly customized: boolean;
}

interface CakeHotkeySettings {
  readonly bindings: readonly CakeHotkeySetting[];
}

export type CakeSettingsSectionView =
  | ({ readonly section: "appearance"; readonly settings: AppearanceValues } & AppearanceScope)
  | {
      readonly section: "hotkeys";
      readonly settings: CakeHotkeySettings;
      readonly scope: "window";
    };

export type CakeSettingsUpdate =
  | {
      readonly section: "appearance";
      readonly changes: AppearanceUpdate;
    }
  | {
      readonly section: "hotkeys";
      readonly changes: {
        readonly bindings: readonly {
          readonly action: CakeHotkeyActionId;
          /** null restores the default; an empty string disables the shortcut. */
          readonly binding: string | null;
        }[];
      };
    };
