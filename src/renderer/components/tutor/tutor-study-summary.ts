import type {
  TutorCheckpointSnapshot,
  TutorCheckpointTarget,
} from "../../../contracts/tutor/tutor-checkpoint";
import type { TutorBookProgress } from "../../../contracts/tutor/tutor-state";

function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function bookProgressLabel(book: TutorBookProgress) {
  const independent = book.chapters.filter(
    (chapter) => chapter.skills > 0 && chapter.skills === chapter.independentSkills,
  ).length;
  return `${independent}/${book.chapters.length} chapters at independent mastery`;
}

export function chapterProgressLabel(chapter: TutorBookProgress["chapters"][number]) {
  if (!chapter.skills) return "Diagnostic pending";
  return `${chapter.independentSkills}/${chapter.skills} skills independent`;
}

export function sourceQualityLabel(quality: "readable" | "partial" | "unreadable" | undefined) {
  if (quality === "partial") return "Limited source text";
  if (quality === "unreadable") return "No readable source text";
}

export function reviewLabel(due: number) {
  return due ? `${countLabel(due, "review")} due` : undefined;
}

export function checkpointWorkLabel(
  checkpoints: TutorCheckpointSnapshot,
  { itemId, chapterId }: TutorCheckpointTarget,
) {
  const scoped = checkpoints.filter(
    (attempt) =>
      attempt.target.itemId === itemId &&
      (chapterId === undefined || attempt.target.chapterId === chapterId),
  );
  const unfinished = scoped.filter(({ result }) => !result).length;
  const toRetry = scoped.filter(({ result }) => result && !result.passed).length;
  return [
    unfinished ? countLabel(unfinished, "unfinished assessment") : undefined,
    toRetry ? `${countLabel(toRetry, "assessment")} to retry` : undefined,
  ].filter(Boolean);
}
