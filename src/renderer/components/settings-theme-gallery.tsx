import { observer } from "r-state-tree/react";
import type { ColorScheme } from "../../contracts/themes/color-theme";
import { themeKey } from "../../contracts/application/appearance";
import { SettingsFollowCake } from "./settings/settings-follow-cake";
import type { AppearanceSettingsStore } from "../stores/AppearanceSettingsStore";
import { SettingsChangeMark } from "./settings/settings-change-mark";
import { Button } from "./ui/button";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { ThemePreviewCard } from "./ui/theme-preview-card";

export const SettingsThemeGallery = observer(function SettingsThemeGallery({
  appearance,
  mode,
}: {
  appearance: AppearanceSettingsStore;
  mode: ColorScheme;
}) {
  const label = mode === "light" ? "Light" : "Dark";
  const preferred = appearance.preferredTheme(mode);
  const options = appearance.colorThemes.filter((option) => option.type === mode);
  const open = (appearance.galleryMode ?? appearance.resolvedMode) === mode;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <DisclosureTrigger
          id={`${mode}-theme-title`}
          aria-label={`${label} theme`}
          aria-controls={`${mode}-theme-gallery`}
          title={`${label} theme`}
          subtitle={`Saved: ${options.find((option) => option.choice === preferred)?.name}${appearance.resolvedMode === mode ? " (active)" : ""}`}
          open={open}
          onClick={() => appearance.browseThemes(mode)}
          className="min-w-0 flex-1 rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring"
        />
        <SettingsFollowCake
          appearance={appearance}
          setting={themeKey(mode)}
          label={`${label} theme`}
        />
        <SettingsChangeMark targetId={`${mode}-theme-title`} />
      </div>
      {open ? (
        <div
          id={`${mode}-theme-gallery`}
          role="group"
          aria-label={`${label} themes`}
          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3"
        >
          {options.map((option) => (
            <ThemePreviewCard
              key={option.choice}
              name={option.name}
              theme={option.theme}
              selected={preferred === option.choice}
              onSelect={() => appearance.setPreferredTheme(mode, option.choice)}
            />
          ))}
        </div>
      ) : null}
      {open && appearance.canRemoveTheme(preferred) ? (
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
          aria-label={`Remove ${label.toLowerCase()} theme`}
          onClick={() => appearance.removeImportedTheme(preferred)}
        >
          Remove theme
        </Button>
      ) : null}
    </div>
  );
});
