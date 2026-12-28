import { stripVTControlCharacters } from "node:util";
import type { BackgroundJob } from "../../contracts/conversations/background-work";
import { BACKGROUND_OUTPUT_MAX_LENGTH } from "../../contracts/conversations/background-work";
import type { IntegrationSnapshot } from "../../integration-sdk";

const maxJobs = 100;
const maxLines = 200;
/** Stands for work that an integration reports without saying what it is. */
const unnamed = "background";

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
  for (const { id, description, state, since, hasOutput } of reported.slice(0, maxJobs)) {
    if (!id || id.length > 256) continue;
    const text = description?.replace(/\s+/g, " ").trim().slice(0, 500);
    jobs.set(id, {
      id,
      ...(text ? { description: text } : null),
      state: state === "queued" ? "queued" : "running",
      ...(since !== undefined && Number.isFinite(since) ? { since } : null),
      ...(hasOutput ? { hasOutput } : null),
    });
  }
  return [...jobs.values()];
}

/** Characters that a terminal obeys, or that reorder the text around them. */
// oxlint-disable-next-line no-control-regex
const hidden = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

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
