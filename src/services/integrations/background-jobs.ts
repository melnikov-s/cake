import { stripVTControlCharacters } from "node:util";
import type {
  BackgroundJob,
  BackgroundJobCommand,
} from "../../contracts/conversations/background-work";
import {
  BACKGROUND_COMMAND_MAX_LENGTH,
  BACKGROUND_OUTPUT_MAX_LENGTH,
} from "../../contracts/conversations/background-work";
import type { IntegrationBackgroundJob, IntegrationSnapshot } from "../../integration-sdk";

const maxJobs = 100;
const maxLines = 200;
/** Characters that a terminal obeys, or that reorder the text around them. */
// oxlint-disable-next-line no-control-regex
const hidden = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** Stands for work that an integration reports without saying what it is. */
const unnamed = "background";

/** One line for a row. A command can be a long script, so only its start is looked at. */
const oneLine = (text: string | undefined) =>
  text?.trimStart().slice(0, 2_000).replace(/\s+/g, " ").trim().slice(0, 500);

const whatRuns = ({ command, task }: IntegrationBackgroundJob) =>
  command?.trim() ? "command" : task?.trim() ? "task" : undefined;

/** What runs in the background now. `known` is absent until the session's first snapshot. */
export function backgroundJobs(
  {
    backgroundJobs: reported,
    backgroundWork,
    backgroundCommand,
  }: Pick<IntegrationSnapshot, "backgroundJobs" | "backgroundWork" | "backgroundCommand">,
  known: readonly BackgroundJob[] | undefined,
  now: number,
): readonly BackgroundJob[] {
  if (!reported) {
    if (!backgroundWork && !backgroundCommand) return [];
    const same = known?.find(({ id }) => id === unnamed);
    // Work that the session was opened with began at a time that nobody told.
    return [same ?? { id: unnamed, state: "running", ...(known ? { since: now } : null) }];
  }
  const jobs = new Map<string, BackgroundJob>();
  for (const job of reported.slice(0, maxJobs)) {
    const { id, description, state, since, hasOutput } = job;
    if (!id || id.length > 256) continue;
    const runs = whatRuns(job);
    const text = oneLine(description) || (runs && oneLine(job[runs])?.replace(hidden, "�"));
    jobs.set(id, {
      id,
      ...(text ? { description: text } : null),
      state: state === "queued" ? "queued" : "running",
      ...(since !== undefined && Number.isFinite(since) ? { since } : null),
      ...(hasOutput ? { hasOutput } : null),
      ...(runs ? { runs } : null),
    });
  }
  return [...jobs.values()];
}

/**
 * What the job runs, as plain text with its own line breaks. A hidden character leaves a mark: the
 * reader must not take the command for another one.
 */
export function backgroundJobCommand(
  reported: readonly IntegrationBackgroundJob[] | undefined,
  jobId: string,
): BackgroundJobCommand | undefined {
  const job = reported?.slice(0, maxJobs).findLast(({ id }) => id === jobId);
  const runs = job && whatRuns(job);
  if (!runs) return undefined;
  const text = job[runs]!.replace(/^\s*\n/, "")
    .trimEnd()
    .replace(/\r\n/g, "\n");
  if (text.length <= BACKGROUND_COMMAND_MAX_LENGTH) return { text: text.replace(hidden, "�") };
  const start = text.slice(0, BACKGROUND_COMMAND_MAX_LENGTH).replace(/[\ud800-\udbff]$/, "");
  return { text: start.replace(hidden, "�"), cut: true };
}

/** The end of a command's output as plain text, with what a terminal would show of each line. */
export function plainOutput(text: string) {
  return stripVTControlCharacters(text)
    .replace(/\r+\n/g, "\n")
    .trimEnd()
    .split("\n")
    .slice(-maxLines)
    .map((line) => line.slice(line.trimEnd().lastIndexOf("\r") + 1).replace(hidden, ""))
    .join("\n")
    .slice(-BACKGROUND_OUTPUT_MAX_LENGTH);
}
