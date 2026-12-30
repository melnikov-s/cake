import { child, createStore, observable, snapshot, Store } from "r-state-tree";
import {
  changeAppearance,
  defaultAppearanceValues,
  emptyAppearance,
  importedChoice,
  scheduleKeys,
  settingKeys,
  themeKey,
  withoutChoices,
  type Appearance,
  type AppearanceChange,
  type AppearanceChoices,
  type AppearanceKey,
  type AppearanceValues,
  type CakeAppearance,
} from "../../contracts/application/appearance";
import type {
  AppearanceUpdate,
  AppearanceScope,
} from "../../contracts/application/cake-settings-data";
import type { TodoListLayout } from "../../contracts/application/application-data";
import type {
  AppearanceMode,
  ColorScheme,
  ColorThemeChoice,
} from "../../contracts/themes/color-theme";
import type {
  ThemeAddInput,
  ThemeApplyInput,
  ThemeState,
} from "../../contracts/themes/theme-operations";
import { bundledColorThemes, type ColorThemeOption } from "../../utils/bundled-color-themes";
import { parseVsCodeTheme } from "../../utils/vscode-theme";
import type {
  WorkLogViewMode,
  WorkLogsExpansion,
} from "../../contracts/conversations/session-contract";

import { localThemeTimePattern } from "../../contracts/themes/local-theme-time";
import { describeError } from "../lib/error-details";
import { scheduledColorScheme, watchDynamicTheme } from "../lib/dynamic-theme";
import { ClientContext } from "./context/ClientContext";
import { ToastContext } from "./context/ToastContext";
import { LeftToolbarSettingsStore } from "./LeftToolbarSettingsStore";

export interface AppearanceSettingsStoreProps {
  /** The name of the device this window runs on, if it is not a window of Cake's own computer. Such
   * a device keeps its own choices and follows Cake for the rest. */
  device?: string;
}

/** Shows Cake's appearance, or on another device Cake's with the device's own choices on top. */
export class AppearanceSettingsStore extends Store<AppearanceSettingsStoreProps> {
  constructor(props: AppearanceSettingsStore["props"]) {
    super(props);
    this.effect(() => {
      if (!this.dynamicThemeEnabled || !globalThis.window) return;
      const start = this.darkStart;
      const end = this.darkEnd;
      return watchDynamicTheme((now) => {
        this.scheduledMode = scheduledColorScheme(now, start, end);
      });
    });
  }

  @child get leftToolbar(): LeftToolbarSettingsStore {
    return createStore(LeftToolbarSettingsStore);
  }

  /** Cake's appearance as the backend last said it. */
  private cake: Appearance = emptyAppearance;
  private cakeRevision = -1;
  /** Changes to Cake's appearance that are shown and still being saved. */
  private pending: readonly AppearanceChange[] = [];
  private saves: Promise<void> = Promise.resolve();
  /** What was chosen on this device. Stays empty in a window of Cake's own computer. */
  // An object of its own, because restoring a snapshot writes into it.
  @snapshot own: Appearance = { values: {}, importedThemes: [] };
  private scheduledMode: ColorScheme | undefined = undefined;
  systemColorScheme: ColorScheme = "light";
  galleryMode: ColorScheme | "closed" | undefined = undefined;
  selectedMode: ColorScheme | undefined = undefined;
  importError: string | undefined = undefined;
  importing = false;
  themeSource: ReadonlyMap<string, string> | undefined = undefined;
  readonly themeEntries: string[] = observable([]);
  selectedEntry = "";
  /** Import-session deduplication only; rendered choices live in importedThemes. */
  private readonly importedEntries = observable(new Map<string, ColorThemeChoice>());
  /** Cake's appearance with the changes that this window is saving. */
  get followed(): Appearance {
    return this.pending.reduce(changeAppearance, this.cake);
  }

  get colorThemes(): readonly ColorThemeOption[] {
    const { importedThemes } = this.followed;
    return [
      ...bundledColorThemes,
      ...[
        ...importedThemes,
        ...this.own.importedThemes.filter(({ id }) => !importedThemes.some((t) => t.id === id)),
      ].map((theme): ColorThemeOption => ({
        choice: importedChoice(theme),
        name: theme.name,
        type: theme.type,
        theme,
      })),
    ];
  }

  /** The device's own choices, without a theme that was removed from Cake since. */
  private get chosen(): AppearanceChoices {
    return withoutChoices(
      this.own.values,
      (["lightTheme", "darkTheme"] as const).filter(
        (key) => !this.colorThemes.some(({ choice }) => choice === this.own.values[key]),
      ),
    );
  }

