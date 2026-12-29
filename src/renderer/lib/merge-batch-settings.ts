import {
  defaultProjectSettings,
  mergeBatchSizesConflict,
  type ProjectSettings,
} from "../../contracts/application/application-data";

/** What starts a project's merge batches by themselves, as text fields. */
export const mergeBatchFields = [
  "mergeBatchMinutes",
  "mergeBatchTriggerSessions",
  "mergeBatchMinimumSessions",
] as const;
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
  mergeBatchMinimumSessions: String(settings.mergeBatchMinimumSessions),
});

/** What the fields say, with a problem for each one that cannot be saved as it is. */
export function readMergeBatchTexts(texts: MergeBatchTexts) {
  const minutes = wholeNumber(texts.mergeBatchMinutes, 0, 1_440);
  const trigger = wholeNumber(texts.mergeBatchTriggerSessions.trim() || "0", 0, 100);
  const minimum = wholeNumber(texts.mergeBatchMinimumSessions, 1, 100);
  const conflict =
    trigger !== undefined && minimum !== undefined && mergeBatchSizesConflict(trigger, minimum);
  const problems = {
    mergeBatchMinutes: minutes === undefined ? "From 0 to 1440 minutes" : undefined,
    mergeBatchTriggerSessions:
      trigger === undefined
        ? "Up to 100 sessions, or empty for off"
        : conflict
          ? `Has to be ${minimum} or more, or empty for off`
          : undefined,
    mergeBatchMinimumSessions: minimum === undefined ? "From 1 to 100 sessions" : undefined,
  };
  const values: Partial<Pick<ProjectSettings, MergeBatchField>> = {
    ...(minutes === undefined ? null : { mergeBatchMinutes: minutes }),
    // Only together do they make sense.
    ...(trigger === undefined || minimum === undefined || conflict
      ? null
      : { mergeBatchTriggerSessions: trigger, mergeBatchMinimumSessions: minimum }),
  };
  return { values, problems };
}

export const mergeBatchSizeLabels = {
  mergeBatchTriggerSessions: "Sessions that start a batch right away",
  mergeBatchMinimumSessions: "Fewest sessions in a batch",
} satisfies Partial<Record<MergeBatchField, string>>;

/** To follow the name of a project. */
export const mergeBatchSummary = (settings = defaultProjectSettings()) =>
  [
    `collects for ${settings.mergeBatchMinutes} min`,
    ...(settings.mergeBatchTriggerSessions
      ? [`starts right away at ${settings.mergeBatchTriggerSessions} sessions`]
      : []),
    ...(settings.mergeBatchMinimumSessions > 1
      ? [`waits for at least ${settings.mergeBatchMinimumSessions}`]
      : []),
  ].join(", ");
