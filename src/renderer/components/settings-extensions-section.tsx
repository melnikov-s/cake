import { MetaList } from "./ui/meta-list";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { observer } from "r-state-tree/react";
import type { ProviderSettingsStore } from "../stores/ProviderSettingsStore";
import { SettingsToggle } from "./settings/settings-toggle";
import { Button } from "./ui/button";
import { LoadingSpinner } from "./ui/loading-state";

export const SettingsExtensionsSection = observer(function SettingsExtensionsSection({
  providers,
}: {
  providers: ProviderSettingsStore;
}) {
  return (
    <SettingsSection
      titleId="extensions-title"
      title="Automatic extensions"
      actions={
        <Button
          variant="outline"
          size="sm"
          disabled={providers.extensionsLoading || Boolean(providers.extensionUpdateId)}
          onClick={() => void providers.loadExtensions()}
        >
          Refresh extensions
        </Button>
      }
    >
      {providers.extensionsLoading && <LoadingSpinner label="Loading extensions" />}
      <SettingsGroup>
        {providers.extensionSources.length === 0 && !providers.extensionsLoading ? (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">No discovered extensions.</p>
        ) : (
          providers.extensionSources.map((extension) => (
            <SettingsToggle
              key={extension.id}
              label={extension.name}
              description={
                extension.source === "builtin" ? (
                  "Pi built-in extension"
                ) : (
                  <MetaList items={[extension.source, <code key="path">{extension.path}</code>]} />
                )
              }
              checked={extension.enabled}
              disabled={providers.extensionsLoading || Boolean(providers.extensionUpdateId)}
              onChange={(enabled) => void providers.setExtensionEnabled(extension.id, enabled)}
            />
          ))
        )}
      </SettingsGroup>
    </SettingsSection>
  );
});
