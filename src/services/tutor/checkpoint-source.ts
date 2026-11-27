import type { TutorCheckpointTarget } from "../../contracts/tutor/tutor-checkpoint";

export interface CheckpointSource {
  readonly label: string;
  readonly skills: readonly { readonly id: string; readonly title: string }[];
  readonly section?: {
    readonly text: string;
    /** Printed page labels covered by this extracted chunk, not PDF indices. */
    readonly printedPages: readonly number[];
  };
}

export type ResolveCheckpointSource = (target: TutorCheckpointTarget) => CheckpointSource;

export interface CheckpointSection {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly printedPages: readonly number[];
}

/** Temporary policy: one readable section, preferring the learner's section only within the target. */
export function checkpointSectionSource(input: {
  readonly chapterTitle: string;
  readonly currentSectionId?: string;
  readonly sections: readonly CheckpointSection[];
  readonly skills: CheckpointSource["skills"];
}): CheckpointSource {
  const readable = input.sections.filter((section) => section.text.trim());
  const section = readable.find((section) => section.id === input.currentSectionId) ?? readable[0];
  if (!section) throw new Error("No extracted section text is available for this chapter");
  return {
    label: `${input.chapterTitle} · ${section.title}`,
    skills: input.skills,
    section: { text: section.text, printedPages: section.printedPages },
  };
}
