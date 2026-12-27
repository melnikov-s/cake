import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { AutomationOccurrence } from "../../../contracts/automations/automation-data";
import { describeCause } from "../../../utils/trigger-text";
import { RootStore } from "../../stores/RootStore";
import { shortDateTime } from "../../lib/short-date-time";
import { cn } from "../../lib/utils";
import { HistoryEdge } from "../history-edge";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { LoadingState } from "../ui/loading-state";
import { MetaList } from "../ui/meta-list";
import { SessionIdLink } from "../ui/session-id-link";
import { ShortTime } from "../ui/short-time";
import { SharedRunDialog } from "../shared-run-dialog";
import { MarkdownLink } from "../ai-elements/markdown";
import { messageReference } from "../../../contracts/conversations/message-reference";
import {
  AutomationOutcomeStatus,
  rowActionClassName,
  rowClassName,
  rowControlClassName,
  rowHoverClassName,
} from "./automation-status";
import { eventKinds } from "./automation-trigger-fields";

/** A schedule that ran on time says nothing the row's own time does not. */
const lateAfterMs = 60_000;

function sourceLabel({ source, occurredAt }: AutomationOccurrence) {
  switch (source._tag) {
    case "Manual":
      return "Manual";
    case "Schedule":
      return Date.parse(occurredAt) - Date.parse(source.scheduledAt) > lateAfterMs
        ? `Schedule, due ${shortDateTime(source.scheduledAt)}`
        : "Schedule";
    case "Webhook":
      return `GitHub, ${source.data.repository} #${source.data.pullRequest}`;
    case "Event":
      return eventKinds.find(({ value }) => value === source.event)?.label ?? source.event;
    case "Condition": {
      const cause = describeCause(source.cause);
      return `${cause.charAt(0).toUpperCase()}${cause.slice(1)}`;
    }
  }
}

function SourceDetail({ source }: Pick<AutomationOccurrence, "source">) {
  if (source._tag === "Webhook")
    return <span className="block break-all font-mono">{source.deliveryId}</span>;
  if (source._tag === "Condition")
    return source.cause._tag === "Check" ? (
      <span className="line-clamp-3 break-all font-mono" title={source.cause.output}>
        {source.cause.output}
      </span>
    ) : null;
  const link =
    source._tag === "Event" ? (
      source.sourceMessageId ? (
        <MarkdownLink href={messageReference(source.sourceSessionId, source.sourceMessageId)}>
          Original message
        </MarkdownLink>
      ) : (
        <SessionIdLink sessionId={source.sourceSessionId} />
      )
    ) : source._tag === "Manual" && source.requestedBySessionId ? (
      <SessionIdLink sessionId={source.requestedBySessionId} />
    ) : null;
  return link && <span className={cn("inline-block", rowControlClassName)}>{link}</span>;
}

export const AutomationRuns = observer(function AutomationRuns() {
  const root = useStore(RootStore);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const history = root.automationsStore.history;
  const global = root.automationsStore.globalHistory;
  return (
    <section
      ref={setScroller}
      className="min-h-0 flex-1 overflow-auto px-8 py-3 pb-safe-3"
      aria-label="Automation run history"
    >
      <SharedRunDialog store={history.sharedRunPrompt} />
      {history.error && !history.readingMore && (
        <Callout variant="error" role="alert" className="mb-3">
          {history.error}
        </Callout>
      )}
      {!history.loaded && history.loading && <LoadingState label="Reading run history" />}
      {history.occurrences.length > 0 && (
        <table className="w-full min-w-[600px] text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              {["Time", ...(global ? ["Automation"] : []), "Trigger", "Outcome", ""].map(
                (label) => (
                  <th key={label} className="border-b border-border/65 py-2 pr-6 font-normal">
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {history.occurrences.map((occurrence) => {
              const { definition, disposition } = occurrence;
              const run =
                disposition._tag === "started"
                  ? history.runs.find((run) => run.id === disposition.runId)
                  : undefined;
              const summary =
                run &&
                root.props.projection.automations.unresolvedSessions.find(
                  (session) => session.sessionId === run.sessionId,
                );
              const resolved = run && root.automationSessionsStore.isResolved(run.sessionId);
              const outcome = summary?.running ? "running" : (run?.status._tag ?? disposition._tag);
              const reason =
                "reason" in disposition
                  ? disposition.reason
                  : run && "reason" in run.status
                    ? run.status.reason
                    : undefined;
              const time = <ShortTime at={occurrence.occurredAt} />;
              const title = global ? definition.name : time;
              const primary = run ? (
                <button
                  type="button"
                  className={rowActionClassName}
                  onClick={() => root.navigationStore.openAutomationRun(run, definition.name)}
                >
                  <span className="sr-only">Open run </span>
                  {title}
                </button>
              ) : (
                <span className="font-medium">{title}</span>
              );
              return (
                <tr key={occurrence.id} className={cn(rowClassName, run && rowHoverClassName)}>
                  <td className="py-2.5 pr-6 text-muted-foreground">{global ? time : primary}</td>
                  {global && (
                    <td className="py-2.5 pr-6">
                      {primary}
                      <span className="block text-muted-foreground">
                        {definition.context._tag === "Global"
                          ? "Global"
                          : root.projectCatalogStore.nameForPath(definition.context.projectPath)}
                      </span>
                    </td>
                  )}
                  <td className="py-2.5 pr-6 text-muted-foreground">
                    <span className="block">{sourceLabel(occurrence)}</span>
                    <SourceDetail source={occurrence.source} />
                  </td>
                  <td className="py-2.5 pr-6">
                    <MetaList
                      className="text-muted-foreground"
                      items={[
                        <AutomationOutcomeStatus key="outcome" outcome={outcome} />,
                        resolved && "Resolved",
                      ]}
                    />
                    {reason && <p className="mt-0.5 max-w-sm text-muted-foreground">{reason}</p>}
                  </td>
                  <td className="w-px whitespace-nowrap">
                    <div className={cn("flex justify-end", rowControlClassName)}>
                      {run && summary?.running ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={history.changing}
                          onClick={() => void history.cancelRun(run.id)}
                        >
                          Stop
                        </Button>
                      ) : run ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={history.changing}
                          onClick={() =>
                            void root.automationSessionsStore
                              .loadRun(run, definition.name)
                              .setResolved(!resolved)
                          }
                        >
                          {resolved ? "Unresolve" : "Resolve"}
                        </Button>
                      ) : disposition._tag === "queued" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={history.changing}
                          onClick={() => void history.cancelQueued(occurrence.id)}
                        >
                          Cancel queued
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {!history.loading && history.loaded && history.occurrences.length === 0 && (
        <p className="py-8 text-sm text-muted-foreground">No runs yet.</p>
      )}
      <HistoryEdge
        side="earlier"
        scroller={scroller}
        what="older runs"
        page={history.nextOffset ?? undefined}
        loading={history.loading && history.readingMore}
        paused={history.loading}
        error={history.readingMore ? history.error : undefined}
        onLoad={() => void history.load(true)}
      />
    </section>
  );
});
