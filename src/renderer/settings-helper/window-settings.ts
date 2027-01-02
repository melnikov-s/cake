import { Schema } from "effect";
import type { AppearanceKey } from "../../contracts/application/appearance";
import { cakeHotkeyActionIds } from "../../contracts/application/cake-settings-data";
import { CakeSettingsUpdateInput } from "../../contracts/application/cake-settings-schema";
import { DictationDiscardFilters } from "../../contracts/dictation/discard-filters";
import { SpeechOutputSpeed } from "../../contracts/speech/speech-output-speed";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { formatSpeechInputSetting, speechInputControls } from "../../utils/speech-input-settings";
import { defaultHotkeyBinding, formatHotkey, hotkeyDefinitions } from "../lib/hotkeys";
import type { SettingsStore } from "../stores/SettingsStore";
import { parseHotkeyBinding } from "./hotkey-binding";
import type { HelperPlace } from "./places";

/** A setting that this window owns, behind the same Store as its control. */
export interface WindowSetting extends HelperPlace {
  readonly key: string;
  readonly label: string;
  readonly about: string;
  readonly type: string;
  readonly macOnly?: boolean;
  readonly choices?: () => readonly string[];
  /** Has to give back exactly the same state when it is written again, unless `stored` does. */
  read(): JsonValue;
  /** What to write to get this state again: null where a device follows Cake. */
  stored?(): JsonValue;
  write(value: JsonValue): void | Promise<void>;
  /** The value in the words of the control. */
  describe?(value: JsonValue): string;
}

const decode = <T>(schema: Schema.ConstraintDecoder<T, never>, value: JsonValue): T =>
  Schema.decodeUnknownSync(schema)(value);

function appearanceSettings(settings: SettingsStore): WindowSetting[] {
  const { appearance } = settings;
  const setting = (
    key: AppearanceKey,
    label: string,
    about: string,
    type: string,
    targetId: string,
    extra: Partial<WindowSetting> = {},
  ): WindowSetting => ({
    key: `appearance.${key}`,
    label,
    about:
      appearance.device === undefined
        ? about
        : `${about} ${appearance.isOwn(key) ? `Set on ${appearance.device.replace("This", "this")} only.` : "Follows Cake."}`,
    type: appearance.device === undefined ? type : `${type}, or null to follow Cake`,
    page: "appearance",
    targetId,
    read: () => appearance[key],
    ...(appearance.device === undefined
      ? null
      : { stored: () => (appearance.isOwn(key) ? appearance[key] : null) }),
    write: async (value) => {
      settings.updateSettings(
        decode(CakeSettingsUpdateInput, { section: "appearance", changes: { [key]: value } }),
      );
      await appearance.saved();
    },
    ...extra,
  });
  const theme = (key: "lightTheme" | "darkTheme", type: "light" | "dark") =>
    setting(
      key,
      type === "light" ? "Light theme" : "Dark theme",
      `The colors in ${type} mode.`,
      "theme id, see its choices",
      `${type}-theme-title`,
      {
        choices: () =>
          appearance.colorThemes
            .filter((option) => option.type === type)
            .map(({ choice, name }) => `${choice} = ${name}`),
        describe: (value) =>
          appearance.colorThemes.find(({ choice }) => choice === value)?.name ?? String(value),
      },
    );
  const time = (key: "darkStart" | "darkEnd", label: string) =>
    setting(
      key,
      label,
      "Local time for Dynamic Theme, which has to be on. Equal times mean always light.",
      "HH:mm, 24-hour",
      appearance.dynamicThemeEnabled ? "setting-dark-times" : "setting-dynamic-theme",
    );
  return [
    setting(
      "theme",
      "Theme",
      "Light, dark or like the system. Dynamic Theme overrides it while on.",
      "light|dark|system",
      "setting-theme",
    ),
    setting(
      "dynamicThemeEnabled",
      "Dynamic Theme",
      "Dark by a local schedule instead of Light, Dark or System.",
      "boolean",
      "setting-dynamic-theme",
    ),
    time("darkStart", "Dark starts"),
    time("darkEnd", "Dark ends"),
    setting(
      "blindersEnabled",
      "Blinders Mode",
      "Shades bright chat images in dark mode.",
      "boolean",
      "setting-blinders-mode",
    ),
    theme("lightTheme", "light"),
    theme("darkTheme", "dark"),
    setting(
      "projectAvatarsEnabled",
      "Project avatars",
      "Project icons in the sidebar.",
      "boolean",
      "setting-project-avatars",
    ),
    setting(
      "sessionAvatarsEnabled",
      "Session avatars",
      "Colored sidebar icons, and character avatars in chat.",
      "boolean",
      "setting-session-avatars",
    ),
    setting(
      "sidebarCharactersEnabled",
      "Show session characters",
      "Characters instead of small squares for the sessions in the sidebar.",
      "boolean",
      "setting-sidebar-characters",
    ),
    setting(
      "workLogViewMode",
      "Work-log view",
      "What work logs in a chat show.",
      "auto|diff|log",
      "setting-work-log-view",
    ),
    setting(
      "workLogsExpansion",
      "Work-log expansion",
      "How far work logs in a chat are open. Expanded shows as Compact, fully-expanded as Full.",
      "collapsed|expanded|fully-expanded",
      "setting-work-log-detail",
    ),
    setting(
      "todoListLayout",
      "To-do list layout",
      "Cake Chat's To-dos as one flat list or grouped by project. The to-do list has this control too.",
      "flat|project",
      appearance.device === undefined ? "" : "setting-todo-list-layout",
    ),
  ];
}

