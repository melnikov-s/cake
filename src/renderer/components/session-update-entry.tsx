import { autoMergeOutcomeLabel } from "../../contracts/worktrees/auto-merge";
import { MarkdownLink } from "./ai-elements/markdown";
import { Button } from "./ui/button";
import { LinkIcon } from "./ui/icons";
import { observer } from "r-state-tree/react";
import { useResultTodos } from "./use-result-todos";
import type { SourceLocation } from "../../contracts/editor/source-location";
import type { SessionUpdateEntryStore } from "../stores/SessionUpdateEntryStore";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { referenceTodoOrigin } from "../../utils/result-todo-origin";
import { ReportMessageBody } from "./report-message-body";
import { sessionStatusBadge } from "../lib/cross-session-presentation";
import { SessionMessage } from "./session-message";
import { useSessionSourceLabel } from "../hooks/use-session-source-label";

export const SessionUpdateEntry = observer(function SessionUpdateEntry({
  store,
  onOpenSourceLocation,
  todos,
}: {
  store: SessionUpdateEntryStore;
  onOpenSourceLocation?(location: SourceLocation): void;
  todos?: ProjectTodosStore;
}) {
  const { entry } = store.props;
  const source = store.source;
  const todo = {
    origin: entry.reference
      ? referenceTodoOrigin(entry.reference)
      : entry.sessionId
        ? { sessionIds: [entry.sessionId] }
        : undefined,
    todos,
  };
  const systemUpdate = !source && Boolean(entry.autoMergeOutcome || entry.systemDetail);
  const linkedTodos = useResultTodos(todos, systemUpdate ? todo.origin : undefined);
  const title = useSessionSourceLabel({
    sessionId: systemUpdate ? entry.sessionId : undefined,
    recordedTitle: entry.title,
    explicitTitle: entry.sessionId
      ? undefined
      : entry.systemDetail && entry.title !== "Interrupted report"
        ? "Session update"
        : entry.title,
    taskTitle: linkedTodos.length === 1 ? linkedTodos[0]?.title : undefined,
  });
  if (systemUpdate) {
    const outcome = entry.autoMergeOutcome;
    const needsReview = outcome
      ? !outcome.merged || !outcome.resolutionSucceeded
      : entry.needsReview || entry.title === "Interrupted report";
    const status = outcome
      ? autoMergeOutcomeLabel(outcome)
      : entry.title === "Interrupted report"
        ? "Report interrupted"
        : needsReview
          ? "Auto-merge needs review"
          : undefined;
    const item = linkedTodos[0];
    // The notice of a stopped merge queue comes from the chat that shows it.
    const sessionId = outcome?.agentSessionId ?? entry.sessionId;
    const sessionHref = sessionId ? `cake://session/${encodeURIComponent(sessionId)}` : undefined;
    return (
      <div
        data-slot="session-system-update"
        data-needs-review={needsReview || undefined}
        className="group/session-update min-w-0 px-2 py-1 text-xs text-muted-foreground"
      >
        <div className="flex w-full min-w-0 items-center gap-3">
          {item && todos ? (
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 flex-1 justify-start px-0 text-left hover:bg-transparent hover:text-foreground"
              aria-label={`View linked to-do: ${item.title}`}
              data-tooltip={title}
              onClick={() => todos.reveal(item)}
            >
              <span className="truncate">{title}</span>
            </Button>
          ) : sessionHref ? (
            <MarkdownLink
              href={sessionHref}
              presentation="text"
              title={title}
              // One row: the session-kind glyph (1d32332f) stays inline beside the truncated title.
              className="flex min-w-0 flex-1 items-center gap-1 text-xs font-medium [&>span:not([data-slot=session-purpose])]:block [&>span:not([data-slot=session-purpose])]:min-w-0 [&>span:not([data-slot=session-purpose])]:line-clamp-none [&>span:not([data-slot=session-purpose])]:truncate [&>[data-slot=session-purpose]]:shrink-0"
            >
              {title}
            </MarkdownLink>
          ) : (
            <span className="min-w-0 flex-1 truncate font-medium" data-tooltip={title}>
              {title}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-3">
            <span
              data-slot="session-update-outcome"
              className={`whitespace-nowrap text-right ${needsReview ? "font-medium text-attention-ink" : ""}`}
            >
              {status}
            </span>
            {sessionHref && (
              <MarkdownLink
                href={sessionHref}
                presentation="icon"
                className="opacity-0 transition-opacity group-hover/session-update:opacity-100 group-focus-within/session-update:opacity-100 touch:opacity-100"
                aria-label="Open session"
                title="Open session"
              >
                <LinkIcon />
              </MarkdownLink>
            )}
          </div>
        </div>
        {needsReview && (
          <p className="mt-1 whitespace-pre-wrap break-words text-foreground in-[[data-pending-incoming=true]]:text-muted-foreground">
            {outcome?.message ?? entry.text}
          </p>
        )}
        {outcome?.output && (
          <>
            <Button
              size="sm"
              variant="ghost"
              className="-ml-2.5"
              aria-expanded={store.expanded}
              onClick={() => store.toggle()}
            >
              {store.expanded ? "Hide output" : "Show output"}
            </Button>
            {store.expanded && (
              <pre className="max-h-80 overflow-auto rounded-md bg-muted/65 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
                {outcome.output}
              </pre>
            )}
          </>
        )}
        {item && todos?.error && (
          <p role="alert" className="text-destructive">
            {todos.error}
          </p>
        )}
      </div>
    );
  }
  return (
    <SessionMessage
      source={entry.sessionId ? { sessionId: entry.sessionId, title: entry.title } : undefined}
      // Let the source catalog recover ID-only metadata and follow source renames.
      title={entry.sessionId ? undefined : title}
      badges={entry.status ? [sessionStatusBadge(entry.status)] : undefined}
      sources={source ? [source] : undefined}
      preview={source ? undefined : (entry.body ?? entry.text)}
      open={store.expanded}
      onToggle={() => store.toggle()}
      todo={todo}
    >
      {!source && (
        <ReportMessageBody onOpenSourceLocation={onOpenSourceLocation}>
          {entry.body ?? entry.text}
        </ReportMessageBody>
      )}
    </SessionMessage>
  );
});
