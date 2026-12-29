import { useEffect, useLayoutEffect } from "react";
import { applyDocumentTheme, useSystemColorTheme } from "../lib/resolved-color-theme";
import type { RootStore } from "../stores/RootStore";

export function useAppDocument(root: RootStore, title = root.extensionUiStore.title) {
  const settings = root.settingsStore;
  const appearance = settings.appearance;
  const systemTheme = useSystemColorTheme();
  useLayoutEffect(() => {
    appearance.setSystemColorScheme(systemTheme);
  }, [appearance, systemTheme]);
  const mode = appearance.documentMode;
  const customTheme = appearance.activeCustomTheme;
  useLayoutEffect(() => {
    applyDocumentTheme(mode, customTheme);
    return () => applyDocumentTheme("system");
  }, [mode, customTheme]);
  useEffect(() => {
    document.title = title ? `${title} · Cake` : "Cake";
  }, [title]);
}