function hotkeySettings({ hotkeys }: SettingsStore): WindowSetting[] {
  return hotkeyDefinitions
    .filter(({ id }) => cakeHotkeyActionIds.includes(id))
    .map(({ id, label, description }) => ({
      key: `hotkeys.${id}`,
      label: `${label} shortcut`,
      about: `${description} Default: ${formatHotkey(defaultHotkeyBinding(id))}. A shortcut that another action has is taken from it.`,
      type: 'keys such as "Mod+Shift+K" (Mod is Command on a Mac), "" for none, null for the default',
      page: "hotkeys",
      targetId: `setting-hotkey-${id}`,
      read: () => hotkeys.bindings[id] ?? null,
      write: (value) => {
        const binding = decode(Schema.NullOr(Schema.String), value);
        if (binding === null) return hotkeys.reset(id);
        if (!binding.trim()) return hotkeys.clear(id);
        const parsed = parseHotkeyBinding(binding);
        if (!parsed)
          throw new Error(
            `${binding} can't be a shortcut. Use Mod, Ctrl or Alt with a key, such as Mod+Shift+K.`,
          );
        hotkeys.assign(id, parsed);
      },
      describe: (value) =>
        formatHotkey(value === null ? defaultHotkeyBinding(id) : decode(Schema.String, value)),
    }));
}

function speechInputSettings({ speechInput }: SettingsStore): WindowSetting[] {
  const shared = { page: "voice", macOnly: true } as const;
  // The other interruption settings are hidden while speech can't interrupt.
  const interruptionTarget = (targetId: string) =>
    speechInput.values.interruptions ? targetId : "setting-voice-interruptions";
  return [
    ...speechInputControls.map(
      ({ key, group, label, description, scope, min, max, step, unit }): WindowSetting => ({
        ...shared,
        key: `speechInput.${key}`,
        label,
        about: `${description} ${scope}.`,
        type: `number ${min}–${max} in steps of ${step}${unit === "percent" ? ", 1 is 100%" : `, ${unit}`}`,
        targetId:
          group === "Interruptions"
            ? interruptionTarget(`setting-voice-${key}`)
            : `setting-voice-${key}`,
        read: () => speechInput.values[key],
        write: (value) => {
          const next = decode(Schema.Finite, value);
          if (next < min || next > max) throw new Error(`${label} goes from ${min} to ${max}.`);
          speechInput.setNumber(key, next);
        },
        describe: (value) => formatSpeechInputSetting(key, decode(Schema.Finite, value)),
      }),
    ),
    {
      ...shared,
      key: "speechInput.interruptions",
      label: "Let speech interrupt answers",
      about:
        "Off by default. Then Cake keeps what the user says while the agent works or speaks, and sends it when it's their turn or when they press Send. Voice mode only.",
      type: "boolean",
      targetId: "setting-voice-interruptions",
      read: () => speechInput.values.interruptions,
      write: (value) => speechInput.setInterruptions(decode(Schema.Boolean, value)),
    },
    {
      ...shared,
      key: "speechInput.shortCommands",
      label: "Allow short interruption commands",
      about: "“Stop” and “wait” interrupt a spoken reply at once. Voice mode only.",
      type: "boolean",
      targetId: interruptionTarget("setting-voice-short-commands"),
      read: () => speechInput.values.shortCommands,
      write: (value) => speechInput.setShortCommands(decode(Schema.Boolean, value)),
    },
    {
      ...shared,
      key: "dictation.voiceSubmit",
      label: "Submit message by voice",
      about: "Sends the dictated message when the submit phrase is said on its own.",
      type: "boolean",
      targetId: "setting-dictation-voice-submit",
      read: () => speechInput.values.dictationVoiceSend,
      write: (value) => speechInput.setDictationVoiceSend(decode(Schema.Boolean, value)),
    },
    {
      ...shared,
      key: "dictation.submitPhrase",
      label: "Submit phrase",
      about: "What to say to send a dictated message. Needs Submit message by voice.",
      type: "text",
      targetId: speechInput.values.dictationVoiceSend
        ? "setting-dictation-submit-phrase"
        : "setting-dictation-voice-submit",
      read: () => speechInput.values.dictationSendPhrase,
      write: (value) =>
        speechInput.setDictationSendPhrase(
          decode(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)), value),
        ),
    },
    {
      ...shared,
      key: "dictation.discardFilters",
      label: "Discard standalone utterances",
      about:
        "Words that dictation throws away when they are all that was said, such as “um”. The value replaces the whole list, so keep the ones to keep.",
      type: "[{text, matchCase}]",
      targetId: "setting-dictation-discard-filters",
      read: () => speechInput.values.dictationDiscardFilters.map((filter) => ({ ...filter })),
      write: (value) => speechInput.setDiscardFilters(decode(DictationDiscardFilters, value)),
      describe: (value) =>
        decode(DictationDiscardFilters, value)
          .map(({ text }) => text)
          .join(", ") || "None",
    },
  ];
}

