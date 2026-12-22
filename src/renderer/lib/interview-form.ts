import type { InterviewField } from "../../contracts/interviews/interview";

export type InterviewFormValue = string | number | boolean | readonly string[];

/** The chosen options of a select that takes several, and what was typed under Other. */
export function multipleAnswer(field: InterviewField, value: InterviewFormValue | undefined) {
  const chosen = Array.isArray(value) ? value.map(String) : [];
  const options = new Set(listedOptions(field)?.map((option) => option.value));
  return {
    options: chosen.filter((item) => options.has(item)),
    other: chosen.find((item) => !options.has(item)) ?? "",
  };
}

export function listedOptions(field: InterviewField) {
  return field.options?.filter(
    (option) =>
      option.value.trim().toLowerCase() !== "other" &&
      option.label
        .trim()
        .toLowerCase()
        .replace(/(?:\.{3}|…)$/, "") !== "other",
  );
}
