import { useId } from "react";
import { observer } from "r-state-tree/react";
import type { ContextInspectionNode } from "../../contracts/conversations/context-inspection";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";
import {
  contextNodeTokens,
  formatEstimatedContextTokens,
  formatTokenCount,
} from "../lib/context-token-estimate";

export const ContextInspectorNode = observer(function ContextInspectorNode({
  node,
  store,
  historical = false,
  total,
}: {
  node: ContextInspectionNode;
  store: ContextInspectorStore;
  /** Earlier detail behind a summary. It is not in the context, so it has no size there. */
  historical?: boolean;
  /** The size of the whole context, for a source at the top. */
  total?: number;
}) {
  const contentId = useId();
  const tokens = historical ? undefined : contextNodeTokens(node);
  if (node.kind === "original")
    return (
      <figure className="my-2.5" title={node.source}>
        <figcaption className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          {node.title}
          <Badge variant="outline" size="xs">
            Original
          </Badge>
          {tokens !== undefined && (
            <span className="ml-auto font-mono font-normal tabular-nums">
              {formatTokenCount(tokens)}
            </span>
          )}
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
  const loaded = node.loaded !== false;
  const percent =
    total && loaded && tokens !== undefined ? Math.min(100, (tokens / total) * 100) : undefined;
  const size =
    tokens === undefined
      ? undefined
      : `${formatEstimatedContextTokens(tokens)}${
          percent === undefined ? "" : `, ${Math.round(percent)}% of the context`
        }${loaded ? "" : ", not loaded"}`;
  return (
    <section data-slot="context-source" data-source-id={node.id}>
      <DisclosureTrigger
        title={node.title}
        aria-label={node.title}
        aria-description={size}
        open={open}
        chevronPosition="start"
        wrapTitle
        aria-controls={open ? contentId : undefined}
        className="min-h-8 rounded-md px-2.5 py-1.5 text-xs font-medium leading-5 hover:bg-muted/60"
        trailing={
          <span className="flex items-center gap-2 font-mono font-normal tabular-nums">
            {total !== undefined && !loaded && <span className="font-sans">Not loaded</span>}
            {percent !== undefined && (
              <span className="h-1 w-20 overflow-hidden rounded-full bg-muted phone:hidden">
                <span
                  className="block h-full rounded-full bg-foreground/45"
                  style={{ width: `${percent}%` }}
                />
              </span>
            )}
            {tokens !== undefined && (
              <span className="min-w-12 text-right">{formatTokenCount(tokens)}</span>
            )}
            {percent !== undefined && (
              <span className="w-8 text-right">{Math.round(percent)}%</span>
            )}
          </span>
        }
        onClick={() => store.toggle(node)}
      />
      {open && (
        <div
          id={contentId}
          className={page ? "pb-2" : "ml-3 border-l border-border/60 pb-2 pl-3.5"}
          title={node.source}
        >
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
          {!node.text && !children?.length && !node.detail && node.kind !== "summary" && (
            <p className="py-1 text-xs text-muted-foreground">The text is unavailable.</p>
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
