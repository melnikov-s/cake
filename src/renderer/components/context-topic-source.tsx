import { useId } from "react";
import { observer } from "r-state-tree/react";
import {
  topicOriginalPageChars,
  type ProjectTopicPassage,
} from "../../contracts/cake-chats/project-topic-browse";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { useSessionSourceLabel } from "../hooks/use-session-source-label";
import type { ContextTopicBrowserStore } from "../stores/ContextTopicBrowserStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";

export const ContextTopicSource = observer(function ContextTopicSource({
  sessionId,
  passages,
  store,
}: {
  sessionId: string;
  passages: readonly ProjectTopicPassage[];
  store: ContextTopicBrowserStore;
}) {
  const id = useId();
  const local = sessionId === store.sessionId;
  const source = useSessionSourceLabel({
    sessionId,
    explicitTitle: local
      ? sessionId === CAKE_CHAT_SESSION_ID
        ? "Cake Chat"
        : "Project Chat"
      : undefined,
  });
  return (
    <section aria-labelledby={id} className="border-t border-border/65 pt-2.5">
      <h4
        id={id}
        title={sessionId}
        className="text-xs font-semibold wrap-anywhere text-muted-foreground"
      >
        {source}
      </h4>
      <ol className="space-y-3 pt-2">
        {passages.map((preview, index) => {
          const open = preview.ref === store.originalRef;
          const original = open ? store.original : undefined;
          const loading = open && store.loading === "Original";
          const error =
            open && store.failure?.request._tag === "Original" ? store.failure.message : undefined;
          const current = original ?? preview;
          const content = `${id}-original-${index}`;
          const label = `${id}-label-${index}`;
          const readPage = async (offset: number) => {
            await store.openOriginal(preview.ref, offset);
            if (store.originalRef === preview.ref) document.getElementById(content)?.focus();
          };
          const timestamp = new Date(preview.timestamp);
          return (
            <li key={preview.ref} className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <p id={label} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                  <span className="font-semibold">
                    {preview.role === "user" ? "User" : "Assistant"}
                  </span>
                  <time className="text-muted-foreground" dateTime={preview.timestamp}>
                    {Number.isNaN(timestamp.getTime())
                      ? "Date unavailable"
                      : timestamp.toLocaleString(undefined, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                  </time>
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="-mr-1 h-auto px-1.5 py-1 text-xs text-muted-foreground"
                  aria-expanded={open}
                  aria-controls={content}
                  aria-describedby={label}
                  disabled={!open && Boolean(store.loading)}
                  onClick={() =>
                    open ? store.closeOriginal() : void store.openOriginal(preview.ref)
                  }
                >
                  {open ? "Hide original" : "Read original"}
                </Button>
              </div>
              <div
                id={content}
                className="space-y-2 rounded-sm focus-visible:outline-1 focus-visible:outline-ring"
                tabIndex={-1}
                aria-busy={loading || undefined}
              >
                {loading && <LoadingSpinner label="Loading original message" />}
                {error && (
                  <Callout variant="error" role="alert">
                    <span>{error}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="justify-self-start"
                      onClick={() => void store.retry()}
                    >
                      Retry original
                    </Button>
                  </Callout>
                )}
                {original === null ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    Original message is no longer available.
                  </p>
                ) : (
                  <blockquote className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap select-text">
                    {current.text}
                    {!original && current.nextOffset !== null ? "…" : ""}
                  </blockquote>
                )}
                {original && (original.offset > 0 || original.nextOffset !== null) && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={Boolean(store.loading) || !original.offset}
                      onClick={() =>
                        void readPage(Math.max(0, original.offset - topicOriginalPageChars))
                      }
                    >
                      Previous
                    </Button>
                    <span role="status" className="tabular-nums">
                      {original.offset + 1}–{original.offset + original.text.length} of{" "}
                      {original.totalChars} characters
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={Boolean(store.loading) || original.nextOffset === null}
                      onClick={() => {
                        if (original.nextOffset !== null) void readPage(original.nextOffset);
                      }}
                    >
                      Next
                    </Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
});
