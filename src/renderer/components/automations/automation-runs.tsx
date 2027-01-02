import { observer, useStore } from "r-state-tree/react";
import type { AutomationOccurrence } from "../../../contracts/automations/automation-data";
import { describeCause } from "../../../utils/trigger-text";
import { sentence } from "../../lib/waiting-message";
import { contextProjectPath } from "../../../contracts/automations/automation-data";
import { RootStore } from "../../stores/RootStore";
import { shortDateTime } from "../../lib/short-date-time";
import { cn } from "../../lib/utils";
import { HistoryEdge } from "../history-edge";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { hoverActionClassName } from "../ui/nav-item";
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
    case "Condition":
      return sentence(describeCause(source.cause));
  }
}

function SourceDetail({ source }: Pick<AutomationOccurrence, "source">) {
  if (source._tag === "Webhook")
    return <span className="block break-all font-mono">{source.deliveryId}</span>;
  if (source._tag === "Condition")
    return source.cause._tag === "Check" ? (
      <span className="line-clamp-3 break-all font-mono" data-tooltip={source.cause.output}>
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

/** Runs in a narrow panel. `named` is for those of more than one automation. */
export const AutomationRuns = observer(function AutomationRuns({
  scroller,
  named = false,
}: {
  /** What the runs scroll in. */
  scroller: HTMLElement | null;
  named?: boolean;
}) {
  const { history } = useStore(RootStore).automationsStore;
  return (
    <section aria-label="Automation run history">
      <SharedRunDialog store={history.sharedRunPrompt} />
      {history.error && !history.readingMore && (
        <Callout variant="error" role="alert" className="mb-3">
          {history.error}
          <Button size="sm" variant="outline" onClick={() => void history.load()}>
            Retry
          </Button>
        </Callout>
      )}
      {!history.loaded && history.loading && <LoadingState label="Reading run history" />}
      <ul className="empty:hidden">
        {history.occurrences.map((occurrence) => (
          <Occurrence key={occurrence.id} occurrence={occurrence} named={named} />
        ))}
      </ul>
      {!history.loading && history.loaded && history.occurrences.length === 0 && (
        <p className="py-2 text-sm text-muted-foreground">No runs yet.</p>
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

const Occurrence = observer(function Occurrence({
  occurrence,
  named,
}: {
  occurrence: AutomationOccurrence;
  named: boolean;
}) {
  const root = useStore(RootStore);
  const { automationSessionsStore: sessions } = root;
  const { history, catalog } = root.automationsStore;
  const { definition, disposition } = occurrence;
  const run =
    disposition._tag === "started"
      ? history.runs.find((run) => run.id === disposition.runId)
      : undefined;
  const summary =
    run && catalog.unresolvedSessions.find((session) => session.sessionId === run.sessionId);
  const resolved = run && sessions.isResolved(run.sessionId);
  const outcome = summary?.running
    ? "running"
    : summary?.keptForReviewAt
      ? "review"
      : (run?.status._tag ?? disposition._tag);
  const reason =
    "reason" in disposition
      ? disposition.reason
      : run && "reason" in run.status
        ? run.status.reason
        : undefined;
  const time = <ShortTime at={occurrence.occurredAt} />;
  const title = named ? definition.name : time;
  const projectPath = contextProjectPath(definition.context);
  const scoped = root.workspaceNavigatorStore.projectPath !== undefined;
  const action = (label: string, onClick: () => void, quiet = false) => (
    <Button
      size="sm"
      variant="ghost"
      disabled={history.changing || sessions.changing}
      className={cn("-my-1", quiet && hoverActionClassName)}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  return (
    <li
      className={cn(
        rowClassName,
        run && rowHoverClassName,
        "group/nav-item flex items-start gap-2 py-2 text-xs",
      )}
    >
      <div className="grid min-w-0 flex-1 gap-0.5 text-muted-foreground">
        <span className="flex flex-wrap items-baseline gap-x-3">
          {run ? (
            <button
              type="button"
              className={cn(rowActionClassName, "wrap-anywhere")}
              onClick={() => root.navigationStore.openAutomationRun(run, definition.name)}
            >
              <span className="sr-only">Open run </span>
              {title}
            </button>
          ) : (
            <span className="font-medium text-foreground">{title}</span>
          )}
          <MetaList
            items={[
              <AutomationOutcomeStatus key="outcome" outcome={outcome} />,
              resolved && "Resolved",
            ]}
          />
        </span>
        <MetaList
          items={[
            named && time,
            named &&
              !scoped &&
              (projectPath ? root.projectCatalogStore.nameForPath(projectPath) : "No project"),
            sourceLabel(occurrence),
          ]}
        />
        <SourceDetail source={occurrence.source} />
        {reason && <p className="line-clamp-4 wrap-anywhere">{reason}</p>}
      </div>
      <div className={cn("shrink-0", rowControlClassName)}>
        {run && summary?.running
          ? action("Stop", () => void history.cancelRun(run.id))
          : run
            ? action(
                resolved ? "Unresolve" : "Resolve",
                () => void sessions.setResolved([run.sessionId], !resolved),
                resolved,
              )
            : disposition._tag === "queued"
              ? action("Cancel queued", () => void history.cancelQueued(occurrence.id))
              : null}
      </div>
    </li>
  );
});
