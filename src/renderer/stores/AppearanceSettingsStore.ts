import { child, createStore, observable, snapshot, Store } from "r-state-tree";
import type {
  AppearanceMode,
  ColorScheme,
  ColorThemeChoice,
  ImportedColorTheme,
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

import {
  defaultDarkStart,
  defaultDarkEnd,
  localThemeTimePattern,
} from "../../contracts/themes/local-theme-time";
import { scheduledColorScheme, watchDynamicTheme } from "../lib/dynamic-theme";
import { LeftToolbarSettingsStore } from "./LeftToolbarSettingsStore";

/** Owns window appearance and shared work-log presentation preferences. */
export class AppearanceSettingsStore extends Store<Record<string, never>> {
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

  @snapshot theme: AppearanceMode = "system";
  @snapshot dynamicThemeEnabled = false;
  @snapshot darkStart = defaultDarkStart;
  @snapshot darkEnd = defaultDarkEnd;
  @snapshot blindersEnabled = false;
  private scheduledMode: ColorScheme | undefined = undefined;
  @snapshot lightTheme: ColorThemeChoice = "bundled:cake-light";
  @snapshot darkTheme: ColorThemeChoice = "bundled:cake-dark";
  @snapshot importedThemes: ImportedColorTheme[] = observable([]);
  systemColorScheme: ColorScheme = "light";
  galleryMode: ColorScheme | "closed" | undefined = undefined;
  selectedMode: ColorScheme | undefined = undefined;
  importError: string | undefined = undefined;
  importing = false;
  themeSource: ReadonlyMap<string, string> | undefined = undefined;
  themeEntries: string[] = observable([]);
  selectedEntry = "";
  /** Import-session deduplication only; rendered choices live in importedThemes. */
  private readonly importedEntries = observable(new Map<string, ColorThemeChoice>());
  @snapshot projectAvatarsEnabled = true;
  @snapshot sessionAvatarsEnabled = true;
  @snapshot conversationIdentityEnabled = true;
  @snapshot sidebarCharactersEnabled = false;
  @snapshot workLogViewMode: WorkLogViewMode = "auto";
  @snapshot workLogsExpansion: WorkLogsExpansion = "collapsed";

  get colorThemes(): readonly ColorThemeOption[] {
    return [
      ...bundledColorThemes,
      ...this.importedThemes.map((theme): ColorThemeOption => ({
        choice: `imported:${theme.id}`,
        name: theme.name,
        type: theme.type,
        theme,
      })),
    ];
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
    this.importedThemes.push(theme);
    return this.readSavedTheme(`imported:${theme.id}`);
  }

  applySavedTheme(input: ThemeApplyInput) {
    const { theme } = this.readSavedTheme(input.choice);
    const previous = this.themeState;
    this.setPreferredTheme(theme.type, theme.choice);
    if (input.application === "now" && this.resolvedMode !== theme.type) {
      this.setDynamicThemeEnabled(false);
      this.setTheme(theme.type);
    }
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
      this.importedThemes.push(theme);
      this.importedEntries.set(entry, choice);
      this.setPreferredTheme(theme.type, choice);
      this.galleryMode = theme.type;
    } catch (error) {
      this.importError = error instanceof Error ? error.message : String(error);
    }
  }

  removeImportedTheme(choice: ColorThemeChoice) {
    const index = this.importedThemes.findIndex((theme) => `imported:${theme.id}` === choice);
    if (index < 0) return;
    this.importedThemes.splice(index, 1);
    if (choice === this.lightTheme) this.lightTheme = "bundled:cake-light";
    if (choice === this.darkTheme) this.darkTheme = "bundled:cake-dark";
    this.selectedMode = undefined;
  }

  setTheme(theme: AppearanceMode) {
    this.selectedMode = undefined;
    this.theme = theme;
    this.galleryMode = theme === "system" ? undefined : theme;
  }

  setPreferredTheme(mode: ColorScheme, choice: ColorThemeChoice) {
    if (!this.colorThemes.some((option) => option.choice === choice && option.type === mode))
      throw new Error(`Choose an available ${mode} theme.`);
    if (mode === "light") this.lightTheme = choice;
    else this.darkTheme = choice;
    this.selectedMode = mode;
  }

  setBlindersEnabled(enabled: boolean) {
    this.blindersEnabled = enabled;
  }

  setDynamicThemeEnabled(enabled: boolean) {
    this.dynamicThemeEnabled = enabled;
  }

  setDarkTime(boundary: "start" | "end", time: string) {
    if (!localThemeTimePattern.test(time)) return;
    if (boundary === "start") this.darkStart = time;
    else this.darkEnd = time;
  }

  setProjectAvatarsEnabled(enabled: boolean) {
    this.projectAvatarsEnabled = enabled;
  }

  setSessionAvatarsEnabled(enabled: boolean) {
    this.sessionAvatarsEnabled = enabled;
  }

  setConversationIdentityEnabled(enabled: boolean) {
    this.conversationIdentityEnabled = enabled;
  }

  setSidebarCharactersEnabled(enabled: boolean) {
    this.sidebarCharactersEnabled = enabled;
  }

  setWorkLogViewMode(mode: WorkLogViewMode) {
    this.workLogViewMode = mode;
  }

  setWorkLogsExpansion(expansion: WorkLogsExpansion) {
    this.workLogsExpansion = expansion;
  }
}
