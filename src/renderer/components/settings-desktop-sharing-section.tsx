import { MetaList } from "./ui/meta-list";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { DesktopSharingSettingsStore } from "../stores/DesktopSharingSettingsStore";
import { Callout } from "./ui/callout";
import { Input } from "./ui/input";
import { StatusDot } from "./ui/status-dot";
import { Switch } from "./ui/switch";
import { SettingsGoogleRemoteAccess } from "./settings-google-remote-access";

export const SettingsDesktopSharingSection = observer(function SettingsDesktopSharingSection({
  sharing,
}: {
  sharing: DesktopSharingSettingsStore;
}) {
  const status = sharing.state?.status;
  const dotStatus =
    status === "serving"
      ? "ready"
      : status === "starting" || status === "stopping"
        ? "running"
        : "stopped";
  const statusText = !sharing.state
    ? "Loading sharing status…"
    : sharing.state.status === "serving"
      ? `Serving — ${sharing.state.url ?? `${sharing.state.bind}:${sharing.state.port}`}`
      : sharing.state.status === "starting"
        ? "Starting…"
        : sharing.state.status === "stopping"
          ? "Stopping…"
          : "Off";

  return (
    <SettingsSection
      id="setting-browser-sharing"
      titleId="browser-sharing-title"
      title="Remote access"
    >
      <SettingsGroup>
        <SettingsRow
          label="Enable browser sharing"
          description={
            <span role="status" className="flex items-center gap-1.5 break-all">
              <StatusDot size="sm" status={dotStatus} />
              <span>{statusText}</span>
            </span>
          }
          control="fit"
        >
          {(field) => (
            <Switch
              {...field}
              aria-label="Enable browser sharing"
              checked={sharing.enabled}
              disabled={sharing.pending}
              onCheckedChange={(enabled) => void sharing.configure(enabled)}
            />
          )}
        </SettingsRow>
        <SettingsRow
          label="Bind IPv4 address"
          description="Use 127.0.0.1 for local or proxied connections."
        >
          {(field) => (
            <Input
              {...field}
              dictation={false}
              aria-label="Browser sharing bind address"
              className="font-mono"
              value={sharing.bind}
              disabled={sharing.enabled || sharing.pending}
              onChange={(event) => sharing.setBind(event.target.value)}
            />
          )}
        </SettingsRow>
        <SettingsRow label="Port" description="Set to 0 to choose an available port automatically.">
          {(field) => (
            <Input
              {...field}
              dictation={false}
              aria-label="Browser sharing port"
              className="font-mono"
              value={sharing.port}
              disabled={sharing.enabled || sharing.pending}
              onChange={(event) => sharing.setPort(event.target.value)}
            />
          )}
        </SettingsRow>
        <SettingsRow
          label="Proxy HTTPS origin"
          description="Exact HTTPS origin for Tailscale Funnel, Serve, or a reverse proxy."
        >
          {(field) => (
            <Input
              {...field}
              dictation={false}
              aria-label="Browser sharing HTTPS origin"
              className="font-mono"
              placeholder="https://laptop.your-tailnet.ts.net"
              value={sharing.publicOrigin}
              disabled={sharing.enabled || sharing.pending}
              onChange={(event) => sharing.setPublicOrigin(event.target.value)}
            />
          )}
        </SettingsRow>
        <SettingsGoogleRemoteAccess sharing={sharing} />
        {sharing.state?.status === "serving" && sharing.state.publicOrigin && (
          <div className="px-3.5 py-2 text-xs text-muted-foreground">
            <MetaList
              items={[
                <>
                  Listener{" "}
                  <code>
                    {sharing.state.bind}:{sharing.state.port}
                  </code>
                </>,
                <>
                  Origin <code>{sharing.state.publicOrigin}</code>
                </>,
              ]}
            />
          </div>
        )}
      </SettingsGroup>
      <p className="px-0.5 text-xs text-muted-foreground">
        Sharing turns off when Cake quits, except to update. Approved accounts have full host
        access, including agent execution. Funnel is public: require Google sign-in before exposing
        this listener. Without Google sign-in, use only a private network or an independently
        authenticated proxy.
      </p>
      {(sharing.error ?? sharing.state?.error) && (
        <Callout variant="error">{sharing.error ?? sharing.state?.error}</Callout>
      )}
    </SettingsSection>
  );
});