function dictationSettings({ dictation, speechInput }: SettingsStore): WindowSetting[] {
  const shared = { page: "voice", macOnly: true } as const;
  return [
    {
      ...shared,
      key: "dictation.enabled",
      label: "Dictation mode",
      about: "Speak messages, comments and answers. Needs the downloaded speech model.",
      type: "boolean",
      targetId: "setting-dictation-enabled",
      read: () => dictation.enabled,
      write: async (value) => {
        const enabled = decode(Schema.Boolean, value);
        const { state } = dictation;
        if (dictation.busy || state?.status === "installing")
          throw new Error("Dictation is busy with a download.");
        if (enabled && (!state?.supported || !state.engineAvailable || !state.modelPath))
          throw new Error(
            "Dictation needs a Mac with Apple Silicon and the downloaded Parakeet model.",
          );
        dictation.error = undefined;
        await dictation.setEnabled(enabled);
        if (dictation.error) throw new Error(dictation.error);
      },
    },
    {
      ...shared,
      key: "dictation.microphone",
      label: "Microphone",
      about: "What dictation listens to.",
      type: 'device id, see its choices, "" for the system default',
      targetId: "setting-dictation-microphone",
      choices: () => dictation.devices.map(({ id, label }) => `${id} = ${label}`),
      read: () => dictation.deviceId,
      write: (value) => {
        const id = decode(Schema.String, value);
        if (id && !dictation.devices.some((device) => device.id === id))
          throw new Error("That microphone is not connected.");
        dictation.setDevice(id);
      },
      describe: (value) =>
        value === ""
          ? "System default"
          : (dictation.devices.find(({ id }) => id === value)?.label ?? "Another microphone"),
    },
    {
      ...shared,
      key: "dictation.preventAutomaticRefocus",
      label: "Prevent automatic refocusing while dictating",
      about: "Cake leaves the focus where the user put it while dictation is listening.",
      type: "boolean",
      targetId: "setting-dictation-refocus",
      read: () => dictation.preventAutomaticRefocus,
      write: (value) => dictation.setPreventAutomaticRefocus(decode(Schema.Boolean, value)),
    },
    {
      ...shared,
      key: "dictation.voices",
      label: "Allowed voices",
      about:
        "Whose voice dictation, recordings and voice mode listen to, also on an iPad or in a browser: null for everyone, [“me”] for only the user. [] blocks both. Short answers such as “yes” can be missed unless it is null.",
      type: "null | [voice id], see its choices",
      targetId: "setting-dictation-voices",
      choices: () => [
        ...(dictation.voices.personal.length ? ["me = Only my voice"] : []),
        ...dictation.voices.others.map(({ id, name }) => `${id} = ${name}`),
      ],
      read: () => {
        const ids = speechInput.values.dictationVoiceIds;
        return ids && [...ids];
      },
      write: async (value) => {
        const ids = decode(Schema.NullOr(Schema.Array(Schema.String)), value);
        const library = dictation.voices;
        if (!(await library.ensureLoaded())) throw new Error("The voices could not be loaded.");
        if (ids?.some((id) => !library.selectableIds.includes(id)))
          throw new Error(
            "There is no sample of that voice yet. The user can add one at Allowed voices.",
          );
        if (!(await library.select(ids)))
          throw new Error(library.error ?? "The voices are being edited.");
      },
      describe: (value) =>
        value === null
          ? "Everyone"
          : JSON.stringify(value) === '["me"]'
            ? "Only my voice"
            : "Selected voices",
    },
    {
      ...shared,
      key: "dictation.textProcessingMode",
      label: "Text processing",
      about:
        "What happens to dictated text outside chat, voice mode and capture notes: raw is as recognized, utility is cleaned up by the utility model.",
      type: "raw|utility",
      targetId: "setting-text-processing",
      read: () => dictation.textProcessingMode,
      write: (value) =>
        dictation.setTextProcessingMode(decode(Schema.Literals(["raw", "utility"]), value)),
      describe: (value) => (value === "raw" ? "As recognized" : "Cleaned up"),
    },
  ];
}

