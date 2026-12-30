import {
  defaultProjectSettings,
  type ProjectSettings,
} from "../../contracts/application/application-data";

/** What starts a project's merge batches by themselves, as text fields. */
export const mergeBatchFields = ["mergeBatchMinutes", "mergeBatchTriggerSessions"] as const;
export type MergeBatchField = (typeof mergeBatchFields)[number];
export type MergeBatchTexts = Readonly<Record<MergeBatchField, string>>;

export const wholeNumber = (draft: string, minimum: number, maximum: number) => {
  const text = draft.trim();
  const value = Number(text);
  return text && Number.isInteger(value) && value >= minimum && value <= maximum
    ? value
    : undefined;
};

/** The trigger is off while its field is empty. */
export const mergeBatchTexts = (settings: Pick<ProjectSettings, MergeBatchField>) => ({
  mergeBatchMinutes: String(settings.mergeBatchMinutes),
  mergeBatchTriggerSessions: settings.mergeBatchTriggerSessions
    ? String(settings.mergeBatchTriggerSessions)
    : "",
});

/** What the fields say, with a problem for each one that cannot be saved as it is. */
export function readMergeBatchTexts(texts: MergeBatchTexts) {
  const minutes = wholeNumber(texts.mergeBatchMinutes, 0, 1_440);
  const trigger = wholeNumber(texts.mergeBatchTriggerSessions.trim() || "0", 0, 100);
  const problems = {
    mergeBatchMinutes: minutes === undefined ? "From 0 to 1440 minutes" : undefined,
    mergeBatchTriggerSessions:
      trigger === undefined ? "Up to 100 sessions, or empty for off" : undefined,
  };
  const values: Partial<Pick<ProjectSettings, MergeBatchField>> = {
    ...(minutes === undefined ? null : { mergeBatchMinutes: minutes }),
    ...(trigger === undefined ? null : { mergeBatchTriggerSessions: trigger }),
  };
  return { values, problems };
}

export const mergeBatchLabels = {
  mergeBatchMinutes: "Maximum wait in minutes",
  mergeBatchTriggerSessions: "Start early at this many ready sessions",
} satisfies Record<MergeBatchField, string>;

export const automaticBatchHelp =
  "Batches start as soon as no other session is working toward this queue. Otherwise, the wait starts with the first ready session.";

/** To follow the name of a project. */
export const mergeBatchSummary = (settings = defaultProjectSettings()) =>
  [
    `waits up to ${settings.mergeBatchMinutes} min`,
    ...(settings.mergeBatchTriggerSessions
      ? [`starts right away at ${settings.mergeBatchTriggerSessions} sessions`]
      : []),
  ].join(", ");

/** Both places that set it say this. */
export const mergeQueueModelHelp =
  "Runs the sessions that Cake starts when a merge check fails. If it is unavailable, the queue stops.";
