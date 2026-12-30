import type { BackgroundJob } from "../../contracts/conversations/background-work";

export const backgroundJobStateLabels = { running: "Running", queued: "Queued" } as const;

/** Gray means that everything still waits for its turn. */
export const backgroundJobsDotStatus = (jobs: readonly BackgroundJob[]) =>
  jobs.some(({ state }) => state === "running") ? "running" : "pending";

/** "40 s", "53 min" or "1 h 12 min". */
export function shortDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** "Running 53 min", or without the time if Cake doesn't know when it began. */
export const backgroundJobTime = ({ state, since }: BackgroundJob, now: number) =>
  since === undefined
    ? backgroundJobStateLabels[state]
    : `${backgroundJobStateLabels[state]} ${shortDuration(now - since)}`;

export const backgroundJobName = ({ description }: BackgroundJob) =>
  description ?? "Background work";

/** "1 running, 1 queued". */
export function backgroundJobCounts(jobs: readonly BackgroundJob[]) {
  const queued = jobs.filter(({ state }) => state === "queued").length;
  const running = jobs.length - queued;
  return [running && `${running} running`, queued && `${queued} queued`].filter(Boolean).join(", ");
}
