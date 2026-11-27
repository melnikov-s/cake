import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type {
  QuizQuestionKey,
  TutorCheckpointTarget,
} from "../../../src/contracts/tutor/tutor-checkpoint";
import { planTutorSections } from "../../../src/services/tutor/book-sections";
import { bookStorage } from "../../../src/services/tutor/book-storage";
import { openCheckpointStorage } from "../../../src/services/tutor/checkpoint-storage";
import { openTutorMasteryStorage } from "../../../src/services/tutor/mastery-storage";
import { openTopicStorage } from "../../../src/services/tutor/topic-storage";

const DAY = 24 * 60 * 60 * 1000;
const placements = [
  { title: " Invariants ", level: 2, rationale: "Can follow examples" },
  { title: "Edge cases", level: 0, rationale: "Not yet recognized" },
];
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cake-tutor-mastery-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "learning.sqlite");
  const topics = openTopicStorage(path);
  const topic = topics.select({ _tag: "CreateTopic", title: "Topic" });
  if (topic?.kind !== "topic") throw new Error("Expected a topic");
  const [topicSkill] = topics.recordDiagnostic(topic.id, placements, 0).skills;
  if (!topicSkill) throw new Error("Expected a placed topic skill");
  topics.close();

  let timestamp = 10_000;
  const connect = () => {
    const db = new DatabaseSync(path);
    const close = () => {
      if (db.isOpen) db.close();
    };
    cleanup.push(close);
    return {
      db,
      close,
      books: bookStorage(db),
      mastery: openTutorMasteryStorage(db, () => timestamp),
    };
  };
  const { db, close, books, mastery } = connect();
  const transaction = <T>(run: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const bookId = randomUUID();
  const pages = ["Invariants are preserved.", "Edge cases at the boundary."];
  const chapters = [
    { title: "First", startPage: 1, endPage: 1 },
    { title: "Second", startPage: 2, endPage: 2 },
  ];
  books.insert(
    bookId,
    "hash",
    pages,
    null,
    {
      title: "Book",
      pageOneOffset: 1,
      pageOneSource: "unconfirmed",
      pageQualities: ["readable", "readable"],
      outlineSource: "bookmarks",
      chapters: chapters.map((chapter) => ({
        ...chapter,
        sections: planTutorSections(pages, chapter),
      })),
    },
    timestamp,
  );
  const [first, second] = books.get(bookId)?.chapters ?? [];
  if (!first?.sections[0] || !second?.sections[0])
    throw new Error("Expected two readable chapters");
  const select = (chapter: typeof first) => {
    const section = chapter.sections[0];
    if (!section) throw new Error("Expected a section");
    books.selectSection(bookId, chapter.id, section.id);
  };
  const place = (chapterId: string) =>
    transaction(() => mastery.recordChapterDiagnostic(bookId, chapterId, placements, 0));
  const onChange = vi.fn();
  const checkpoints = openCheckpointStorage(db, {
    onChange,
    applyCredits: mastery.applyCredits,
    resolveCitation: books.checkpointCitation,
    resolveSource({ itemId, chapterId }) {
      if (chapterId === undefined && itemId === topic.id)
        return { label: topic.title, skills: mastery.readTopicSkills(itemId) };
      if (chapterId === undefined) throw new Error("Expected a chapter target");
      const placed = mastery.readChapter(itemId, chapterId);
      if (!placed) throw new Error("Missing chapter source");
      return { ...books.readCheckpointChapter(itemId, chapterId), skills: placed.skills };
    },
  });
  return {
    db,
    close,
    connect,
    books,
    mastery,
    transaction,
    bookId,
    first,
    second,
    select,
    place,
    onChange,
    checkpoints,
    topic,
    topicSkill,
    setTime: (time: number) => {
      timestamp = time;
    },
  };
}

