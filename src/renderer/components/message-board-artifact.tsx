import { Fragment, useCallback, useState } from "react";
import { observer } from "r-state-tree/react";
import { Markdown } from "@/components/ai-elements/markdown";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { DisclosureTrigger } from "@/components/ui/disclosure-trigger";
import { LoadingState } from "@/components/ui/loading-state";
import { MetaList } from "@/components/ui/meta-list";
import { SessionIdLink } from "@/components/ui/session-id-link";
import { ShortTime } from "@/components/ui/short-time";
import { closestScroller } from "../lib/closest-scroller";
import type { MessageBoardStore } from "../stores/MessageBoardStore";
import { HistoryEdge } from "./history-edge";

const Receipt = ({ label, at }: { label: string; at?: string | null }) => (
  <span>
    {label}: {at ? <ShortTime at={at} /> : "Not recorded"}
  </span>
);

export const MessageBoardArtifact = observer(function MessageBoardArtifact({
  store,
}: {
  store: MessageBoardStore;
}) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const attach = useCallback(
    (element: HTMLElement | null) => setScroller(closestScroller(element)),
    [],
  );
  const knownSessionIds = [
    ...new Set(
      store.entries.flatMap((entry) => [
        entry.authorSessionId,
        ...(entry.audience === "workgroup" ? [] : entry.audience),
        ...(store.receipts[entry.sequence]?.receipts.map((receipt) => receipt.sessionId) ?? []),
      ]),
    ),
  ];
  const session = (sessionId: string) => (
    <SessionIdLink named sessionId={sessionId} knownSessionIds={knownSessionIds} />
  );
  return (
    <section ref={attach} className="min-w-0" aria-label="Workboard">
      {store.error && !store.readingMore && (
        <Callout variant="error" className="mb-3">
          {store.error}
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={store.loading}
            onClick={() => store.receive()}
          >
            Retry board update
          </Button>
        </Callout>
      )}
      {!store.loading && !store.entries.length && (
        <p className="py-6 text-sm text-muted-foreground">No coordination entries yet.</p>
      )}
      {store.entries.map((entry) => {
        const { sequence } = entry;
        const receipts = store.receipts[sequence]?.receipts;
        return (
          <article
            key={sequence}
            className="min-w-0 border-b border-border/65 py-2.5 first:pt-0 last:border-b-0"
          >
            <DisclosureTrigger
              title={entry.description}
              wrapTitle
              chevronPosition="start"
              open={store.expanded.includes(sequence)}
              onClick={() => void store.toggleBody(sequence)}
            />
            <div className="ml-5 min-w-0">
              <MetaList
                className="mt-0.5 flex gap-y-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]"
                items={[
                  `#${sequence}`,
                  <>
                    {session(entry.authorSessionId)} to{" "}
                    {entry.audience === "workgroup"
                      ? "everyone"
                      : entry.audience.map((sessionId, index) => (
                          <Fragment key={sessionId}>
                            {index > 0 && ", "}
                            {session(sessionId)}
                          </Fragment>
                        ))}
                  </>,
                  <ShortTime key="time" at={entry.createdAt} />,
                  entry.topic && `Topic: ${entry.topic}`,
                  entry.topic &&
                    entry.supersedes?.length &&
                    `Replaces ${entry.supersedes.map((replaced) => `#${replaced}`).join(", ")} for this entry's audience`,
                  <Button
                    key="receipts"
                    variant="link"
                    size="inline"
                    className="font-normal text-muted-foreground hover:text-foreground"
                    aria-label={`Agent receipts for #${sequence}`}
                    aria-expanded={store.showingReceipts.includes(sequence)}
                    onClick={() => void store.toggleReceipts(sequence)}
                  >
                    Receipts
                  </Button>,
                ]}
              />
              {store.showingReceipts.includes(sequence) && (
                <div className="mt-2 grid min-w-0 gap-1 rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
                  {receipts ? (
                    receipts.map((receipt) => (
                      <div
                        key={receipt.sessionId}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 [overflow-wrap:anywhere]"
                      >
                        {session(receipt.sessionId)}
                        <MetaList
                          items={[
                            <Receipt key="notified" label="Notified" at={receipt.notifiedAt} />,
                            <Receipt key="read" label="Read" at={receipt.readAt} />,
                          ]}
                        />
                      </div>
                    ))
                  ) : (
                    <LoadingState label="Loading receipts" />
                  )}
                </div>
              )}
              {store.expanded.includes(sequence) && (
                <div className="mt-2 min-w-0">
                  {store.bodies[sequence] ? (
                    <Markdown>{store.bodies[sequence]?.body ?? ""}</Markdown>
                  ) : (
                    <LoadingState label="Loading entry" />
                  )}
                </div>
              )}
            </div>
          </article>
        );
      })}
      {store.loading && !store.readingMore && !store.entries.length && (
        <LoadingState label="Loading board" />
      )}
      <HistoryEdge
        side="newer"
        scroller={scroller}
        what="more entries"
        page={store.hasMore ? store.after : undefined}
        loading={store.loading && store.readingMore}
        paused={store.loading}
        error={store.readingMore ? store.error : undefined}
        onLoad={() => void store.loadMore()}
      />
    </section>
  );
});
