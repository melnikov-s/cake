import { observer } from "r-state-tree/react";
import type { ConnectionStore } from "../stores/ConnectionStore";
import type { DesktopConnectionStore } from "../stores/DesktopConnectionStore";
import { Button } from "./ui/button";
import { StatusDot } from "./ui/status-dot";

/** The only notice about a lost connection. It leaves by itself once Cake is reachable. */
export const ConnectionStatus = observer(function ConnectionStatus({
  connection,
  desktop,
  signIn,
}: {
  connection: ConnectionStore;
  /** The window can also return to the backend on this computer. */
  desktop?: DesktopConnectionStore;
  signIn?(): void;
}) {
  const { notice } = connection;
  // A remote window always names its backend, so nobody mistakes it for this computer.
  const message = desktop?.error ?? notice?.message ?? (desktop && `Remote: ${desktop.hostLabel}`);
  if (!message) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 border-b border-border/65 bg-sidebar/60 px-4 py-1.5 text-xs text-muted-foreground"
      role="status"
    >
      <span className="inline-flex items-center gap-2">
        <StatusDot
          status={
            notice?.signIn || desktop?.error
              ? "attention"
              : connection.connected
                ? "ready"
                : "running"
          }
          size="sm"
        />
        {message}
      </span>
      {notice?.signIn && signIn && (
        <Button variant="outline" size="sm" onClick={signIn}>
          Sign in
        </Button>
      )}
      {desktop && !desktop.connected && (
        <Button variant="outline" size="sm" onClick={() => void desktop.selectLocal()}>
          Return to local
        </Button>
      )}
    </div>
  );
});