  get values(): AppearanceValues {
    const values = { ...defaultAppearanceValues, ...this.followed.values, ...this.chosen };
    // A mode chosen on the device would do nothing under a schedule that it only follows.
    return this.isOwn("theme") && !this.isOwn("dynamicThemeEnabled")
      ? { ...values, dynamicThemeEnabled: false }
      : values;
  }

  get device() {
    return this.props.device;
  }

  /** Whether this setting was chosen on this device instead of following Cake. */
  isOwn(key: AppearanceKey) {
    return Object.hasOwn(this.chosen, key);
  }

  get scope(): AppearanceScope {
    return this.device === undefined
      ? { scope: "cake" }
      : {
          scope: "device",
          device: this.device,
          // SAFETY: the keys of AppearanceChoices.
          own: Object.keys(this.chosen) as AppearanceKey[],
        };
  }

  get theme() {
    return this.values.theme;
  }
  get dynamicThemeEnabled() {
    return this.values.dynamicThemeEnabled;
  }
  get darkStart() {
    return this.values.darkStart;
  }
  get darkEnd() {
    return this.values.darkEnd;
  }
  get blindersEnabled() {
    return this.values.blindersEnabled;
  }
  get lightTheme() {
    return this.values.lightTheme;
  }
  get darkTheme() {
    return this.values.darkTheme;
  }
  get projectAvatarsEnabled() {
    return this.values.projectAvatarsEnabled;
  }
  get sessionAvatarsEnabled() {
    return this.values.sessionAvatarsEnabled;
  }
  get sidebarCharactersEnabled() {
    return this.values.sidebarCharactersEnabled;
  }
  get workLogViewMode() {
    return this.values.workLogViewMode;
  }
  get workLogsExpansion() {
    return this.values.workLogsExpansion;
  }
  get todoListLayout() {
    return this.values.todoListLayout;
  }

  applyCakeAppearance({ revision, appearance }: CakeAppearance) {
    // A window of Cake's own computer also hears back from its changes, which can be the newer.
    if (this.device === undefined && revision < this.cakeRevision) return;
    this.cakeRevision = revision;
    this.cake = appearance;
  }

  /** Replaces the device's own choices, such as with those another tab has saved. */
  applyOwnAppearance(own: Appearance) {
    this.own = own;
  }

  /** Resolves when the change just made is saved, and rejects when it could not be. */
  saved() {
    return this.saves;
  }

  private change(change: AppearanceChange) {
    if (this.device !== undefined) {
      this.own = changeAppearance(this.own, change);
      return;
    }
    const client = ClientContext.consume(this)!;
    this.pending = [...this.pending, change];
    const save = this.saves
      .catch(() => undefined)
      .then(async () => {
        try {
          const saved = await client.application.changeAppearance(change, { signal: this.signal });
          if (!this.signal.aborted) this.applyCakeAppearance(saved);
        } finally {
          if (!this.signal.aborted) this.pending = this.pending.filter((item) => item !== change);
        }
      });
    this.saves = save;
    save.catch((error: unknown) => {
      if (this.signal.aborted) return;
      // Reported here, so it must not fail a later wait such as the one before the window closes.
      if (this.saves === save) this.saves = Promise.resolve();
      ToastContext.consume(this)?.show({
        tone: "error",
        title: "Could not save appearance",
        message: describeError(error).message,
      });
    });
  }

  private choose(values: AppearanceChoices) {
    const schedule = scheduleKeys.some((key) => Object.hasOwn(values, key));
    this.change({
      values:
        this.device !== undefined && schedule
          ? {
              dynamicThemeEnabled: this.dynamicThemeEnabled,
              darkStart: this.darkStart,
              darkEnd: this.darkEnd,
              ...values,
            }
          : values,
    });
  }

  /** Drops this device's own choice, so that the setting has Cake's value again. */
  follow(key: AppearanceKey) {
    if (this.device === undefined)
      throw new Error("This window sets Cake's own appearance, so it has nothing to follow.");
    this.selectedMode = undefined;
    if (key === "theme") this.galleryMode = undefined;
    this.own = { ...this.own, values: withoutChoices(this.own.values, settingKeys(key)) };
  }

