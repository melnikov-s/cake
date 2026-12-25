import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import type { MessageReferencePreviewStore } from "../stores/MessageReferencePreviewStore";
import type { SourceLocation } from "../../contracts/editor/source-location";
import { MarkdownLink, useMarkdownLinkActions } from "./ai-elements/markdown";
import { MessageSourceBody, MessageSourceCopy } from "./message-source-body";
import { LoadingState } from "./ui/loading-state";

/** Read the exact linked original, not the producer's transcript or a new local turn. */
const LinkedOriginal = observer(function LinkedOriginal({
  store,
}: {
  store: MessageReferencePreviewStore;
}) {
  useEffect(() => {
    if (!store.page && !store.loading && !store.error) void store.load();
  }, [store]);
  return <MessageSourceBody store={store} exact />;
});

export const TodoFocusSources = observer(function TodoFocusSources({
  todos,
  sessionId,
  localEntries,
  checkingEarlier,
  authorizedRefs,
  onOpenSourceLocation,
}: {
  todos: ProjectTodosStore;
  sessionId: string;
  localEntries?: ReadonlySet<string>;
  checkingEarlier?: boolean;
  authorizedRefs?: ReadonlySet<string>;
  onOpenSourceLocation?(location: SourceLocation): void;
}) {
  const actions = useMarkdownLinkActions();
  const previews = new Map(todos.focusedSourcePreviews.map((store) => [store.key, store]));
  const links = todos.focusedSources
    .flatMap((link) => {
      if (authorizedRefs && !authorizedRefs.has(link.ref)) return [];
      const target = parseSessionLink(link.ref);
      const entryId =
        target?.sessionId === sessionId && !target.attachmentId ? target.messageId : undefined;
      if (entryId && localEntries?.has(entryId)) return [];
      const pending = Boolean(entryId && checkingEarlier);
      const preview = pending ? undefined : previews.get(link.ref);
      return [{ link, pending, preview }];
    })
    .sort((a, b) =>
      (a.preview?.page?.message.timestamp ?? "\uffff").localeCompare(
        b.preview?.page?.message.timestamp ?? "\uffff",
      ),
    );
  if (!links.length) return null;
  return (
    <section aria-label="Linked sources" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">Linked sources</h3>
      {links.map(({ link, pending, preview }) => {
        const message = preview?.page?.message;
        const producer =
          message && (actions?.sessionTitle?.(message.sessionId) || `Session ${message.sessionId}`);
        return (
          <article
            key={link.ref}
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-hairline bg-card px-4 py-3"
          >
            <header className="flex min-w-0 items-start justify-between gap-2">
              <div className="min-w-0">
                <MarkdownLink
                  href={link.ref}
                  presentation="text"
                  showSessionPurpose={false}
                  className="w-fit text-sm underline-offset-4"
                  aria-label={`Open source: ${link.title}`}
                  onOpenSourceLocation={onOpenSourceLocation}
                >
                  {link.title}
                </MarkdownLink>
                {message && (
                  <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
                    <span>Original message from {message.role}</span>, {producer}
                  </p>
                )}
              </div>
              {preview && <MessageSourceCopy store={preview} />}
            </header>
            {preview ? (
              <LinkedOriginal store={preview} />
            ) : pending ? (
              <LoadingState label="Checking earlier messages" />
            ) : null}
          </article>
        );
      })}
    </section>
  );
});
