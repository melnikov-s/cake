import { useEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { ContextInspectorNode } from "./context-inspector-node";
import { DialogBackdrop, DialogContent, DialogTitle } from "./ui/dialog";
import { IconButton } from "./ui/icon-button";
import { CloseIcon, ContextIcon, ReloadIcon } from "./ui/icons";
import { Callout } from "./ui/callout";
import { Button } from "./ui/button";
import { LoadingSpinner } from "./ui/loading-state";
import { ContextUsageButton } from "./ui/context-usage-button";
import { formatEstimatedContextTokens } from "../lib/context-token-estimate";
import { ChatSubjects } from "./chat-subjects";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";

export const ContextInspector = observer(function ContextInspector({
  store,
  usage = false,
}: {
  store: ContextInspectorStore;
  usage?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const { status, tokens, isPermanentChat, showsTopics, inspection } = store;
  const counted = tokens !== undefined || inspection?.tokens !== undefined;
  const headerTokens = tokens ?? store.sourceTokens;
  const statistics: [string, string][] = status
    ? [
        ["Tokens", (tokens ?? 0).toLocaleString()],
        ["Limit", status.limitTokens.toLocaleString()],
        ["Prompt cache", store.cacheLabel],
        ["Next message", store.nextLabel],
      ]
    : [];
  useEffect(() => () => store.close(), [store]);
  const close = () => {
    store.close();
    trigger.current?.focus();
  };
  return (
    <>
      {usage ? (
        <ContextUsageButton
          ref={trigger}
          total={tokens}
          limit={status?.limitTokens}
          cacheState={store.cache?.state ?? "unknown"}
          detail={store.usageTooltip}
          onClick={() => store.show()}
        />
      ) : (
        <IconButton ref={trigger} tooltip="Browse context" onClick={() => store.show()}>
          <ContextIcon />
        </IconButton>
      )}
      {store.open && (
        <DialogBackdrop
          aria-label="Context"
          onClose={close}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.defaultPrevented) {
              event.stopPropagation();
              close();
            }
          }}
        >
          <DialogContent
            className="flex max-h-[85vh] max-w-[38rem] flex-col overflow-hidden p-0 phone:overflow-hidden phone:p-0"
            data-slot="context-inspector"
            data-cake-private-preview="true"
          >
            <header className="flex items-center justify-between gap-3 border-b border-border/65 bg-sidebar/30 px-4 py-3">
              <div className="min-w-0">
                <DialogTitle className="text-sm font-semibold text-foreground">Context</DialogTitle>
                {headerTokens !== undefined && (
                  <p
                    className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground"
                    title={
                      tokens !== undefined
                        ? "What the last reply was given, including instructions and tools. Reading earlier messages here adds nothing."
                        : counted
                          ? "What the integration reports for this context, including instructions and tools."
                          : "Estimated total for current outline text at roughly 4 characters per token. Includes active summaries; excludes earlier detail and model-specific overhead. Serialized content is counted as text, not image token usage."
                    }
                  >
                    {formatEstimatedContextTokens(headerTokens)} ·{" "}
                    {counted ? "active context" : "current text"}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1">
                <IconButton
                  tooltip={showsTopics ? "Refresh messages" : "Refresh context"}
                  disabled={showsTopics ? store.subjects.loading : store.loading}
                  onClick={() => void store.refreshView()}
                >
                  <ReloadIcon />
                </IconButton>
                <IconButton autoFocus tooltip="Close context" onClick={close}>
                  <CloseIcon />
                </IconButton>
              </div>
            </header>
            <div ref={setScroller} className="min-h-0 space-y-3 overflow-auto px-4 py-3">
              {status && (
                <div className="rounded-lg border border-border/75 bg-card/50 p-2">
                  <table
                    role="table"
                    aria-label="Context statistics"
                    className="block w-full text-xs"
                  >
                    <tbody role="rowgroup" className="grid grid-cols-2 gap-1.5 phone:grid-cols-1">
                      {statistics.map(([label, value]) => (
                        <tr
                          key={label}
                          role="row"
                          className="flex items-baseline justify-between gap-2 rounded-md border border-border/50 bg-muted/25 px-2.5 py-1.5"
                        >
                          <th
                            scope="row"
                            role="rowheader"
                            className="text-left font-normal text-muted-foreground"
                          >
                            {label}
                          </th>
                          <td
                            role="cell"
                            className="text-right font-mono font-medium tabular-nums text-foreground"
                          >
                            {value}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {isPermanentChat && (
                <SegmentedControlGroup size="sm" aria-label="Context view">
                  <SegmentedControlButton
                    size="sm"
                    active={!showsTopics}
                    onClick={() => store.showView("context")}
                  >
                    Model context
                  </SegmentedControlButton>
                  <SegmentedControlButton
                    size="sm"
                    active={showsTopics}
                    onClick={() => store.showView("topics")}
                  >
                    Topics
                  </SegmentedControlButton>
                </SegmentedControlGroup>
              )}
              {showsTopics ? (
                <ChatSubjects store={store.subjects} scroller={scroller} />
              ) : (
                <ModelContext store={store} />
              )}
            </div>
          </DialogContent>
        </DialogBackdrop>
      )}
    </>
  );
});

/** Everything the model is given, largest first. */
const ModelContext = observer(function ModelContext({ store }: { store: ContextInspectorStore }) {
  if (store.loading) return <LoadingSpinner label="Loading context" />;
  if (store.error)
    return (
      <Callout variant="error" role="alert">
        <span>{store.error}</span>
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          onClick={() => void store.refresh()}
        >
          Try again
        </Button>
      </Callout>
    );
  if (!store.sources.length)
    return (
      <p className="rounded-lg border border-dashed border-border/70 px-3 py-6 text-center text-xs text-muted-foreground">
        {store.inspection?.unavailable ?? "No assembled context yet."}
      </p>
    );
  return (
    <>
      <div className="space-y-1">
        {store.sources.map((node) => (
          <ContextInspectorNode
            key={node.id}
            node={node}
            store={store}
            total={store.sourceTokens}
          />
        ))}
      </div>
      {store.sizeNotice && (
        <p data-slot="context-size-notice" className="px-2.5 text-xs text-muted-foreground">
          {store.sizeNotice}
        </p>
      )}
    </>
  );
});
