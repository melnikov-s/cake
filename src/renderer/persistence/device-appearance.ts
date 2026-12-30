import { Option, Schema } from "effect";
import { effect } from "r-state-tree";
import {
  emptyAppearance,
  importedChoice,
  readAppearance,
  type Appearance,
} from "../../contracts/application/appearance";
import { jsonObjectSchema, type JsonObject } from "../../contracts/serialization/json-contract";
import type { ColorScheme } from "../../contracts/themes/color-theme";
import { cakeThemeTokens } from "../../utils/vscode-theme";
import type { AppearanceSettingsStore } from "../stores/AppearanceSettingsStore";

/** What was chosen in this browser. It belongs to the device, whoever is signed in. */
const ownKey = "cake.browser.appearance.v1";
/** Cake's appearance as it was last seen, for the time until the connection says it again. */
const followedKey = "cake.browser.followed-appearance.v1";
/** What public/assets/first-paint-*.js reads. */
const firstPaintKey = "cake.browser.first-paint.v1";

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(jsonObjectSchema));
const isJsonObject = Schema.is(jsonObjectSchema);

function read(storage: Storage, key: string): Appearance | undefined {
  const saved: JsonObject | undefined = Option.getOrUndefined(decodeStored(storage.getItem(key)));
  return saved && isJsonObject(saved.values)
    ? readAppearance(saved.values, saved.importedThemes)
    : undefined;
}

export const savedDeviceAppearance = (storage: Storage) => ({
  own: read(storage, ownKey),
  followed: read(storage, followedKey),
});

function loadingColors(appearance: AppearanceSettingsStore, mode: ColorScheme) {
  const choice = appearance.preferredTheme(mode);
  const theme = appearance.colorThemes.find((option) => option.choice === choice)?.theme;
  if (!theme || theme === "light" || theme === "dark") return undefined;
  const tokens = cakeThemeTokens(theme);
  const page = tokens["--background"];
  const ink = tokens["--foreground"];
  // The same mixes as styles.css makes from these tokens.
  const chassis =
    mode === "light"
      ? `color-mix(in oklab, ${tokens["--sidebar"]} 92%, ${ink} 8%)`
      : `color-mix(in oklab, ${page} 66%, black 34%)`;
  return {
    "--page": page,
    "--ink": ink,
    "--quiet": tokens["--muted-foreground"],
    "--chassis": chassis,
    "--panel":
      mode === "light"
        ? `color-mix(in oklab, ${page} 62%, ${tokens["--sidebar"]} 38%)`
        : `color-mix(in oklab, ${page} 58%, ${chassis} 42%)`,
    "--line": `color-mix(in oklab, ${ink} ${mode === "light" ? 10 : 9}%, transparent)`,
  };
}

/** Saves this browser's own choices at once, and what the next page needs before it is connected.
 * Another tab's changes apply here too. */
export function keepDeviceAppearance(
  appearance: AppearanceSettingsStore,
  storage: Storage,
  reportError: (error: unknown) => void,
) {
  const write = (key: string, content: string) => {
    if (storage.getItem(key) !== content) storage.setItem(key, content);
  };
  const stops = [
    effect(() => {
      const { own } = appearance;
      const chosen = Object.keys(own.values).length > 0 || own.importedThemes.length > 0;
      try {
        // Nothing was ever chosen here, so there is nothing to remember.
        if (chosen || storage.getItem(ownKey) !== null) write(ownKey, JSON.stringify(own));
      } catch (error) {
        reportError(error);
      }
    }),
    effect(() => {
      const { followed, dynamicThemeEnabled, darkStart, darkEnd, theme } = appearance;
      const inUse = (["light", "dark"] as const).flatMap((mode) => [
        appearance.preferredTheme(mode),
        followed.values[mode === "light" ? "lightTheme" : "darkTheme"],
      ]);
      try {
        write(
          followedKey,
          JSON.stringify({
            values: followed.values,
            importedThemes: followed.importedThemes.filter((item) =>
              inUse.includes(importedChoice(item)),
            ),
          }),
        );
        write(
          firstPaintKey,
          JSON.stringify({
            mode: theme,
            ...(dynamicThemeEnabled ? { schedule: [darkStart, darkEnd] } : null),
            light: loadingColors(appearance, "light"),
            dark: loadingColors(appearance, "dark"),
          }),
        );
      } catch {
        // Only the next page's first moment depends on these.
      }
    }),
  ];
  const onStorage = ({ key, storageArea }: StorageEvent) => {
    // `key` is null when the browser cleared everything.
    if (storageArea === storage && (key === ownKey || key === null))
      appearance.applyOwnAppearance(read(storage, ownKey) ?? emptyAppearance);
  };
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("storage", onStorage);
    for (const stop of stops) stop();
  };
}
