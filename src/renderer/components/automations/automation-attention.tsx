import { observer, useStore } from "r-state-tree/react";
import type { AutomationAttention } from "../../lib/automation-groups";
import { shortDateTime } from "../../lib/short-date-time";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { IconSizeProvider } from "../ui/icon-size";
import { LightningIcon } from "../ui/icons";

/** Tells an automation from a to-do in "Needs you". */
export function AutomationName({ name }: { name: string }) {
  return (
    <>
      <span aria-hidden="true" className="mr-1 inline-flex h-[1lh] items-center align-top">
        <IconSizeProvider size="inline">
          <LightningIcon />
        </IconSizeProvider>
      </span>
      {name}
    </>
  );
}

export function automationAttentionText({ automation, run }: AutomationAttention) {
  if (run?.keptForReviewAt) return `Review the run of ${shortDateTime(run.keptForReviewAt)}`;
  return automation.state._tag === "suspended" ? `Suspended: ${automation.state.reason}` : "";
}

/** Leads to the run, or to the automation in its tab. */
export function openAutomationAttention(root: RootStore, { automation, run }: AutomationAttention) {
  if (run) root.navigationStore.openAutomationSession(run.sessionId);
  else if (automation.id) void root.navigationStore.openAutomation(automation.id);
}

/** Deals with it without opening it. Nothing here waits for later: the tab keeps showing it. */
export const AutomationAttentionAction = observer(function AutomationAttentionAction({
  item: { automation, run },
  ready = true,
  className,
  onDone,
}: {
  item: AutomationAttention;
  ready?: boolean;
  className?: string;
  onDone?(): void;
}) {
  const { automationsStore: automations, automationSessionsStore: runs } = useStore(RootStore);
  const busy = run ? runs.changing : automations.changing;
  return (
    <Button
      variant="ghost"
      size="sm"
      className={className}
      aria-label={`${run ? "Resolve" : "Pause"}: ${automation.name}`}
      // Unlike disabled, this keeps keyboard focus.
      aria-disabled={!ready || busy || undefined}
      onClick={() => {
        if (!ready || busy) return;
        if (run) void runs.setResolved([run.sessionId], true);
        else if (automation.id) void automations.pause(automation.id);
        onDone?.();
      }}
    >
      {run ? "Resolve" : "Pause"}
    </Button>
  );
});
