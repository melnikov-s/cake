import type { RootStore } from "../../stores/RootStore";
import { cn } from "../../lib/utils";
import { ActivityCount } from "../ui/activity-count";
import { LightningIcon } from "../ui/icons";
import { StatusDot } from "../ui/status-dot";
import type { WorkspaceTab } from "../workspace-tab-strip";

/** Read it in an observed render. Its sign is what shows from every other tab. */
export function automationTab(root: RootStore, active: boolean): WorkspaceTab {
  const { automationsStore: automations, workspaceNavigatorStore: navigator } = root;
  const { running, worst, allPaused, text } = automations.signs;
  const label = automations.catalog.loaded ? `Automations: ${text}` : "Automations";
  const sign = (compact: boolean) =>
    (running > 0 || worst || allPaused) && (
      <span className="relative inline-flex items-center gap-1" data-slot="automation-sign">
        <ActivityCount count={running} compact={compact} />
        {worst && (
          <StatusDot
            status={worst}
            data-sign={worst}
            // On the count's corner, because a phone's tab has no room beside it.
            className={cn(compact && running > 0 && "absolute -top-0.5 -right-0.5")}
          />
        )}
        {allPaused && <StatusDot status="stopped" data-sign="paused" />}
      </span>
    );
  return {
    id: "automations",
    label: "Automations",
    icon: <LightningIcon size={18} />,
    active,
    onSelect: () => navigator.show("automations"),
    onReselect: () => automations.showList(),
    ariaLabel: label,
    title: label,
    counts: sign(false),
    badges: sign(true),
  };
}