function speechSettings({ speech }: SettingsStore): WindowSetting[] {
  const shared = { page: "voice", macOnly: true } as const;
  const ready = () => {
    if (!speech.settings) throw new Error("The speech settings are still loading.");
    if (speech.busy || speech.installing)
      throw new Error("The speech settings are busy with a download.");
    speech.error = undefined;
  };
  const failed = () => {
    if (speech.error) throw new Error(speech.error);
  };
  return [
    {
      ...shared,
      key: "speech.enabled",
      label: "Enable speech",
      about: "Shows the voice mode button in chat.",
      type: "boolean",
      targetId: "setting-speech-enabled",
      read: () => speech.enabled,
      write: (value) => speech.setEnabled(decode(Schema.Boolean, value)),
    },
    {
      ...shared,
      key: "speech.speed",
      label: "Speaking speed",
      about: "How fast replies are read aloud. 1 is normal.",
      type: "number 1–2",
      targetId: "setting-speech-speed",
      read: () => speech.speed,
      write: async (value) => {
        const speed = decode(SpeechOutputSpeed, value);
        ready();
        speech.speedDraft = speed;
        await speech.saveSpeed();
        failed();
      },
      describe: (value) => `${decode(Schema.Finite, value).toFixed(2)}×`,
    },
    {
      ...shared,
      key: "speech.voice",
      label: "Speaking voice",
      about: "Who reads replies aloud. Nothing speaks before the voice model is downloaded.",
      type: "null for the default | voice id, see its choices",
      targetId: "setting-speech-voice",
      choices: () =>
        speech.voiceGroups.flatMap((group) =>
          group.voices.map(
            ({ id, name, description, ready }) =>
              `${id} = ${[name, group.name, description, !ready && "not downloaded"].filter(Boolean).join(", ")}`,
          ),
        ),
      read: () => speech.voiceId ?? null,
      write: async (value) => {
        const voice = decode(Schema.NullOr(Schema.String), value);
        ready();
        if (
          voice !== null &&
          !speech.voiceGroups.some(({ voices }) => voices.some(({ id }) => id === voice))
        )
          throw new Error("There is no such voice.");
        await speech.selectVoice(voice);
        failed();
      },
      describe: (value) =>
        value === null
          ? "Default"
          : (speech.voiceGroups.flatMap(({ voices }) => voices).find(({ id }) => id === value)
              ?.name ?? "Unavailable voice"),
    },
  ];
}

const captureSizes = [1024, 1536, 2048, 3072, 4096, 8192] as const;

function desktopSettings({ screenCapture, cakeChatOverlay }: SettingsStore): WindowSetting[] {
  return [
    {
      key: "screenCapture.autoPlaceTalkAndDraw",
      label: "Open Talk & Draw on another display",
      about:
        "Open the editor on a Sidecar iPad or another external display when starting a recording by shortcut.",
      type: "boolean",
      page: "screen-capture",
      targetId: "setting-auto-place-talk-and-draw",
      macOnly: true,
      read: () => screenCapture.autoPlaceTalkAndDraw,
      write: async (value) => {
        await screenCapture.setAutoPlaceTalkAndDraw(decode(Schema.Boolean, value));
        if (screenCapture.error) throw new Error(screenCapture.error);
      },
    },
    {
      key: "screenCapture.maximumImageDimension",
      label: "Maximum image dimension",
      about: "Longest edge of a screenshot that goes into a chat, in pixels.",
      type: captureSizes.join("|"),
      page: "screen-capture",
      targetId: "setting-capture-max-dimension",
      macOnly: true,
      read: () => screenCapture.maxDimension,
      write: (value) => screenCapture.setMaxDimension(decode(Schema.Literals(captureSizes), value)),
      describe: (value) => `${String(value)}px`,
    },
    {
      key: "cakeChat.overlaySelectedText",
      label: "Bring selected text along",
      about: "The drop-down Cake Chat attaches the text that is selected in the active app.",
      type: "boolean",
      page: "cake-chat",
      targetId: "setting-cake-chat-overlay-selected-text",
      macOnly: true,
      read: () => cakeChatOverlay.captureSelectedText,
      write: async (value) => {
        await cakeChatOverlay.setCaptureSelectedText(decode(Schema.Boolean, value));
        if (cakeChatOverlay.error) throw new Error(cakeChatOverlay.error);
      },
    },
  ];
}

export const windowSettings = (settings: SettingsStore): readonly WindowSetting[] => [
  ...appearanceSettings(settings),
  ...hotkeySettings(settings),
  ...dictationSettings(settings),
  ...speechInputSettings(settings),
  ...speechSettings(settings),
  ...desktopSettings(settings),
];
