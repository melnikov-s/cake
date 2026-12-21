import { observer, useStore } from "r-state-tree/react";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

/** Explains why a new session has no model, instead of quietly starting on a different one. */
export const DefaultModelNotice = observer(function DefaultModelNotice({
  session,
}: {
  session: ProjectSessionStore;
}) {
  const root = useStore(RootStore);
  const configuration = session.conversationSessionStore.configurationStore;
  const problem = configuration.modelProblem;
  if (!problem) return null;
  const { integrations } = configuration.catalog;
  const inherited = root.projectSessionCreationStore.request(session.sessionId)?.inherited;
  const off = integrations.unavailable(inherited?.integration);
  return (
    <Callout variant="warning" role="status" className="mb-2">
      <span>{problem}</span>
      <span className="flex flex-wrap gap-1.5">
        {off ? (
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
          <>
            {inherited && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void root.projectSessionCreationStore.checkDefault()}
              >
                Try again
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => root.navigationStore.showModelPresetSettings()}
            >
              Model settings
            </Button>
          </>
        )}
      </span>
    </Callout>
  );
});
