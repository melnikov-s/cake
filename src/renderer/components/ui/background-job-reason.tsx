import type { BackgroundJob } from "../../../contracts/conversations/background-work";
import { useNow } from "../../hooks/use-now";
import {
  backgroundJobCounts,
  backgroundJobName,
  backgroundJobTime,
  shortDuration,
} from "../../lib/background-jobs";

/**
 * What a session waits for, in place of its last activity time. The state and the time come first,
 * so that a narrow list cuts only the description.
 */
export function BackgroundJobReason({ jobs }: { jobs: readonly BackgroundJob[] }) {
  const now = useNow();
  const [first] = jobs;
  if (!first) return null;
  const single = jobs.length === 1 ? first : undefined;
  const known = jobs.flatMap(({ since }) => since ?? []);
  const longest = known.length ? shortDuration(now - Math.min(...known)) : undefined;
  return (
    <span
      data-slot="background-job-reason"
      className="flex min-w-0 flex-1 gap-2 text-xs tabular-nums"
      title={jobs
        .map((job) => `${backgroundJobName(job)}, ${backgroundJobTime(job, now).toLowerCase()}`)
        .join("\n")}
    >
      <span className="shrink-0">
        {single?.description
          ? backgroundJobTime(single, now)
          : [single ? backgroundJobName(single) : backgroundJobCounts(jobs), longest]
              .filter(Boolean)
              .join(", ")}
      </span>
      {single?.description && <span className="min-w-0 truncate">{single.description}</span>}
    </span>
  );
}