function quizInput(target: TutorCheckpointTarget, mcqSkill?: string, recallSkill?: string) {
  const withSkill = (question: QuizQuestionKey, skillId?: string) =>
    skillId === undefined ? question : { ...question, skillId };
  return {
    target,
    title: "Written checkpoint",
    passThresholdPct: 100,
    questions: [
      withSkill(
        {
          id: "choice",
          kind: "mcq",
          prompt: "Which holds?",
          rubricHint: "Choose A",
          correctOptionId: "a",
          options: [
            { id: "a", text: "A" },
            { id: "b", text: "B" },
          ],
        },
        mcqSkill,
      ),
      withSkill(
        { id: "recall", kind: "short", prompt: "Why does it hold?", rubricHint: "Explain why" },
        recallSkill,
      ),
    ],
  };
}
const answers = [
  { questionId: "choice", answer: "a" },
  { questionId: "recall", answer: "It is preserved" },
];
const grades = [
  { questionId: "choice", points: 2 as const, feedback: "Correct" },
  { questionId: "recall", points: 2 as const, feedback: "Correct reasoning" },
];

it("persists chapter placements, focus, and distinct chat evidence without sharing them between chapters", () => {
  const { mastery, transaction, bookId, first, second, place, close, connect, setTime } = fixture();
  expect(mastery.readChapter(bookId, second.id)).toEqual({
    diagnosticComplete: false,
    focusSkillId: null,
    skills: [],
  });
  expect(mastery.readChapter(randomUUID(), first.id)).toBeNull();
  expect(() => place(second.id)).toThrow("chapter is not active");
  expect(() =>
    transaction(() => mastery.recordChapterDiagnostic(bookId, first.id, placements, 10)),
  ).toThrow("valid starting focus");
  expect(mastery.readChapter(bookId, first.id)?.skills).toEqual([]);
  const [skill, other] = place(first.id).skills;
  if (!skill || !other) throw new Error("Expected placed skills");
  expect(skill).toMatchObject({ title: "Invariants", level: 2, reviewAt: 10_000 + 2 * DAY });
  expect(other.reviewAt).toBeNull();
  expect(() => place(first.id)).toThrow("already recorded");
  transaction(() => mastery.updateChapterSkills(bookId, first.id, { focusSkillId: other.id }));
  const check = (kind: "prompted" | "unprompted", entry?: string) =>
    transaction(() =>
      mastery.updateChapterSkills(
        bookId,
        first.id,
        { updates: [{ skillId: skill.id, level: 5, check: kind }] },
        entry,
      ),
    ).skills[0]?.level;
  expect(check("prompted", "turn-a")).toBe(2);
  expect(check("prompted", "turn-b")).toBe(2);
  expect(check("unprompted", "turn-a")).toBe(2);
  expect(check("unprompted")).toBe(2);
  expect(check("unprompted", "turn-c")).toBe(3);
  expect(check("unprompted", "turn-d")).toBe(3);
  close();

  const restored = connect();
  const state = restored.mastery.readChapter(bookId, first.id);
  expect(state).toMatchObject({
    diagnosticComplete: true,
    focusSkillId: other.id,
    skills: [
      { id: skill.id, level: 3 },
      { id: other.id, level: 0 },
    ],
  });
  expect(restored.mastery.readChapter(bookId, second.id)?.skills).toEqual([]);
  restored.db.exec("BEGIN IMMEDIATE");
  const nextCheck = (entry: string, check: "prompted" | "failed_review", level: number) =>
    restored.mastery.updateChapterSkills(
      bookId,
      first.id,
      { updates: [{ skillId: skill.id, check, level }] },
      entry,
    ).skills[0];
  expect(nextCheck("turn-b", "prompted", 5)?.level).toBe(3);
  expect(nextCheck("turn-e", "prompted", 5)?.level).toBe(4);
  setTime(20_000);
  expect(nextCheck("turn-f", "failed_review", 1)).toMatchObject({ level: 1, reviewAt: 20_000 });
  restored.db.exec("COMMIT");
});

