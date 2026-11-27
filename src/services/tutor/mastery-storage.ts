import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { TutorItemId, TutorLevel, TutorSkill, TutorTitle } from "../../contracts/tutor/tutor-state";
import type { CheckpointStorageOptions } from "./checkpoint-storage";
import type { DiagnosticPlacement, SkillUpdate } from "./topic-storage";

const readSkills = Schema.decodeUnknownSync(Schema.Array(TutorSkill));
const readFocus = Schema.decodeUnknownSync(Schema.NullOr(TutorItemId));
const readSkill = Schema.decodeUnknownSync(
  Schema.Struct({
    ...TutorSkill.fields,
    checks: Schema.Int,
    recall: Schema.Literals([0, 1]),
    last_check_entry: Schema.NullOr(Schema.String),
  }),
);
const placementTitle = Schema.decodeUnknownSync(TutorTitle);
const masteryLevel = Schema.decodeUnknownSync(TutorLevel);
const DAY = 24 * 60 * 60 * 1000;

export interface ChapterMastery {
  readonly diagnosticComplete: boolean;
  readonly focusSkillId: string | null;
  readonly skills: readonly TutorSkill[];
}

interface SkillChanges {
  readonly focusSkillId?: string;
  readonly updates?: readonly SkillUpdate[];
}

interface Evidence {
  readonly kind: "chat" | "checkpoint";
  readonly id: string;
  readonly check: NonNullable<SkillUpdate["check"]>;
}

