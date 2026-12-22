import { observer } from "r-state-tree/react";
import type { AutomationNotesStore } from "../../stores/AutomationNotesStore";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { LoadingState } from "../ui/loading-state";

export const AutomationNotes = observer(function AutomationNotes({
  store,
}: {
  store: AutomationNotesStore;
}) {
  const note = store.selected;
  return (
    <section
      className="min-h-0 flex-1 space-y-3 overflow-auto px-8 py-4"
      aria-label="Automation notes"
    >
      <div className="flex items-center justify-between gap-3">
        {note ? (
          <Button variant="ghost" size="sm" onClick={() => store.back()}>
            All notes
          </Button>
        ) : (
          <h2 className="text-sm font-medium">Notes from previous runs</h2>
        )}
        {!note && (
          <Button
            variant="ghost"
            size="sm"
            disabled={store.loading}
            onClick={() => void store.load()}
          >
            Refresh notes
          </Button>
        )}
      </div>
      {store.error && (
        <Callout variant="error" role="alert">
          {store.error}
        </Callout>
      )}
      {store.loading && <LoadingState label="Loading notes" />}
      {note ? (
        <article className="space-y-3 rounded-lg border border-border p-3">
          <h2 className="text-sm font-medium">Original note</h2>
          <p className="break-all text-xs text-muted-foreground">
            Source session: {note.sourceSessionId}
          </p>
          <pre className="whitespace-pre-wrap break-words font-sans text-sm">{note.text}</pre>
          {note.nextOffset !== null && (
            <Button
              variant="outline"
              size="sm"
              disabled={store.loading}
              onClick={() => void store.read(note.sourceId, true)}
            >
              Load more of note
            </Button>
          )}
        </article>
      ) : (
        <>
          {!store.loading && !store.error && store.notes.length === 0 && (
            <p className="text-sm text-muted-foreground">No notes saved yet.</p>
          )}
          <ul className="divide-y divide-border rounded-lg border border-border empty:hidden">
            {store.notes.map((excerpt) => (
              <li key={excerpt.sourceId}>
                <button
                  type="button"
                  disabled={store.loading}
                  onClick={() => void store.read(excerpt.sourceId)}
                  className="w-full space-y-1 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="block whitespace-pre-wrap break-words">
                    {excerpt.text}
                    {excerpt.nextOffset === null ? "" : "…"}
                  </span>
                  <span className="block break-all text-xs text-muted-foreground">
                    Source session: {excerpt.sourceSessionId}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {store.nextBefore && (
            <Button
              variant="outline"
              size="sm"
              disabled={store.loading}
              onClick={() => void store.load(true)}
            >
              Load older notes
            </Button>
          )}
        </>
      )}
    </section>
  );
});