  /** Several settings at once, as agents change them. `null` follows Cake again. */
  update(changes: AppearanceUpdate) {
    const entries = Object.entries(changes).filter(([, value]) => value !== undefined);
    // SAFETY: the entries of AppearanceUpdate, split into its nulls and its values.
    const values = Object.fromEntries(
      entries.filter(([, value]) => value !== null),
    ) as AppearanceChoices;
    for (const mode of ["light", "dark"] as const) {
      const choice = values[themeKey(mode)];
      if (choice !== undefined) this.requireTheme(mode, choice);
    }
    for (const [key, value] of entries) {
      if (value !== null) continue;
      // SAFETY: the keys of AppearanceUpdate.
      this.follow(key as AppearanceKey);
    }
    if (!Object.keys(values).length) return;
    this.selectedMode = undefined;
    if (values.theme) this.galleryMode = values.theme === "system" ? undefined : values.theme;
    this.choose(values);
  }

  get themeState(): ThemeState {
    const active = this.activeColorTheme;
    const option = this.colorThemes.find((option) => option.theme === active);
    const mode =
      active === "light" || active === "dark" ? active : (active?.type ?? this.resolvedMode);
    const choice = option?.choice ?? `bundled:cake-${mode}`;
    return {
      appearance: this.theme,
      dynamicThemeEnabled: this.dynamicThemeEnabled,
      systemColorScheme: this.systemColorScheme,
      lightTheme: this.lightTheme,
      darkTheme: this.darkTheme,
      ...this.scope,
      effective: {
        choice,
        name: option?.name ?? (mode === "light" ? "Cake Light" : "Cake Dark"),
        type: mode,
      },
    };
  }

  listSavedThemes() {
    return {
      themes: this.colorThemes.map(({ choice, name, type }) => ({ choice, name, type })),
      state: this.themeState,
    };
  }

  readSavedTheme(choice: ColorThemeChoice) {
    const theme = this.colorThemes.find((option) => option.choice === choice);
    if (!theme)
      throw new Error(`Unknown saved theme: ${choice}. Use themes.list for exact choice IDs.`);
    return { theme, state: this.themeState };
  }

  addTheme(input: ThemeAddInput) {
    const entry = "theme" in input ? "theme.json" : input.entry;
    const files =
      "theme" in input
        ? new Map([[entry, JSON.stringify(input.theme)]])
        : new Map(Object.entries(input.files));
    const theme = { ...parseVsCodeTheme(entry, files, crypto.randomUUID()), name: input.name };
    this.change({ addTheme: theme });
    return this.readSavedTheme(`imported:${theme.id}`);
  }

  applySavedTheme(input: ThemeApplyInput) {
    const { theme } = this.readSavedTheme(input.choice);
    const previous = this.themeState;
    const show = input.application === "now" && this.resolvedMode !== theme.type;
    this.choose({
      [themeKey(theme.type)]: theme.choice,
      ...(show ? { theme: theme.type } : null),
      // On a device that only follows the schedule, its own mode already ends it.
      ...(show && this.dynamicThemeEnabled && (!this.device || this.isOwn("dynamicThemeEnabled"))
        ? { dynamicThemeEnabled: false }
        : null),
    });
    this.selectedMode = show ? undefined : theme.type;
    if (show) this.galleryMode = theme.type;
    const state = this.themeState;
    return { theme, previous, state, visible: state.effective.choice === theme.choice };
  }

  get documentMode(): AppearanceMode {
    return (this.dynamicThemeEnabled ? this.scheduledMode : undefined) ?? this.theme;
  }

  get resolvedMode(): ColorScheme {
    return this.documentMode === "system" ? this.systemColorScheme : this.documentMode;
  }

  get shadeChatImages(): boolean {
    return this.blindersEnabled && this.resolvedMode === "dark";
  }

  preferredTheme(mode: ColorScheme) {
    return mode === "light" ? this.lightTheme : this.darkTheme;
  }

  get activeColorTheme() {
    const choice = this.preferredTheme(this.resolvedMode);
    return this.colorThemes.find((theme) => theme.choice === choice)?.theme;
  }

  get activeCustomTheme() {
    const theme = this.activeColorTheme;
    return theme === "light" || theme === "dark" ? undefined : theme;
  }

  get selectionMessage() {
    if (!this.selectedMode || this.selectedMode === this.resolvedMode) return undefined;
    const label = this.selectedMode === "light" ? "Light" : "Dark";
    return `This theme will apply when ${label} mode is active.`;
  }

