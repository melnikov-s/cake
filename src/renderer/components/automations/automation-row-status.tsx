import type { AutomationEntry } from "../../lib/automation-groups";
import type { AutomationSummary } from "../../models/AutomationSummary";
import { useNow } from "../../hooks/use-now";
import { shortDuration } from "../../lib/background-jobs";
import { cn } from "../../lib/utils";
import { countdown, describeCheck, sentence } from "../../lib/waiting-message";
import { describeHold, describeWaitsFor } from "../../../utils/trigger-text";
import { CheckFacts } from "../scheduled-prompts";
import { MetaList } from "../ui/meta-list";
import { ShortTime } from "../ui/short-time";
import { StatusDot } from "../ui/status-dot";

const indicators = {
  review: { dot: "attention", ring: "bg-attention/15" },
  failed: { dot: "failed", ring: "bg-destructive/15" },
  running: { dot: "running", ring: "bg-accent/15" },
  waiting: { dot: "success", ring: "bg-success/15" },
  paused: { dot: "stopped", ring: undefined },
  archived: { dot: "stopped", ring: "opacity-55" },
} as const;

/** The words beside it say the same. */
export function AutomationIndicator({ group }: Pick<AutomationEntry, "group">) {
  const { dot, ring } = indicators[group];
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center rounded-full", ring)}
    >
      <StatusDot status={dot} />
    </span>
  );
}

function lastResult({ lastRun }: AutomationSummary) {
  return (
    lastRun && (
      <>
        Last run {lastRun.outcome} <ShortTime at={lastRun.finishedAt} />
      </>
    )
  );
}

/** Its state, when it runs next or what it waits for, and how the last run ended. */
export function AutomationRowStatus({ entry }: { entry: AutomationEntry }) {
  const now = useNow();
  const { automation, group, kept, runningSince } = entry;
  const { state, activity, waitsFor, nextScheduledAt, lastRun } = automation;
  const active = state._tag === "active";
  // One that is paused keeps its old time.
  const next =
    active &&
    (waitsFor
      ? sentence(describeWaitsFor(waitsFor))
      : nextScheduledAt && (
          <>
            {sentence(countdown(nextScheduledAt, now) ?? "due now")},{" "}
            <ShortTime at={nextScheduledAt} />
          </>
        ));
  const running = activity.runningSessions > 0 && (
    <span className={cn("text-accent", group === "running" && "font-medium")}>
      {activity.runningSessions > 1
        ? `${activity.runningSessions} running`
        : runningSince
          ? `Running ${shortDuration(now - Date.parse(runningSince))}`
          : "Running"}
    </span>
  );
  const queued = activity.queuedOccurrences > 0 && `${activity.queuedOccurrences} queued`;
  // It can be in a group above these for an earlier run.
  const stopped =
    group !== "paused" && group !== "archived" && state._tag !== "active"
      ? { paused: "Paused", suspended: undefined, archived: "Archived" }[state._tag]
      : undefined;
  const facts = () => {
    switch (group) {
      case "review": {
        const newest = kept.at(-1);
        return [
          <span key="group" className="font-medium text-attention-ink">
            {newest ? "Needs review" : "Suspended"}
          </span>,
          kept.length > 1
            ? `${kept.length} runs`
            : newest?.keptForReviewAt && (
                <>
                  Ran <ShortTime at={newest.keptForReviewAt} />
                </>
              ),
          running,
          next,
        ];
      }
      case "failed":
        return [
          <span key="group" className="font-medium text-destructive">
            Last run failed
          </span>,
          lastRun && <ShortTime at={lastRun.finishedAt} />,
          running,
          next,
        ];
      case "running":
        return [running, lastResult(automation)];
      case "waiting":
        return [
          next && (
            <span key="next" className="text-foreground">
              {next}
            </span>
          ),
          lastResult(automation),
        ];
      case "paused":
        return ["Paused", lastResult(automation)];
      case "archived":
        return ["Archived", lastResult(automation)];
    }
  };
  const condition = waitsFor?._tag === "Condition" ? waitsFor : undefined;
  const check = condition && describeCheck(condition, { now, active });
  const reason =
    state._tag === "suspended" ? state.reason : group === "failed" ? lastRun?.reason : undefined;
  return (
    <div className="grid min-w-0 gap-0.5 text-xs leading-4 touch:leading-5 text-muted-foreground tabular-nums">
      <MetaList items={[...facts(), stopped, queued]} />
      {active && condition?.state.hold && <span>{describeHold(condition.state.hold)}</span>}
      {active && check && <CheckFacts check={check} />}
      {reason && <span className="line-clamp-2 wrap-anywhere">{reason}</span>}
    </div>
  );
}
