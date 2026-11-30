import { observer } from "r-state-tree/react";
import type { MemoryNodeStatus } from "../../contracts/cake-chats/memory-status";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import {
  attemptsText,
  formatMemoryDate,
  formatMemoryTime,
  memoryReasonLabel,
  memoryRetryText,
} from "../lib/memory-status-text";

/** Why one summary is failed or excerpt-only, and whether anything will retry it. */
export const MemoryNodeDetails = observer(function MemoryNodeDetails({
  status,
  store,
}: {
  status: MemoryNodeStatus;
  store: ContextInspectorStore;
}) {
  const facts = [
    status.model,
    // A dependent was never summarized itself; its child's attempts tell the story.
    status.reason === "degraded-source" ? undefined : attemptsText(status.attempts),
    status.at !== undefined ? `last ${formatMemoryTime(status.at, store.clock)}` : undefined,
  ].filter(Boolean);
  return (
    <div
      data-slot="memory-node-status"
      className="mb-1 ml-7 space-y-0.5 border-l-2 border-warning/50 pl-2 text-xs text-muted-foreground"
    >
      {status.reason && (
        <p className="font-medium text-foreground">{memoryReasonLabel[status.reason]}</p>
      )}
      {status.error && (
        <pre
          className="line-clamp-3 whitespace-pre-wrap break-words font-mono text-xs leading-snug text-foreground/90"
          title={status.error}
        >
          {status.error}
        </pre>
      )}
      {(facts.length > 0 || status.retry) && (
        <p>
          {facts.length > 0 && (
            <span title={status.at !== undefined ? formatMemoryDate(status.at) : undefined}>
              {facts.join(" · ")}
              {status.retry ? " · " : ""}
            </span>
          )}
          {status.retry && memoryRetryText(status.retry, status.state)}
        </p>
      )}
    </div>
  );
});