/** Borrows the learning connection after the topic and book tables have been created. */
export function openTutorMasteryStorage(db: DatabaseSync, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_chapter_mastery (
      chapter_id TEXT PRIMARY KEY REFERENCES tutor_chapters(id),
      diagnostic_at INTEGER NOT NULL, focus_skill_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tutor_chapter_skills (
      id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES tutor_chapter_mastery(chapter_id),
      position INTEGER NOT NULL, title TEXT NOT NULL, level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 5),
      misconception TEXT NOT NULL, review_at INTEGER, checks INTEGER NOT NULL DEFAULT 0,
      recall INTEGER NOT NULL DEFAULT 0, UNIQUE(chapter_id, position)
    );
    CREATE TABLE IF NOT EXISTS tutor_skill_evidence (
      skill_id TEXT NOT NULL, kind TEXT NOT NULL, evidence_id TEXT NOT NULL,
      PRIMARY KEY (skill_id, kind, evidence_id)
    );
  `);

  const chapter = db.prepare(`
    SELECT m.focus_skill_id FROM tutor_chapters c
    LEFT JOIN tutor_chapter_mastery m ON m.chapter_id = c.id
    WHERE c.book_id = ? AND c.id = ?
  `);
  const activeChapter = db.prepare(`
    SELECT 1 FROM tutor_active_book a JOIN tutor_book_cursor b ON b.book_id = a.book_id
    JOIN tutor_sections s ON s.id = b.section_id
    JOIN tutor_chapters c ON c.id = s.chapter_id AND c.book_id = a.book_id
    WHERE a.singleton = 1 AND a.book_id = ? AND c.id = ?
  `);
  const topic = db.prepare("SELECT 1 FROM tutor_items WHERE id = ? AND kind = 'topic'");
  const activeTopic = db.prepare(
    "SELECT 1 FROM tutor_active_state WHERE singleton = 1 AND item_id = ?",
  );
  const startChapter = db.prepare("INSERT INTO tutor_chapter_mastery VALUES (?, ?, ?)");
  const insertChapterSkill = db.prepare(`
    INSERT INTO tutor_chapter_skills
      (id, chapter_id, position, title, level, misconception, review_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const setChapterFocus = db.prepare(
    "UPDATE tutor_chapter_mastery SET focus_skill_id = ? WHERE chapter_id = ?",
  );
  // Store evidence identities, not learner text. Keep consumed checks to reject non-adjacent replay.
  const consumeEvidence = db.prepare(`
    INSERT INTO tutor_skill_evidence VALUES (?, ?, ?)
    ON CONFLICT (skill_id, kind, evidence_id) DO NOTHING
  `);
  const skillStatements = (
    table: "tutor_skills" | "tutor_chapter_skills",
    scope: "item_id" | "chapter_id",
  ) => {
    const fields = "id, title, level, misconception, review_at AS reviewAt";
    // Keep the legacy topic entry as a replay guard; all new checks live in the evidence table.
    const legacyEntry = table === "tutor_skills" ? "last_check_entry" : "NULL AS last_check_entry";
    return {
      list: db.prepare(`SELECT ${fields} FROM ${table} WHERE ${scope} = ? ORDER BY position`),
      get: db.prepare(
        `SELECT ${fields}, checks, recall, ${legacyEntry} FROM ${table} WHERE ${scope} = ? AND id = ?`,
      ),
      update: db.prepare(`
        UPDATE ${table} SET level = ?, misconception = ?, review_at = ?, checks = ?, recall = ?
        WHERE ${scope} = ? AND id = ?
      `),
    };
  };
  const chapterSkills = skillStatements("tutor_chapter_skills", "chapter_id");
  const topicSkills = skillStatements("tutor_skills", "item_id");

  const requireTransaction = () => {
    if (!db.isTransaction) throw new Error("Tutor mastery writes require a learning transaction");
  };
  const chapterMastery = (chapterId: string, focusSkillId: string | null): ChapterMastery => ({
    diagnosticComplete: focusSkillId !== null,
    focusSkillId,
    skills: readSkills(chapterSkills.list.all(chapterId)),
  });
  const readChapter = (bookId: string, chapterId: string) => {
    const row = chapter.get(bookId, chapterId);
    return row ? chapterMastery(chapterId, readFocus(row.focus_skill_id)) : null;
  };
  const requireActiveChapter = (bookId: string, chapterId: string) => {
    const row = activeChapter.get(bookId, chapterId) && chapter.get(bookId, chapterId);
    if (!row) throw new Error("That Tutor book chapter is not active");
    return readFocus(row.focus_skill_id);
  };
  const dueAt = (level: number, timestamp: number) =>
    level === 0 ? null : timestamp + DAY * 2 ** (level - 1);

  const updateSkill = (
    statements: ReturnType<typeof skillStatements>,
    scopeId: string,
    skillId: string,
    desired: number,
    evidence?: Evidence,
    misconception?: string,
  ) => {
    const row = statements.get.get(scopeId, skillId);
    if (!row) throw new Error("Skill does not belong to the Tutor mastery target");
    const previous = readSkill(row);
    let { level, reviewAt, checks, recall } = previous;
    if (
      evidence &&
      !(evidence.kind === "chat" && previous.last_check_entry === evidence.id) &&
      consumeEvidence.run(skillId, evidence.kind, evidence.id).changes !== 0
    ) {
      const timestamp = now();
      if (evidence.check === "failed_review") {
        level = Math.min(level, desired);
        checks = 0;
        recall = 0;
        reviewAt = timestamp;
      } else {
        checks += 1;
        if (evidence.check === "unprompted") recall = 1;
        if (checks >= 2 && recall && desired > level) {
          level += 1;
          checks = 0;
          recall = 0;
        }
        reviewAt = dueAt(level, timestamp);
      }
    } else if (misconception === undefined) {
      return;
    }
    statements.update.run(
      level,
      misconception ?? previous.misconception,
      reviewAt,
      checks,
      recall,
      scopeId,
      skillId,
    );
  };
  const updateChatSkills = (
    statements: ReturnType<typeof skillStatements>,
    scopeId: string,
    changes: readonly SkillUpdate[],
    learnerEntry?: string,
  ) => {
    for (const change of changes) {
      updateSkill(
        statements,
        scopeId,
        change.skillId,
        masteryLevel(change.level),
        learnerEntry && change.check
          ? { kind: "chat", id: learnerEntry, check: change.check }
          : undefined,
        change.misconception,
      );
    }
  };

  const applyCredits: CheckpointStorageOptions["applyCredits"] = (target, credits) => {
    requireTransaction();
    const { itemId, chapterId } = target;
    const isChapter = chapterId !== undefined;
    if (isChapter ? !chapter.get(itemId, chapterId) : !topic.get(itemId))
      throw new Error("Tutor mastery target not found");
    for (const credit of credits) {
      updateSkill(isChapter ? chapterSkills : topicSkills, chapterId ?? itemId, credit.skillId, 5, {
        kind: "checkpoint",
        id: credit.evidenceId,
        check: credit.recall ? "unprompted" : "prompted",
      });
    }
  };
  return {
    readChapter,
    readTopicSkills: (itemId: string) => readSkills(topicSkills.list.all(itemId)),
    recordChapterDiagnostic(
      bookId: string,
      chapterId: string,
      placements: readonly DiagnosticPlacement[],
      focusIndex: number,
    ) {
      requireTransaction();
      if (requireActiveChapter(bookId, chapterId) !== null)
        throw new Error("Diagnostic already recorded");
      if (
        !placements.length ||
        placements.length > 10 ||
        !Number.isInteger(focusIndex) ||
        !placements[focusIndex]
      )
        throw new Error("Provide 1–10 placements and a valid starting focus");
      const timestamp = now();
      const skills = placements.map((placement) => ({
        id: randomUUID(),
        title: placementTitle(placement.title.trim()),
        level: masteryLevel(placement.level),
        misconception: placement.rationale,
      }));
      const focusSkillId = skills[focusIndex]?.id;
      if (!focusSkillId) throw new Error("Invalid starting focus");
      startChapter.run(chapterId, timestamp, focusSkillId);
      skills.forEach((skill, position) => {
        insertChapterSkill.run(
          skill.id,
          chapterId,
          position,
          skill.title,
          skill.level,
          skill.misconception,
          dueAt(skill.level, timestamp),
        );
      });
      return chapterMastery(chapterId, focusSkillId);
    },
    updateChapterSkills(
      bookId: string,
      chapterId: string,
      input: SkillChanges,
      learnerEntry?: string,
    ) {
      requireTransaction();
      let focusSkillId = requireActiveChapter(bookId, chapterId);
      if (input.focusSkillId !== undefined) {
        if (!chapterSkills.get.get(chapterId, input.focusSkillId))
          throw new Error("Focus must be a skill in the active chapter");
        setChapterFocus.run(input.focusSkillId, chapterId);
        focusSkillId = input.focusSkillId;
      }
      updateChatSkills(chapterSkills, chapterId, input.updates ?? [], learnerEntry);
      return chapterMastery(chapterId, focusSkillId);
    },
    updateTopicSkills(itemId: string, updates: readonly SkillUpdate[], learnerEntry?: string) {
      requireTransaction();
      if (!activeTopic.get(itemId)) throw new Error("That Tutor topic is not active");
      updateChatSkills(topicSkills, itemId, updates, learnerEntry);
    },
    applyCredits,
  };
}
