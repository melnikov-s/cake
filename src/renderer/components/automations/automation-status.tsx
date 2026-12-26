import type {
  AutomationOccurrence,
  AutomationRun,
  AutomationState,
} from "../../../contracts/automations/automation-data";
import { StatusDot, statusDotGapClassName, type StatusDotProps } from "../ui/status-dot";
import { cn } from "../../lib/utils";

interface StatusLabel {
  readonly label: string;
  readonly dot: StatusDotProps["status"];
}

const states = {
  active: { label: "Active", dot: "success" },
  paused: { label: "Paused", dot: "stopped" },
  suspended: { label: "Suspended", dot: "attention" },
  archived: { label: "Archived", dot: "stopped" },
} satisfies Record<AutomationState["_tag"], StatusLabel>;

const outcomes = {
  started: { label: "Started", dot: "pending" },
  queued: { label: "Queued", dot: "pending" },
  running: { label: "Running", dot: "running" },
  completed: { label: "Completed", dot: "success" },
  failed: { label: "Failed", dot: "failed" },
  blocked: { label: "Blocked", dot: "attention" },
  skipped: { label: "Skipped", dot: "stopped" },
  canceled: { label: "Canceled", dot: "stopped" },
} satisfies Record<
  AutomationOccurrence["disposition"]["_tag"] | AutomationRun["status"]["_tag"],
  StatusLabel
>;

function Status({ label, dot, className }: StatusLabel & { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-baseline whitespace-nowrap text-foreground",
        statusDotGapClassName,
        className,
      )}
    >
      <StatusDot status={dot} className="self-center" />
      {label}
    </span>
  );
}

export function AutomationStateStatus({ state }: { state: AutomationState }) {
  return <Status {...states[state._tag]} />;
}

export function AutomationRunningStatus({ count }: { count: number }) {
  return <Status label={`${count} running`} dot="running" />;
}

export function AutomationOutcomeStatus({ outcome }: { outcome: keyof typeof outcomes }) {
  return <Status {...outcomes[outcome]} />;
}

/** Makes the row's button cover the whole row. Other controls in the row need `rowControlClassName`. */
export const rowActionClassName =
  "text-left font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring";
export const rowControlClassName = "relative z-10";
export const rowClassName = "relative border-b border-border/65 transition-colors";
export const rowHoverClassName = "hover:bg-foreground/[0.035]";
