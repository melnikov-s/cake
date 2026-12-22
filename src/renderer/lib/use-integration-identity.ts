import { useEffect } from "react";
import type { IntegrationsStore } from "../stores/IntegrationsStore";

/** What to pass to IntegrationIcon, or undefined for Pi. Lists the integrations if nothing has
 * yet: a restored window can show a session before it opens anything that needs them. */
export function useIntegrationIdentity(integrations: IntegrationsStore, id: string | undefined) {
  const named = id !== undefined && id !== "pi";
  useEffect(() => {
    if (named) void integrations.ensureLoaded();
  }, [integrations, named]);
  return integrations.identity(id);
}
