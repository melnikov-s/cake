import { useEffect } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

/** Above a conversation that can be read but not continued, because its integration is off. */
export const ReadOnlyIntegrationNotice = observer(function ReadOnlyIntegrationNotice({
  session,
}: {
  session: ProjectSessionStore;
}) {
  const root = useStore(RootStore);
  const { integrations } = root.modelCatalogStore;
  const bound = root.sessionCatalogStore.find(session.sessionId)?.integration !== undefined;
  // A restored session can show this before anything has listed the integrations.
  useEffect(() => {
    if (bound && !integrations.loaded) void integrations.load();
  }, [bound, integrations]);
  const entry = root.projectWorkbenchStore.readOnlyIntegration(session.sessionId);
  if (!entry || root.sessionCatalogStore.find(session.sessionId)?.resolved) return null;
  const { id, name, error } = entry;
  return (
    <Callout variant="warning" role="status" className="mb-2">
      <span>
        {error
          ? `${name} could not start: ${error}`
          : `${name} is turned off. Turn it on to continue this session.`}
      </span>
      <span className="flex flex-wrap gap-1.5">
        {error ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              root.settingsStore.selectPage("integrations");
              root.navigationStore.showSettings();
            }}
          >
            Open Integrations
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={integrations.saving}
            onClick={() => void integrations.setEnabled({ id, enabled: true })}
          >
            Turn on {name}
          </Button>
        )}
      </span>
      {!error && integrations.error && <span>{integrations.error.message}</span>}
    </Callout>
  );
});