  setSystemColorScheme(scheme: ColorScheme) {
    this.systemColorScheme = scheme;
  }

  browseThemes(mode: ColorScheme) {
    this.galleryMode = (this.galleryMode ?? this.resolvedMode) === mode ? "closed" : mode;
  }

  async importThemeFiles(files: readonly File[]) {
    if (this.importing) return;
    this.themeSource = undefined;
    this.themeEntries.splice(0);
    this.importedEntries.clear();
    this.importing = true;
    this.importError = undefined;
    try {
      const source = new Map<string, string>();
      for (const file of files) {
        if (!/\.jsonc?$/i.test(file.name)) continue;
        const content = await file.text();
        if (this.signal.aborted) return;
        source.set(file.webkitRelativePath || file.name, content);
      }
      this.themeSource = source;
      this.themeEntries.splice(
        0,
        this.themeEntries.length,
        ...[...source.keys()].filter((path) => !path.endsWith("package.json")),
      );
      if (!this.themeEntries.length)
        throw new Error("Choose a VS Code color-theme JSON/JSONC file or folder.");
      const entry = this.themeEntries[0];
      if (entry) this.importEntry(entry);
    } catch (error) {
      this.importError = error instanceof Error ? error.message : String(error);
    } finally {
      this.importing = false;
    }
  }

  importEntry(entry: string) {
    this.selectedEntry = entry;
    this.importError = undefined;
    try {
      const savedChoice = this.importedEntries.get(entry);
      const savedTheme = this.colorThemes.find((option) => option.choice === savedChoice);
      if (savedTheme) {
        this.setPreferredTheme(savedTheme.type, savedTheme.choice);
        this.galleryMode = savedTheme.type;
        return;
      }
      const theme = parseVsCodeTheme(entry, this.themeSource ?? new Map(), crypto.randomUUID());
      const choice: ColorThemeChoice = `imported:${theme.id}`;
      this.change({ addTheme: theme });
      this.importedEntries.set(entry, choice);
      this.setPreferredTheme(theme.type, choice);
      this.galleryMode = theme.type;
    } catch (error) {
      this.importError = error instanceof Error ? error.message : String(error);
    }
  }

  /** A device can only remove what was imported on it. */
  canRemoveTheme(choice: ColorThemeChoice) {
    const { importedThemes } = this.device === undefined ? this.followed : this.own;
    return importedThemes.some((theme) => importedChoice(theme) === choice);
  }

  removeImportedTheme(choice: ColorThemeChoice) {
    if (!this.canRemoveTheme(choice)) return;
    this.change({ removeTheme: choice });
    this.selectedMode = undefined;
  }

  setTheme(theme: AppearanceMode) {
    this.choose({ theme });
    this.selectedMode = undefined;
    this.galleryMode = theme === "system" ? undefined : theme;
  }

  private requireTheme(mode: ColorScheme, choice: ColorThemeChoice) {
    if (!this.colorThemes.some((option) => option.choice === choice && option.type === mode))
      throw new Error(`Choose an available ${mode} theme.`);
  }

  setPreferredTheme(mode: ColorScheme, choice: ColorThemeChoice) {
    this.requireTheme(mode, choice);
    this.choose({ [themeKey(mode)]: choice });
    this.selectedMode = mode;
  }

  setBlindersEnabled(enabled: boolean) {
    this.choose({ blindersEnabled: enabled });
  }

  setDynamicThemeEnabled(enabled: boolean) {
    this.choose({ dynamicThemeEnabled: enabled });
  }

  setDarkTime(boundary: "start" | "end", time: string) {
    if (localThemeTimePattern.test(time))
      this.choose(boundary === "start" ? { darkStart: time } : { darkEnd: time });
  }

  setProjectAvatarsEnabled(enabled: boolean) {
    this.choose({ projectAvatarsEnabled: enabled });
  }

  setSessionAvatarsEnabled(enabled: boolean) {
    this.choose({ sessionAvatarsEnabled: enabled });
  }

  setSidebarCharactersEnabled(enabled: boolean) {
    this.choose({ sidebarCharactersEnabled: enabled });
  }

  setWorkLogViewMode(mode: WorkLogViewMode) {
    this.choose({ workLogViewMode: mode });
  }

  setWorkLogsExpansion(expansion: WorkLogsExpansion) {
    this.choose({ workLogsExpansion: expansion });
  }

  setTodoListLayout(layout: TodoListLayout) {
    this.choose({ todoListLayout: layout });
  }
}
