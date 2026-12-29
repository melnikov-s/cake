import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { CautionIcon, NetworkIcon, ReloadIcon } from "./ui/icons";
import { Popover, PopoverContent, PopoverIconTrigger } from "./ui/popover";
import { cn } from "../lib/utils";
import { QrCode } from "./ui/qr-code";
import { StatusDot } from "./ui/status-dot";

/** A shortcut to the same listener controlled by Settings; never configures a tunnel. The rail
 * variant is a quiet status dot on the icon rather than a labelled row. */
export const BrowserSharingMenu = observer(function BrowserSharingMenu({
  rail = false,
}: {
  rail?: boolean;
}) {
  const root = useStore(RootStore);
  const sharing = root.settingsStore.desktopSharing;
  const open = root.projectRailStore.sharingOpen;
  const setOpen = (next: boolean) => root.projectRailStore.setSharingOpen(next);
  if (root.props.browserHost || root.desktopConnection?.remote) return null;
  const error = sharing.error ?? sharing.state?.error;
  const pending = sharing.pending;
  const canStop = sharing.enabled || sharing.state?.restorePending;
  const failed = Boolean(error) || sharing.state?.status === "failed";
  const status = !sharing.state
    ? "Loading…"
    : pending
      ? sharing.state.status === "stopping" || sharing.enabled
        ? "Going offline…"
        : "Connecting…"
      : failed
        ? "Error"
        : sharing.withoutSignIn
          ? "Online without sign-in"
          : sharing.enabled
            ? "Online"
            : "Offline";
  const internet = sharing.state?.preferences.publicOrigin !== undefined;
  const caution = sharing.withoutSignIn || sharing.nobodyCanSignIn;
  const showSettings = () => {
    setOpen(false);
    root.settingsStore.selectPage("network");
    root.navigationStore.showSettings();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverIconTrigger
        tooltip={`Browser sharing: ${status}${status === "Offline" ? " — go online" : ""}`}
        className={cn(
          sharing.enabled && (caution ? "text-warning" : "text-success"),
          !pending && failed && "text-destructive",
          rail && "relative",
        )}
      >
        {pending ? (
          <span className="motion-safe:animate-spin">
            <ReloadIcon size={18} />
          </span>
        ) : failed ? (
          <CautionIcon size={18} />
        ) : (
          <NetworkIcon size={18} />
        )}
        {rail && (
          // Status at a glance instead of a full text row; the name carries it for assistive tech.
          <StatusDot
            status={
              !sharing.state || pending
                ? "pending"
                : failed
                  ? "error"
                  : sharing.enabled
                    ? caution
                      ? "attention"
                      : "success"
                    : "stopped"
            }
            size="sm"
            className="absolute right-0.5 bottom-0.5 ring-2 ring-sidebar"
          />
        )}
      </PopoverIconTrigger>
      <PopoverContent align="end" className="grid w-72 gap-3" aria-label="Browser sharing">
        <div className="flex items-center justify-between gap-3 text-xs">
          <strong>Browser sharing</strong>
          <span role="status" className="text-muted-foreground">
            {status}
          </span>
        </div>
        <p className="break-all select-text font-mono text-xs text-muted-foreground">
          {sharing.enabled
            ? (sharing.state?.url ?? `${sharing.state?.bind}:${sharing.state?.port}`)
            : `${sharing.bind}:${sharing.port}`}
        </p>
        {internet ? (
          sharing.nobodyCanSignIn ? (
            <Callout variant="warning">
              Nobody can sign in yet. Add a device in Connection settings.
            </Callout>
          ) : (
            <Callout variant="info">
              Everybody has to sign in. Whoever does can control this computer.
            </Callout>
          )
        ) : (
          <Callout variant="warning">
            No sign-in: anyone on your network who reaches this address can control this computer.
            Cake refuses visitors from the internet.
          </Callout>
        )}
        {sharing.qrUrl ? (
          <div className="grid justify-items-center gap-2">
            <QrCode value={sharing.qrUrl} label="Scan to open Cake" />
            <p className="text-xs text-muted-foreground">
              {internet
                ? "Cake has not checked that this address is reachable."
                : "Devices must be on the same network."}
            </p>
          </div>
        ) : sharing.state?.restorePending ? null : (
          <p className="text-xs text-muted-foreground">
            {pending
              ? "Access QR code available once sharing is online."
              : !sharing.enabled
                ? "Sharing is off. Go online to show an access QR code."
                : sharing.state?.url
                  ? "This URL is local-only or unusable on another device. Set up an access URL in Connection settings."
                  : "No access URL available. Check Connection settings."}
          </p>
        )}
        {error && <Callout variant="error">{error}</Callout>}
        <Button
          className="transition-colors"
          size="sm"
          disabled={pending}
          onClick={() => {
            void sharing.toggle(!canStop);
            // Settings asks the owner to confirm.
            if (sharing.confirming) showSettings();
          }}
        >
          {pending ? status : canStop ? "Go offline" : "Go online"}
        </Button>
        <Button variant="ghost" className="transition-colors" size="sm" onClick={showSettings}>
          Connection settings
        </Button>
      </PopoverContent>
    </Popover>
  );
});
