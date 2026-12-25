import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { WidgetPackageSettingsStore } from "../stores/WidgetPackageSettingsStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Callout } from "./ui/callout";
import { Badge } from "./ui/badge";

export const SettingsWidgetPackagesSection = observer(function SettingsWidgetPackagesSection({
  settings,
}: {
  settings: WidgetPackageSettingsStore;
}) {
  return (
    <SettingsSection
      titleId="widget-packages-title"
      title="Widget packages"
      actions={
        <Button
          variant="outline"
          size="sm"
          disabled={settings.busy}
          onClick={() => void settings.load()}
        >
          Refresh packages
        </Button>
      }
    >
      <SettingsGroup>
        <SettingsRow
          label="Package name or version"
          description="Install npm packages for interactive widgets. React and ReactDOM are built in."
          control="wide"
        >
          {(field) => (
            <>
              <Input
                {...field}
                aria-label="Widget package specifier"
                placeholder="@scope/package@version"
                className="font-mono"
                value={settings.specifier}
                disabled={settings.busy}
                onChange={(event) => {
                  settings.specifier = event.target.value;
                }}
              />
              <Button
                size="sm"
                disabled={settings.busy || !settings.specifier.trim()}
                onClick={() => void settings.install()}
              >
                Install widget package
              </Button>
            </>
          )}
        </SettingsRow>
        {!settings.busy && settings.snapshot?.packages.length === 0 && (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
            No widget packages installed.
          </p>
        )}
        {settings.snapshot?.packages.map((pkg) => (
          <div key={pkg.name} className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-xs">
            <strong className="min-w-0 break-all font-mono font-medium text-foreground">
              {pkg.name}
            </strong>
            <Badge variant="outline" size="xs">
              {pkg.version}
            </Badge>
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={settings.busy}
              onClick={() => void settings.remove(pkg.name)}
            >
              Remove {pkg.name}
            </Button>
          </div>
        ))}
      </SettingsGroup>
      {settings.snapshot && (
        <p className="break-all px-0.5 text-xs text-muted-foreground">
          Backend package directory: {settings.snapshot.directory}
        </p>
      )}
      {settings.busy && (
        <p role="status" className="px-0.5 text-xs text-muted-foreground">
          Updating widget packages…
        </p>
      )}
      {settings.error && <Callout variant="error">{settings.error}</Callout>}
      {settings.notice && <Callout variant="info">{settings.notice}</Callout>}
    </SettingsSection>
  );
});
