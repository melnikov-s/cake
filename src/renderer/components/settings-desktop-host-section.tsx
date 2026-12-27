import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { DesktopConnectionStore } from "../stores/DesktopConnectionStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Input } from "./ui/input";
import { StatusDot } from "./ui/status-dot";

export const SettingsDesktopHostSection = observer(function SettingsDesktopHostSection({
  connection,
}: {
  connection: DesktopConnectionStore;
}) {
  return (
    <SettingsSection titleId="cake-backend-title" title="Cake backend">
      <SettingsGroup>
        <SettingsRow
          label={connection.hostLabel}
          description={
            <span className="flex items-center gap-1.5">
              <StatusDot size="sm" status={connection.connected ? "ready" : "attention"} />
              {connection.remote
                ? connection.connected
                  ? "Connected"
                  : "Disconnected"
                : "Running on this Mac"}
            </span>
          }
          control="fit"
        >
          {connection.remote && (
            <Button
              variant="outline"
              size="sm"
              disabled={connection.selecting}
              onClick={() => void connection.selectLocal()}
            >
              Return to local
            </Button>
          )}
        </SettingsRow>
        <SettingsRow
          controlId="cake-server-url-input"
          label="Server URL"
          description="Relaunches Cake and connects to an existing server."
          control="wide"
        >
          {(field) => (
            <>
              <Input
                {...field}
                dictation={false}
                aria-label="Cake server URL"
                className="font-mono"
                placeholder="http://127.0.0.1:4317"
                value={connection.url}
                onChange={(event) => connection.setUrl(event.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={connection.selecting}
                onClick={() => void connection.selectRemote()}
              >
                Connect on relaunch
              </Button>
            </>
          )}
        </SettingsRow>
      </SettingsGroup>
      <p className="px-0.5 text-xs text-muted-foreground">
        No authentication. Connect only to a trusted private network or authenticated tunnel.
      </p>
      {connection.error && <Callout variant="error">{connection.error}</Callout>}
    </SettingsSection>
  );
});
