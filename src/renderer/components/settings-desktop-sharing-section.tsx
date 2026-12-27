import { MetaList } from "./ui/meta-list";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { SettingsRow } from "./settings/settings-row";
import { observer } from "r-state-tree/react";
import type { DesktopSharingSettingsStore } from "../stores/DesktopSharingSettingsStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { Input } from "./ui/input";
import { StatusDot } from "./ui/status-dot";
import { Switch } from "./ui/switch";
import { SharingConfirmation } from "./sharing-confirmation";
import { SettingsGoogleRemoteAccess } from "./settings-google-remote-access";

export const SettingsDesktopSharingSection = observer(function SettingsDesktopSharingSection({
  sharing,
}: {
  sharing: DesktopSharingSettingsStore;
}) {
  const status = sharing.state?.status;
  const dotStatus =
    status === "serving"
      ? sharing.withoutSignIn || sharing.nobodyCanSignIn
        ? "attention"
        : "ready"
      : status === "starting" || status === "stopping"
        ? "running"
        : "stopped";
  const statusText = !sharing.state
    ? "Loading sharing status…"
    : sharing.state.status === "serving"
      ? `${sharing.withoutSignIn ? "Serving without sign-in" : "Serving"} — ${sharing.state.url ?? `${sharing.state.bind}:${sharing.state.port}`}`
      : sharing.state.status === "starting"
        ? "Starting…"
        : sharing.state.status === "stopping"
          ? "Stopping…"
          : sharing.state.restorePending
            ? "Offline"
            : "Off";

  return (
    <SettingsSection
      id="setting-browser-sharing"
      titleId="browser-sharing-title"
      title="Remote access"
    >
      {sharing.withoutSignIn && (
        <Callout variant="warning">
          Sharing runs without sign-in. Anyone on your network who reaches this address can control
          this computer.
        </Callout>
      )}
      {sharing.enabled && sharing.nobodyCanSignIn && (
        <Callout variant="warning">Nobody can sign in yet. Add a device below.</Callout>
      )}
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
              checked={sharing.enabled || !!sharing.state?.restorePending}
              disabled={sharing.pending}
              onCheckedChange={(enabled) => void sharing.toggle(enabled)}
            />
          )}
        </SettingsRow>
        <SettingsRow
          label="Listen on"
          description="Keep 127.0.0.1 with an internet address. To share only on your home network, enter this computer’s address there."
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
        <SettingsRow
          label="Port"
          description="An internet address needs a fixed port. Without one, 0 picks a free port."
        >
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
          label="Internet address"
          description="Opens Cake from anywhere. Everybody has to sign in there."
        >
          {(field) => (
            <Input
              {...field}
              dictation={false}
              aria-label="Internet address"
              className="font-mono"
              placeholder="https://laptop.your-tailnet.ts.net"
              value={sharing.publicOrigin}
              disabled={sharing.enabled || sharing.pending}
              onChange={(event) => sharing.setPublicOrigin(event.target.value)}
            />
          )}
        </SettingsRow>
        <div className="grid gap-3 px-3.5 py-3">
          <DisclosureTrigger
            title="Get an internet address"
            open={sharing.addressSetupOpen}
            onClick={() => sharing.toggleAddressSetup()}
          />
          {sharing.addressSetupOpen && (
            <div className="grid gap-2.5 text-xs text-muted-foreground">
              <p>
                Install Tailscale on this computer and sign in to it. Then run this command in
                Terminal:
              </p>
              <code className="block break-all select-text rounded-sm bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-foreground">
                tailscale funnel --bg http://127.0.0.1:{sharing.port}
              </code>
              <p>
                It shows an address that starts with https://. Enter it above, without a slash at
                the end. Your phone doesn’t need Tailscale. Cake doesn’t run this command.
              </p>
            </div>
          )}
        </div>
        <SettingsGoogleRemoteAccess sharing={sharing} />
        {sharing.awaitsOwner && (
          <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-xs">
            <span>These changes aren’t saved yet.</span>
            <Button
              variant="outline"
              size="sm"
              disabled={sharing.pending || sharing.saving}
              onClick={() => void sharing.save()}
            >
              Save changes
            </Button>
          </div>
        )}
        {sharing.state?.status === "serving" && sharing.state.publicOrigin && (
          <div className="px-3.5 py-2 text-xs text-muted-foreground">
            <MetaList
              items={[
                <>
                  Listens on{" "}
                  <code>
                    {sharing.state.bind}:{sharing.state.port}
                  </code>
                </>,
                <>
                  Address <code>{sharing.state.publicOrigin}</code>
                </>,
              ]}
            />
          </div>
        )}
      </SettingsGroup>
      <p className="px-0.5 text-xs text-muted-foreground">
        Sharing resumes when Cake restarts. Go offline to keep it off. Whoever signs in can run commands and
        read files on this computer. Without an internet address, so can everyone who reaches Cake
        on your network, and Cake refuses visitors from the internet.
      </p>
      {(sharing.error ?? sharing.state?.error) && (
        <Callout variant="error">{sharing.error ?? sharing.state?.error}</Callout>
      )}
      <SharingConfirmation sharing={sharing} />
    </SettingsSection>
  );
});
