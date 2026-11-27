import type { TutorBook } from "./tutor-state";

export function nextTutorBookSection(book: TutorBook) {
  const chapterIndex = book.chapters.findIndex(({ id }) => id === book.activeChapterId);
  const chapter = book.chapters[chapterIndex];
  const sectionIndex = chapter?.sections.findIndex(({ id }) => id === book.activeSectionId) ?? -1;
  if (!chapter || sectionIndex < 0) return undefined;
  const withinChapter = chapter.sections[sectionIndex + 1];
  const nextChapter = book.chapters[chapterIndex + 1];
  if (withinChapter) return { chapterId: chapter.id, section: withinChapter };
  if (nextChapter?.sections[0])
    return { chapterId: nextChapter.id, section: nextChapter.sections[0] };
}

/** This represents mastery of placed chapter skills, never completion of unread sections. */
export function suggestedTutorBookSection(book: TutorBook) {
  if (!book.diagnosticComplete || !book.skills.length || book.skills.some(({ level }) => level < 4))
    return undefined;
  const next = nextTutorBookSection(book);
  if (next && next.section.tokenEstimate > 0 && next.section.sourceQuality !== "unreadable")
    return next;
}
