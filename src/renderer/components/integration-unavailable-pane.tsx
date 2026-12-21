import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import type { IntegrationsStore } from "../stores/IntegrationsStore";
import { Button } from "./ui/button";

/** Replaces a session whose integration is not running. The session and its history are kept. */
export const IntegrationUnavailablePane = observer(function IntegrationUnavailablePane({
  integrations,
  integration,
  onOpenIntegrations,
}: {
  integrations: IntegrationsStore;
  integration: string | undefined;
  onOpenIntegrations(): void;
}) {
  // A restored session can show this before anything has listed the integrations.
  useEffect(() => {
    if (!integrations.loaded) void integrations.load();
  }, [integrations]);
  const off = integrations.turnedOff(integration);
  return (
    <div
      role="status"
      className="grid h-full place-items-center content-center gap-2 p-6 text-center"
    >
      <h2 className="text-sm font-semibold">
        {off ? `${off.name} is turned off` : "Integration unavailable"}
      </h2>
      <p className="text-xs text-muted-foreground">
        {off
          ? `Turn on ${off.name} to reopen this session.`
          : `Reinstall ${integration} to reopen this session.`}
      </p>
      <Button size="sm" variant="outline" onClick={onOpenIntegrations}>
        Open Integrations
      </Button>
    </div>
  );
});
