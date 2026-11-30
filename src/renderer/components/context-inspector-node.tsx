import { useId } from "react";
import { observer } from "r-state-tree/react";
import type { ContextInspectionNode } from "../../contracts/conversations/context-inspection";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";
import { ContextMemoryStatus } from "./context-memory-status";
import { MemoryNodeDetails } from "./context-memory-node-status";
import {
  memoryReasonLabel,
  memoryStateBadge,
  memoryStateLabel,
} from "../lib/memory-status-text";
import { cn } from "@/lib/utils";

export const ContextInspectorNode = observer(function ContextInspectorNode({
  node,
  store,
  historical = false,
}: {
  node: ContextInspectionNode;
  store: ContextInspectorStore;
  historical?: boolean;
}) {
  const contentId = useId();
  if (node.kind === "original")
    return (
      <figure className="my-2.5" title={node.source}>
        <figcaption className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          {node.title}
          <Badge variant="outline" size="xs">
            Original
          </Badge>
        </figcaption>
        <blockquote className="rounded-r-md border-l-2 border-accent/65 bg-muted/25 py-2 pl-3 pr-2.5">
          <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-foreground">
            {node.text}
          </pre>
        </blockquote>
      </figure>
    );
  const open = store.expanded.includes(node.id);
  const children = node.children ?? store.details[node.id];
  const error = store.detailErrors[node.id];
  const pending = store.pending.includes(node.id);
  const page = node.detail?.offset !== undefined;
  const status = node.kind === "summary" ? store.nodeStatus(node) : undefined;
  const summarizing = node.kind === "summary" && store.isSummarizing(node);
  const highlighted = store.highlighted === node.id;
  return (
    <section
      data-slot="context-source"
      data-source-id={node.id}
      data-memory-state={summarizing ? "summarizing" : status?.state}
      className={cn(highlighted && "rounded-md ring-2 ring-accent/60")}
      ref={(element) => {
        if (highlighted) element?.scrollIntoView({ block: "center" });
      }}
    >
      <DisclosureTrigger
        title={node.title}
        aria-label={node.title}
        aria-describedby={
          node.summaryDepth !== undefined || status || summarizing
            ? `${contentId}-depth`
            : undefined
        }
        badge={
          node.kind === "summary" &&
          (node.summaryDepth !== undefined || status || summarizing) ? (
            <span id={`${contentId}-depth`} className="mt-0.5 flex shrink-0 gap-1">
              {node.summaryDepth !== undefined && (
                <Badge variant="accent" size="xs" className="whitespace-nowrap">
                  Depth {node.summaryDepth}
                </Badge>
              )}
              {summarizing ? (
                <Badge variant="outline" size="xs" className="whitespace-nowrap">
                  Summarizing
                </Badge>
              ) : (
                status && (
                  <Badge
                    variant={memoryStateBadge[status.state]}
                    size="xs"
                    className="whitespace-nowrap"
                    title={status.reason ? memoryReasonLabel[status.reason] : undefined}
                  >
                    {memoryStateLabel[status.state]}
                  </Badge>
                )
              )}
            </span>
          ) : undefined
        }
        open={open}
        chevronPosition="start"
        wrapTitle
        aria-controls={open ? contentId : undefined}
        className="min-h-8 rounded-md px-2.5 py-1.5 text-xs font-medium leading-5 hover:bg-muted/60"
        onClick={() => store.toggle(node)}
      />
      {status && (status.state === "failed" || status.state === "degraded") && (
        <MemoryNodeDetails status={status} store={store} />
      )}
      {open && (
        <div
          id={contentId}
          className={page ? "pb-2" : "ml-3 border-l border-border/60 pb-2 pl-3.5"}
          title={node.source}
        >
          {node.id === "memory" && (
            <div className="my-1.5">
              <ContextMemoryStatus store={store} />
            </div>
          )}
          {node.text && (
            <pre className="my-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border/65 bg-card/60 p-3 font-mono text-xs leading-relaxed text-foreground/90">
              {node.text}
            </pre>
          )}
          {pending && <LoadingSpinner label="Loading earlier detail" />}
          {error && (
            <Callout variant="error" role="alert">
              <span>{error}</span>
              <Button
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() => void store.loadDetail(node)}
              >
                Try again
              </Button>
            </Callout>
          )}
          {children && (
            <div className={!page && (historical || node.detail) ? "space-y-1 pt-1" : "space-y-1"}>
              {children.map((child) => (
                <ContextInspectorNode
                  key={child.id}
                  node={child}
                  store={store}
                  historical={historical || Boolean(node.detail)}
                />
              ))}
            </div>
          )}
          {((node.detail && children?.length === 0) ||
            (node.kind === "summary" && !node.detail && !children)) && (
            <p className="py-1 text-xs text-muted-foreground">Earlier detail is unavailable.</p>
          )}
        </div>
      )}
    </section>
  );
});