it("credits a non-active chapter and topic without changing the lesson, focused skill, or peer chapter", () => {
  const {
    mastery,
    checkpoints,
    books,
    bookId,
    topic,
    topicSkill,
    first,
    second,
    select,
    place,
    transaction,
  } = fixture();
  place(first.id);
  select(second);
  const [secondSkill] = place(second.id).skills;
  if (!secondSkill) throw new Error("Expected placed chapter skill");
  select(first);
  const current = books.getActive();
  const before = mastery.readChapter(bookId, first.id);
  expect(() => transaction(() => mastery.updateChapterSkills(bookId, second.id, {}))).toThrow(
    "chapter is not active",
  );
  const target = { itemId: bookId, chapterId: second.id };
  const quiz = checkpoints.startQuiz(
    quizInput(target, secondSkill.id, secondSkill.id),
    "chapter-start",
  );
  expect(checkpoints.recordQuizResult(quiz.id, answers, grades, "Passed").result?.passed).toBe(
    true,
  );
  expect(mastery.readChapter(bookId, second.id)).toMatchObject({
    focusSkillId: secondSkill.id,
    skills: [{ level: 3 }, { level: 0 }],
  });
  const topicTarget = { itemId: topic.id };
  const topicQuiz = checkpoints.startQuiz(
    quizInput(topicTarget, topicSkill.id, topicSkill.id),
    "topic-start",
  );
  expect(checkpoints.recordQuizResult(topicQuiz.id, answers, grades, "Passed").result?.passed).toBe(
    true,
  );
  expect(mastery.readTopicSkills(topic.id)[0]?.level).toBe(3);
  expect(() => mastery.applyCredits(target, [])).toThrow("require a learning transaction");
  transaction(() =>
    mastery.applyCredits(target, [
      { skillId: secondSkill.id, evidenceId: `${quiz.id}:recall`, recall: true },
      { skillId: secondSkill.id, evidenceId: "another-prompted-check", recall: false },
      { skillId: secondSkill.id, evidenceId: `${quiz.id}:choice`, recall: false },
    ]),
  );
  expect(mastery.readChapter(bookId, second.id)?.skills[0]?.level).toBe(3);
  expect(books.getActive()).toEqual(current);
  expect(mastery.readChapter(bookId, first.id)).toEqual(before);
  select(second);
  const mixedEvidence = transaction(() =>
    mastery.updateChapterSkills(
      bookId,
      second.id,
      { updates: [{ skillId: secondSkill.id, level: 5, check: "unprompted" }] },
      "fresh-chat-check",
    ),
  );
  expect(mixedEvidence.skills[0]?.level).toBe(4);
});

it("rolls back the actual mastery writes, evidence identities, and checkpoint result together", () => {
  const { db, mastery, bookId, first, place, checkpoints, onChange } = fixture();
  const before = place(first.id);
  const [skill] = before.skills;
  if (!skill) throw new Error("Expected a placed skill");
  const quiz = checkpoints.startQuiz(
    quizInput({ itemId: bookId, chapterId: first.id }, skill.id, skill.id),
    "start",
  );
  db.exec(`CREATE TEMP TRIGGER fail_recall BEFORE UPDATE OF level ON tutor_chapter_skills
    WHEN NEW.level > OLD.level BEGIN SELECT RAISE(ABORT, 'mastery write failed'); END;`);
  expect(() => checkpoints.recordQuizResult(quiz.id, answers, grades, "First try")).toThrow(
    "mastery write failed",
  );
  expect(checkpoints.read()).toEqual([quiz]);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(mastery.readChapter(bookId, first.id)).toEqual(before);
  expect(db.prepare("SELECT * FROM tutor_skill_evidence").all()).toEqual([]);
  db.exec("DROP TRIGGER fail_recall");
  expect(checkpoints.recordQuizResult(quiz.id, answers, grades, "Retry").result?.passed).toBe(true);
  expect(mastery.readChapter(bookId, first.id)?.skills[0]?.level).toBe(3);
  expect(onChange).toHaveBeenCalledTimes(2);
});

it("can grade a chapter without placements but cannot award invented skill evidence", () => {
  const { db, mastery, bookId, first, checkpoints, transaction } = fixture();
  const target = { itemId: bookId, chapterId: first.id };
  const sectionId = first.sections[0]?.id;
  if (!sectionId) throw new Error("Expected a section");
  expect(() => checkpoints.startQuiz(quizInput(target, sectionId), "fake-skill")).toThrow(
    "Skill does not belong",
  );
  expect(() =>
    transaction(() =>
      mastery.applyCredits(target, [{ skillId: sectionId, evidenceId: "fake", recall: true }]),
    ),
  ).toThrow("Skill does not belong");
  const quiz = checkpoints.startQuiz(quizInput(target), "valid");
  expect(checkpoints.recordQuizResult(quiz.id, answers, grades, "Passed").result?.passed).toBe(
    true,
  );
  expect(mastery.readChapter(bookId, first.id)).toEqual({
    diagnosticComplete: false,
    focusSkillId: null,
    skills: [],
  });
  expect(db.prepare("SELECT * FROM tutor_skill_evidence").all()).toEqual([]);
});
