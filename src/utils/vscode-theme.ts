import { Option, Schema } from "effect";
import { parse, type ParseError } from "jsonc-parser";
import { VsCodeThemeSource, type ImportedColorTheme } from "../contracts/themes/color-theme";

function sourcePath(path: string) {
  const parts: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw new Error("Theme include is outside the selected source.");
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

export function parseVsCodeTheme(
  entry: string,
  files: ReadonlyMap<string, string>,
  id: string,
): ImportedColorTheme {
  const visiting = new Set<string>();
  function load(path: string): ImportedColorTheme {
    path = sourcePath(path);
    if (visiting.has(path)) throw new Error(`Circular theme include: ${path}`);
    const text = files.get(path);
    if (text === undefined)
      throw new Error(`Missing include: ${path}. Import its containing folder.`);
    const errors: ParseError[] = [];
    const raw: unknown = parse(text, errors, { allowTrailingComma: true });
    if (errors.length) throw new Error(`Invalid JSON/JSONC in ${path}.`);
    const decoded = Schema.decodeUnknownOption(VsCodeThemeSource)(raw);
    if (Option.isNone(decoded))
      throw new Error(
        `Invalid VS Code color theme: ${path}. Expected hex colors and tokenColors rules (not a .tmTheme path).`,
      );
    const data = decoded.value;
    if (!data.include && !data.colors && !data.tokenColors && !data.semanticTokenColors)
      throw new Error(
        `No theme color data in ${path}. Choose a color-theme JSON file, not package.json.`,
      );
    visiting.add(path);
    const base = data.include
      ? load(sourcePath(`${path.slice(0, path.lastIndexOf("/") + 1)}${data.include}`))
      : undefined;
    visiting.delete(path);
    const colors = { ...base?.colors };
    for (const [key, value] of Object.entries(data.colors ?? {})) {
      if (value === null) delete colors[key];
      else colors[key] = value;
    }
    const background = colors["editor.background"];
    const inferred = background && colorLightness(background) > 0.5 ? "light" : "dark";
    return {
      id,
      name:
        data.name?.trim() ||
        path
          .split("/")
          .pop()
          ?.replace(/\.jsonc?$/i, "") ||
        "Imported theme",
      type: data.type
        ? data.type === "light" || data.type === "hcLight"
          ? "light"
          : "dark"
        : (base?.type ?? inferred),
      colors,
      tokenColors: [...(base?.tokenColors ?? []), ...(data.tokenColors ?? [])],
      semanticTokenColors: { ...base?.semanticTokenColors, ...data.semanticTokenColors },
      semanticHighlighting: data.semanticHighlighting ?? base?.semanticHighlighting ?? true,
    };
  }
  return load(entry);
}

function hexChannels(hex: string) {
  const digits = hex.slice(1);
  const full = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join("") : digits;
  const channel = (offset: number) =>
    offset < full.length ? parseInt(full.slice(offset, offset + 2), 16) / 255 : 1;
  return [channel(0), channel(2), channel(4), channel(6)] as const;
}

function colorLightness(hex: string) {
  const [r, g, b] = hexChannels(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Flattens a possibly translucent color onto an opaque surface, keeping its visible hue. */
export function opaqueColorOver(color: string, surface: string) {
  const [r, g, b, alpha] = hexChannels(color);
  const base = hexChannels(surface);
  return `#${[r, g, b]
    .map((channel, index) =>
      Math.round((channel * alpha + base[index]! * (1 - alpha)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** WCAG contrast ratio between two opaque colors. */
export function contrastRatio(color: string, surface: string) {
  const luminance = (hex: string) => {
    const [r, g, b] = hexChannels(hex).map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [light, dark] = [luminance(color), luminance(surface)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

function mixHex(color: string, target: string, amount: number) {
  const channels = hexChannels(color);
  const destination = hexChannels(target);
  return `#${channels
    .map((channel, index) =>
      Math.round((index === 3 ? channel : channel + (destination[index]! - channel) * amount) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .slice(0, channels[3] < 1 ? 4 : 3)
    .join("")}`;
}

/** Keep the source-list surface distinct without replacing a theme's palette or alpha.
 * Some editor themes deliberately use the same canvas for editor and sidebar;
 * Cake's conversation hierarchy needs a small tonal step in either appearance. */
function sidebarSurface(
  color: string,
  background: string,
  foreground: string,
  type: "light" | "dark",
) {
  const channels = hexChannels(color);
  const alpha = channels[3];
  if (alpha === 0) return color;
  const distinct = (candidate: string) => {
    const visible = opaqueColorOver(candidate, background);
    return (
      (type === "light"
        ? colorLightness(visible) < colorLightness(background)
        : colorLightness(visible) > colorLightness(background)) &&
      contrastRatio(visible, background) >= 1.06
    );
  };
  if (distinct(color)) return color;
  for (let step = 1; step <= 100; step++) {
    const candidate = mixHex(color, foreground, step / 100);
    if (distinct(candidate)) return candidate;
  }
  return color;
}

function attentionInk(color: string, canvas: string, composer: string) {
  const ink = opaqueColorOver(color, canvas);
  const cap = opaqueColorOver(composer, canvas);
  const minContrast = (candidate: string) =>
    Math.min(contrastRatio(candidate, canvas), contrastRatio(candidate, cap));
  const endpoint = minContrast("#000") >= minContrast("#fff") ? "#000" : "#fff";
  // Give the translucent strip, hover fill and badge tint headroom without changing the
  // imported warning swatch used by other indicators.
  const target = Math.min(6.25, minContrast(endpoint));
  for (let step = 0; step < 100; step++) {
    const candidate = mixHex(ink, endpoint, step / 100);
    if (minContrast(candidate) >= target) return candidate;
  }
  return endpoint;
}

/** Missing roles use the existing light/dark CSS defaults; derived roles follow imported surfaces. */
type CakeThemeTokens = Record<`--${string}`, string>;

export function cakeThemeTokens(theme: ImportedColorTheme) {
  const c = theme.colors;
  const tokens: CakeThemeTokens = {};
  const roles = {
    background: ["editor.background"],
    foreground: ["editor.foreground", "foreground"],
    card: ["editorWidget.background", "editor.background"],
    "card-foreground": ["editorWidget.foreground", "editor.foreground", "foreground"],
    popover: ["menu.background", "editorWidget.background", "editor.background"],
    "popover-foreground": ["menu.foreground", "editor.foreground", "foreground"],
    primary: ["button.background"],
    "primary-foreground": ["button.foreground"],
    secondary: ["button.secondaryBackground", "sideBar.background"],
    "secondary-foreground": ["button.secondaryForeground", "editor.foreground", "foreground"],
    muted: ["input.background", "sideBar.background"],
    "muted-foreground": ["descriptionForeground"],
    ring: ["focusBorder"],
    border: ["panel.border", "widget.border", "sideBar.border"],
    input: ["input.border", "panel.border"],
    sidebar: ["sideBar.background", "editor.background"],
    "sidebar-foreground": ["sideBar.foreground", "foreground", "editor.foreground"],
    "sidebar-hover": ["list.hoverBackground"],
    "sidebar-active": ["list.activeSelectionBackground", "list.inactiveSelectionBackground"],
    "sidebar-selection-foreground": ["list.activeSelectionForeground"],
    composer: ["input.background", "editor.background"],
    "composer-foreground": ["input.foreground", "editor.foreground", "foreground"],
    success: ["testing.iconPassed", "gitDecoration.addedResourceForeground"],
    attention: ["editorWarning.foreground"],
    warning: ["editorWarning.foreground"],
    destructive: ["errorForeground", "editorError.foreground"],
    selection: ["editor.selectionBackground"],
  };
  for (const [role, keys] of Object.entries(roles)) {
    const value = keys.map((key) => c[key]).find(Boolean);
    if (value) tokens[`--${role}`] = value;
  }
  const bg = c["editor.background"] ?? (theme.type === "dark" ? "#1e1e1e" : "#ffffff");
  const fg =
    c["editor.foreground"] ?? c.foreground ?? (theme.type === "dark" ? "#d4d4d4" : "#333333");
  tokens["--background"] = bg;
  tokens["--foreground"] = fg;
  tokens["--card"] ??= bg;
  tokens["--card-foreground"] ??= fg;
  tokens["--popover"] ??= bg;
  tokens["--popover-foreground"] ??= fg;
  const authoredSidebar = tokens["--sidebar"] ?? bg;
  tokens["--sidebar"] = sidebarSurface(authoredSidebar, bg, fg, theme.type);
  tokens["--sidebar-foreground"] ??= fg;
  if (tokens["--sidebar"] !== authoredSidebar) {
    const sidebarText = tokens["--sidebar-foreground"];
    const surface = opaqueColorOver(tokens["--sidebar"], bg);
    const minimum = Math.min(4.5, contrastRatio(sidebarText, opaqueColorOver(authoredSidebar, bg)));
    // A tonal correction must not make an upstream theme's source-list text harder to read.
    for (let step = 0; step <= 100; step++) {
      const candidate = mixHex(sidebarText, theme.type === "light" ? "#000" : "#fff", step / 100);
      if (contrastRatio(candidate, surface) >= minimum) {
        tokens["--sidebar-foreground"] = candidate;
        break;
      }
    }
  }
  tokens["--composer"] ??= bg;
  tokens["--composer-foreground"] ??= fg;
  if (tokens["--attention"])
    tokens["--attention-ink"] = attentionInk(tokens["--attention"], bg, tokens["--composer"]);
  tokens["--primary"] ??= fg;
  tokens["--primary-foreground"] ??= c["button.background"]
    ? colorLightness(c["button.background"]) > 0.5
      ? "#111111"
      : "#ffffff"
    : bg;
  tokens["--secondary"] ??= `color-mix(in srgb, ${fg} 9%, ${bg})`;
  tokens["--secondary-foreground"] ??= fg;
  tokens["--muted"] ??= tokens["--secondary"];
  tokens["--border"] ??= `color-mix(in srgb, ${fg} 20%, ${bg})`;
  tokens["--input"] ??= tokens["--border"];
  tokens["--sidebar-selection-foreground"] ??= c["list.activeSelectionBackground"]
    ? colorLightness(c["list.activeSelectionBackground"]) > 0.5
      ? "#111111"
      : "#ffffff"
    : fg;
  // A quiet tint of the theme foreground keeps chat distinct without borrowing a possibly translucent selection.
  tokens["--user-message"] = `color-mix(in srgb, ${fg} 9%, ${bg})`;
  tokens["--user-message-foreground"] = fg;
  tokens["--muted-foreground"] ??= `color-mix(in srgb, ${fg} 72%, ${bg})`;
  // Focus borders are often faint or translucent rings; accent is drawn as text, dots and fills.
  const accent = [
    c.focusBorder,
    c["textLink.foreground"],
    c["button.background"],
    c["terminal.ansiBlue"],
    c["progressBar.background"],
  ].find(
    (color) =>
      color &&
      hexChannels(color)[3] === 1 &&
      contrastRatio(color, bg) >= 3 &&
      contrastRatio(color, tokens["--sidebar"]!) >= 3,
  );
  if (accent) {
    tokens["--accent"] = accent;
    // An accent the theme already chose keeps its button text; a substituted one gets readable text.
    const authored = c.focusBorder ?? c["textLink.foreground"] ?? c["button.background"];
    tokens["--accent-foreground"] =
      accent === authored && c["button.foreground"]
        ? c["button.foreground"]
        : contrastRatio("#111111", accent) >= contrastRatio("#ffffff", accent)
          ? "#111111"
          : "#ffffff";
  } else {
    tokens["--accent"] = tokens["--sidebar-foreground"]!;
    tokens["--accent-foreground"] = bg;
  }
  // Soft error colors still need readable labels on filled destructive actions.
  if (tokens["--destructive"]) {
    const destructive = opaqueColorOver(tokens["--destructive"], bg);
    tokens["--destructive-foreground"] =
      contrastRatio("#111111", destructive) >= contrastRatio("#ffffff", destructive)
        ? "#111111"
        : "#ffffff";
  }
  tokens["--sidebar-hover"] ??= `color-mix(in srgb, ${fg} 7%, var(--sidebar))`;
  tokens["--sidebar-active"] ??= `color-mix(in srgb, ${fg} 13%, var(--sidebar))`;
  return tokens;
}
