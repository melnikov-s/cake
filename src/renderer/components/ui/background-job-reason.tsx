import type { BackgroundJob } from "../../../contracts/conversations/background-work";
import { useNow } from "../../hooks/use-now";
import {
  backgroundJobCounts,
  backgroundJobName,
  backgroundJobStateLabels,
  backgroundJobTime,
  shortDuration,
} from "../../lib/background-jobs";

/** Only the compact status ticks. The session row shows the descriptions on a separate line. */
export function BackgroundJobReason({ jobs }: { jobs: readonly BackgroundJob[] }) {
  const now = useNow();
  const [first] = jobs;
  if (!first) return null;
  const single = jobs.length === 1 ? first : undefined;
  const known = jobs.flatMap(({ since }) => since ?? []);
  const longest = known.length ? shortDuration(now - Math.min(...known)) : undefined;
  const details = jobs
    .map((job) => `${backgroundJobName(job)}, ${backgroundJobTime(job, now).toLowerCase()}`)
    .join("\n");
  return (
    <span
      data-slot="background-job-reason"
      className="flex h-[1lh] min-w-0 flex-wrap overflow-hidden text-xs tabular-nums"
      // For one job the row says all of this itself.
      aria-description={single ? undefined : details}
      data-tooltip={details}
    >
      <span className="truncate">
        {single
          ? single.description
            ? backgroundJobStateLabels[single.state]
            : backgroundJobName(single)
          : backgroundJobCounts(jobs)}
      </span>
      {longest && (
        <span className="whitespace-pre">
          {single?.description ? " " : ", "}
          {longest}
        </span>
      )}
    </span>
  );
}
