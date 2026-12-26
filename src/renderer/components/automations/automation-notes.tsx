import { useState } from "react";
import { observer } from "r-state-tree/react";
import type { AutomationNotesStore } from "../../stores/AutomationNotesStore";
import { cn } from "../../lib/utils";
import { HistoryEdge } from "../history-edge";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { ArrowLeftIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { SessionIdLink } from "../ui/session-id-link";
import {
  rowActionClassName,
  rowClassName,
  rowControlClassName,
  rowHoverClassName,
} from "./automation-status";

export const AutomationNotes = observer(function AutomationNotes({
  store,
}: {
  store: AutomationNotesStore;
}) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const note = store.selected;
  const pageError = store.readingMore ? store.error : undefined;
  const pageLoading = store.loading && store.readingMore;
  return (
    <section
      ref={setScroller}
      className="min-h-0 flex-1 space-y-3 overflow-auto px-8 py-4 pb-safe-4"
      aria-label="Automation notes"
    >
      {store.error && !store.readingMore && (
        <Callout variant="error" role="alert">
          {store.error}
        </Callout>
      )}
      {store.loading && !store.readingMore && <LoadingState label="Loading notes" />}
      {note ? (
        <article className="max-w-3xl space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <Button variant="ghost" size="sm" className="-ml-2 gap-1" onClick={() => store.back()}>
              <ArrowLeftIcon />
              All notes
            </Button>
            <span>
              From session <SessionIdLink sessionId={note.sourceSessionId} />
            </span>
          </div>
          <pre className="whitespace-pre-wrap break-words font-sans text-sm">{note.text}</pre>
          <HistoryEdge
            key={note.sourceId}
            side="newer"
            scroller={scroller}
            what="the rest of the note"
            page={note.nextOffset ?? undefined}
            loading={pageLoading}
            error={pageError}
            onLoad={() => void store.read(note.sourceId, true)}
          />
        </article>
      ) : (
        <>
          {!store.loading && !store.error && store.notes.length === 0 && (
            <p className="text-sm text-muted-foreground">No notes saved yet.</p>
          )}
          <ul className="empty:hidden">
            {store.notes.map((excerpt) => (
              <li
                key={excerpt.sourceId}
                className={cn(rowClassName, rowHoverClassName, "space-y-1 py-2.5 text-xs")}
              >
                <button
                  type="button"
                  disabled={store.loading}
                  onClick={() => void store.read(excerpt.sourceId)}
                  className={cn(
                    rowActionClassName,
                    "whitespace-pre-wrap break-words text-sm font-normal",
                  )}
                >
                  {excerpt.text}
                  {excerpt.nextOffset === null ? "" : "…"}
                </button>
                <p className="text-muted-foreground">
                  From session{" "}
                  <span className={rowControlClassName}>
                    <SessionIdLink sessionId={excerpt.sourceSessionId} />
                  </span>
                </p>
              </li>
            ))}
          </ul>
          <HistoryEdge
            side="earlier"
            scroller={scroller}
            what="older notes"
            page={store.nextBefore ?? undefined}
            loading={pageLoading}
            error={pageError}
            onLoad={() => void store.load(true)}
          />
        </>
      )}
    </section>
  );
});
