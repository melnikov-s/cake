import { observer } from "r-state-tree/react";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

export const ChatTurnRecovery = observer(function ChatTurnRecovery({
  store,
}: {
  store: ContextInspectorStore;
}) {
  const action = store.recoveringProjectTurn;
  return (
    <Callout
      variant="warning"
      className="pointer-events-auto mb-2 bg-[color-mix(in_oklab,var(--warning)_15%,var(--composer))]"
      aria-label={store.pausedTurnTitle}
    >
      <div role="status">
        <p className="font-medium">{store.pausedTurnTitle}</p>
        <p>
          Continue the same turn with topic recall, or stop it. Queued messages stay behind it until
          you choose.
        </p>
      </div>
      {store.projectRecoveryError && <p role="alert">{store.projectRecoveryError}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={action !== undefined}
          onClick={() => void store.resolveProjectRecovery("continue")}
        >
          {action === "continue" ? "Continuing…" : "Reset and continue"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={action !== undefined}
          onClick={() => void store.resolveProjectRecovery("stop")}
        >
          {action === "stop" ? "Stopping…" : "Stop paused turn"}
        </Button>
      </div>
    </Callout>
  );
});
