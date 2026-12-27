import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { observer } from "r-state-tree/react";
import type { LocalMcpSettingsStore } from "../stores/LocalMcpSettingsStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SettingsRow } from "./settings/settings-row";
import { SettingsToggle } from "./settings/settings-toggle";
import { StatusDot } from "./ui/status-dot";
import { Callout } from "./ui/callout";
import { CopyButton } from "./ui/copy-button";

export const SettingsLocalMcpSection = observer(function SettingsLocalMcpSection({
  settings,
}: {
  settings: LocalMcpSettingsStore;
}) {
  const snapshot = settings.snapshot;
  const enabled = snapshot?.configuration.enabled ?? false;
  const error = settings.error ?? snapshot?.runtime.error;
  return (
    <SettingsSection titleId="local-mcp-settings-title" title="Cake MCP server">
      <SettingsGroup>
        <SettingsToggle
          label="Enable MCP server"
          description={
            <>
              Connected clients get full control of Cake.
              {snapshot?.runtime.status === "serving" && (
                <span className="flex items-center gap-1.5">
                  <StatusDot size="sm" status="ready" /> Running
                </span>
              )}
              {snapshot?.runtime.status === "error" && (
                <span className="flex items-center gap-1.5">
                  <StatusDot size="sm" status="failed" /> Failed
                </span>
              )}
            </>
          }
          checked={enabled}
          disabled={settings.busy || !snapshot}
          onChange={(value) => void settings.save(value)}
        />
        <SettingsRow label="Port">
          {(field) => (
            <>
              <Input
                {...field}
                dictation={false}
                aria-label="MCP server port"
                inputMode="numeric"
                value={settings.port}
                disabled={settings.busy}
                onChange={(event) => settings.setPort(event.target.value)}
              />
              <Button
                variant="outline"
                disabled={settings.busy || !snapshot}
                onClick={() => void settings.save()}
              >
                Apply port
              </Button>
            </>
          )}
        </SettingsRow>
        {snapshot?.runtime.url && (
          <SettingsRow
            label="Address"
            description={<code className="select-text">{snapshot.runtime.url}</code>}
            control="fit"
          >
            <Button
              variant="outline"
              size="sm"
              disabled={settings.busy}
              onClick={() => void settings.rotateToken()}
            >
              Reset access token
            </Button>
            <CopyButton
              label="MCP client configuration"
              disabled={settings.busy}
              getText={async () => settings.snapshot?.clientConfiguration ?? ""}
              onError={() => settings.reportCopyError()}
            />
          </SettingsRow>
        )}
      </SettingsGroup>
      {error && <Callout variant="error">{error}</Callout>}
    </SettingsSection>
  );
});
