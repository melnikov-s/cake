import { backgroundJobCounts, backgroundJobsDotStatus } from "../lib/background-jobs";
import type { BackgroundJobsStore } from "../stores/BackgroundJobsStore";
import type { InsetDisclosureSection } from "./ui/inset-disclosures";
import { StatusDot } from "./ui/status-dot";

/** Says in the bar that jobs run. They are listed only at the end of the chat. */
export function backgroundJobsSection(store: BackgroundJobsStore): InsetDisclosureSection[] {
  const { jobs } = store;
  if (!jobs.length) return [];
  const label = "Background jobs";
  const counts = backgroundJobCounts(jobs);
  return [
    {
      id: "background-jobs",
      label,
      count: jobs.length,
      icon: <StatusDot status={backgroundJobsDotStatus(jobs)} size="sm" />,
      summary: null,
      preview: (
        <span className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 truncate">{label}</span>
          <span className="shrink-0 font-normal text-muted-foreground tabular-nums">{counts}</span>
        </span>
      ),
      accessibleLabel: `${label}, ${counts}`,
      accessibleDescription: "Shows them at the end of the chat",
      regionLabel: label,
      onActivate: () => store.showEnd(),
    },
  ];
}
