import { observer } from "r-state-tree/react";
import type { DesktopSharingSettingsStore } from "../stores/DesktopSharingSettingsStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { SettingsRow } from "./settings/settings-row";
import { SettingsToggle } from "./settings/settings-toggle";
import { QrCode } from "./ui/qr-code";
import { DisclosureTrigger } from "./ui/disclosure-trigger";

export const SettingsGoogleRemoteAccess = observer(function SettingsGoogleRemoteAccess({
  sharing,
}: {
  sharing: DesktopSharingSettingsStore;
}) {
  return (
    <>
      <SettingsToggle
        label="Require Google sign-in"
        checked={sharing.googleEnabled}
        disabled={sharing.enabled || sharing.pending}
        onChange={(value) => sharing.setGoogleEnabled(value)}
      />
      {sharing.enabled && sharing.state?.preferences.google && sharing.state.url && (
        <div className="grid justify-items-start gap-2 px-3.5 py-3">
          <Input aria-label="Remote access URL" readOnly value={sharing.state.url} />
          <QrCode value={sharing.state.url} label="Scan to open Cake and sign in with Google" />
          <span className="text-xs text-muted-foreground">
            Cake has not checked that this address is reachable.
          </span>
        </div>
      )}
      {sharing.googleEnabled && (
        <>
          <SettingsRow label="Google web client ID">
            {(field) => (
              <Input
                {...field}
                dictation={false}
                aria-label="Google web client ID"
                value={sharing.googleClientId}
                disabled={sharing.enabled || sharing.pending}
                placeholder="….apps.googleusercontent.com"
                onChange={(event) => sharing.setGoogleClientId(event.target.value)}
              />
            )}
          </SettingsRow>
          <SettingsRow
            label="Allowed Google accounts"
            description="One email per line. Saving a removal signs that account out immediately."
            control="stacked"
            action={
              <Button
                variant="outline"
                size="sm"
                disabled={sharing.pending || sharing.saving}
                onClick={() => void sharing.saveGooglePreferences()}
              >
                Save allowed accounts
              </Button>
            }
          >
            {(field) => (
              <Textarea
                {...field}
                dictation={false}
                aria-label="Allowed Google accounts"
                value={sharing.allowedEmails}
                disabled={sharing.pending || sharing.saving}
                rows={3}
                placeholder="you@gmail.com"
                onChange={(event) => sharing.setAllowedEmails(event.target.value)}
              />
            )}
          </SettingsRow>
          <div className="grid gap-3 px-3.5 py-3">
            <DisclosureTrigger
              title="Google & Tailscale setup"
              open={sharing.googleSetupOpen}
              onClick={() => sharing.toggleGoogleSetup()}
            />
            {sharing.googleSetupOpen && (
              <div className="grid gap-2.5 text-xs text-muted-foreground">
                <p>
                  Install and sign in to Tailscale on this computer. Create a Google OAuth web
                  client for personal use with these exact values:
                </p>
                <div className="grid gap-1">
                  <span className="font-medium text-foreground">Authorized JavaScript origin</span>
                  <code className="block break-all select-text rounded-sm bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-foreground">
                    {sharing.publicOrigin || "https://laptop.your-tailnet.ts.net"}
                  </code>
                </div>
                <div className="grid gap-1">
                  <span className="font-medium text-foreground">Authorized redirect URI</span>
                  <code className="block break-all select-text rounded-sm bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-foreground">
                    {sharing.publicOrigin || "https://laptop.your-tailnet.ts.net"}
                    /auth/google/callback
                  </code>
                </div>
                <p>
                  Google sign-in only; no client secret is needed. Add your Google test users if the
                  consent app is in Testing.
                </p>
                <div className="grid gap-1">
                  <p>
                    After enabling Google-protected sharing in Cake, configure Funnel to forward to
                    this listener:
                  </p>
                  <code className="block break-all select-text rounded-sm bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-foreground">
                    tailscale funnel --bg http://127.0.0.1:{sharing.port}
                  </code>
                </div>
                <p>
                  Cake does not run this command. Keep the host online. The phone needs only a
                  browser.
                </p>
              </div>
            )}
          </div>
        </>
      )}
      {!sharing.googleEnabled && sharing.state?.preferences.google && (
        <Button
          variant="outline"
          size="sm"
          className="mx-3.5 my-3"
          disabled={sharing.pending || sharing.saving}
          onClick={() => void sharing.saveGooglePreferences()}
        >
          Save sign-in settings
        </Button>
      )}
    </>
  );
});
