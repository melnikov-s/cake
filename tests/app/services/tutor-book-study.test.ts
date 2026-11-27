import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  nextTutorBookSection,
  suggestedTutorBookSection,
} from "../../../src/contracts/tutor/tutor-book-progress";
import { tutorRequestMessages } from "../../../src/services/pi-durable/durable-tutor";
import { planTutorSections } from "../../../src/services/tutor/book-sections";
import { openTopicStorage, type TopicStorage } from "../../../src/services/tutor/topic-storage";

const pages = [
  "1.1 Unit fractions\nEach fraction represents a quantity relative to a whole.",
  "2.1 Equivalent values\nMultiplying both terms by the same factor preserves the value.",
];
const chapters = [
  { title: "Foundations", startPage: 1, endPage: 1 },
  { title: "Equivalence", startPage: 2, endPage: 2 },
];
function addBook(learning: TopicStorage, title: string) {
  const id = randomUUID();
  learning.insertBook(id, id, pages, null, {
    title,
    outlineSource: "bookmarks",
    pageOneOffset: 1,
    pageOneSource: "unconfirmed",
    pageQualities: pages.map(() => "readable"),
    chapters: chapters.map((chapter) => ({
      ...chapter,
      sections: planTutorSections(pages, chapter),
    })),
  });
  return activeBook(learning);
}

function activeBook(learning: TopicStorage) {
  const book = learning.getContext();
  if (book?.kind !== "book") throw new Error("Expected active book");
  return book;
}

it("retains independent chapter mastery, due reviews, resume position and per-book difficulty without advancing on evidence", () => {
  const directory = mkdtempSync(join(tmpdir(), "cake-tutor-study-"));
  const path = join(directory, "learning.sqlite");
  let time = Date.UTC(2026, 6, 15);
  const clock = () => time;
  try {
    {
      const learning = openTopicStorage(path, clock);
      try {
        const book = addBook(learning, "Fraction reference");
        const activeChapterId = book.activeChapterId;
        const next = nextTutorBookSection(book);
        expect(next?.section.title).toBe("2.1 Equivalent values");
        expect(suggestedTutorBookSection(book)).toBeUndefined();
        const mastery = learning.recordChapterDiagnostic(
          book.id,
          activeChapterId,
          [{ title: "Model a unit fraction", level: 3, rationale: "Needs prompts" }],
          0,
        );
        const skillId = mastery.skills[0]!.id;
        expect(suggestedTutorBookSection(activeBook(learning))).toBeUndefined();
        learning.updateChapterSkills(
          book.id,
          activeChapterId,
          {
            updates: [{ skillId, level: 4, check: "prompted" }],
            difficulty: "harder",
          },
          "learner-1",
        );
        expect(suggestedTutorBookSection(activeBook(learning))).toBeUndefined();
        for (let i = 0; i < 3; i++)
          learning.updateChapterSkills(book.id, activeChapterId, { difficulty: "harder" });
        expect(activeBook(learning)).toMatchObject({ difficulty: 2, skills: [{ level: 3 }] });
        learning.updateChapterSkills(
          book.id,
          activeChapterId,
          {
            updates: [{ skillId, level: 4, check: "unprompted" }],
            difficulty: "easier",
          },
          "learner-2",
        );
        const after = activeBook(learning);
        expect(suggestedTutorBookSection(after)).toEqual(next);
        expect(after).toMatchObject({ difficulty: 1, activeSectionId: book.activeSectionId });
        expect(
          suggestedTutorBookSection({
            ...after,
            chapters: after.chapters.map((chapter) => ({
              ...chapter,
              sections: chapter.sections.map((section) =>
                section.id === next?.section.id
                  ? { ...section, sourceQuality: "unreadable" }
                  : section,
              ),
            })),
          }),
        ).toBeUndefined();
        const request = tutorRequestMessages(learning)([])[0];
        expect(request).toMatchObject({
          role: "system",
          sections: {
            tutor_context: expect.stringContaining(
              '"nextSectionSuggested":"2.1 Equivalent values"',
            ),
          },
        });
        expect(JSON.stringify(request)).toContain("Each fraction represents a quantity");
        expect(JSON.stringify(request)).not.toContain("preserves the value");
        if (!next) throw new Error("Missing next test section");
        learning.select({
          _tag: "SelectBookSection",
          bookId: book.id,
          chapterId: next.chapterId,
          sectionId: next.section.id,
        });
        expect(activeBook(learning)).toMatchObject({
          difficulty: 1,
          activeSectionId: next.section.id,
          diagnosticComplete: false,
        });
        expect(nextTutorBookSection(activeBook(learning))).toBeUndefined();
        expect(() =>
          learning.updateChapterSkills(book.id, activeChapterId, { difficulty: "harder" }),
        ).toThrow("not active");
        expect(addBook(learning, "Second reference").difficulty).toBe(0);
      } finally {
        learning.close();
      }
    }
    time += 9 * 86_400_000;
    const reopened = openTopicStorage(path, clock);
    try {
      const earlier = reopened.read().items.find(({ title }) => title === "Fraction reference");
      if (!earlier) throw new Error("Missing retained book");
      expect(reopened.read().bookProgress).toContainEqual(
        expect.objectContaining({
          bookId: earlier.id,
          chapterTitle: "Equivalence",
          sectionTitle: "2.1 Equivalent values",
          chapters: [
            expect.objectContaining({ skills: 1, independentSkills: 1, dueSkills: 1 }),
            expect.objectContaining({ skills: 0, independentSkills: 0, dueSkills: 0 }),
          ],
        }),
      );
      reopened.select({ _tag: "SelectItem", itemId: earlier.id });
      expect(activeBook(reopened)).toMatchObject({ difficulty: 1, diagnosticComplete: false });
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
