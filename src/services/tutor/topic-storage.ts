import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { Schema } from "effect";
import {
  TutorItemId,
  TutorState,
  TutorTopic,
  type TutorSelection,
} from "../../contracts/tutor/tutor-state";

import { bookStorage } from "./book-storage";

const persistedEvidence = Schema.Struct({
  checks: Schema.Int,
  recall: Schema.Literals([0, 1]),
  last_check_entry: Schema.NullOr(Schema.String),
});

const DAY = 24 * 60 * 60 * 1000;
const reviewDelay = [0, 1, 2, 4, 8, 16];
const level = (value: number) => {
  if (!Number.isInteger(value) || value < 0 || value > 5)
    throw new Error("Mastery must be between 0 and 5");
  return value;
};
const title = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160) throw new Error("Enter a title up to 160 characters");
  return trimmed;
};

export type DiagnosticPlacement = { title: string; level: number; rationale: string };
export type SkillUpdate = {
  skillId: string;
  level: number;
  check?: "prompted" | "unprompted" | "failed_review";
  misconception?: string;
};

/** Learning data only. The adjacent Pi Durable DB is the sole transcript owner. */
export function openTopicStorage(path: string, now = Date.now) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_items (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind = 'topic'), title TEXT NOT NULL,
      diagnostic_at INTEGER, focus_skill_id TEXT,
      difficulty INTEGER NOT NULL DEFAULT 0 CHECK(difficulty BETWEEN -2 AND 2), created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tutor_skills (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES tutor_items(id), position INTEGER NOT NULL,
      title TEXT NOT NULL, level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 5),
      misconception TEXT NOT NULL, review_at INTEGER, checks INTEGER NOT NULL DEFAULT 0,
      recall INTEGER NOT NULL DEFAULT 0, last_check_entry TEXT
    );
    CREATE INDEX IF NOT EXISTS tutor_skills_item ON tutor_skills(item_id, position);
    CREATE TABLE IF NOT EXISTS tutor_active_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), item_id TEXT NOT NULL REFERENCES tutor_items(id)
    );
  `);
  const books = bookStorage(db);
  const listeners = new Set<(value: TutorState) => void>();
  const activeItem = db.prepare("SELECT item_id FROM tutor_active_state WHERE singleton = 1");
  const itemFields = "id, kind, title, diagnostic_at IS NOT NULL AS diagnosticComplete";
  const list = db.prepare(`SELECT ${itemFields} FROM tutor_items ORDER BY created_at, rowid`);
  const item = db.prepare(
    `SELECT ${itemFields}, focus_skill_id AS focusSkillId, difficulty FROM tutor_items WHERE id = ?`,
  );
  const skills = db.prepare(
    "SELECT id, title, level, misconception, review_at AS reviewAt FROM tutor_skills WHERE item_id = ? ORDER BY position",
  );
  const diagnosticBoolean = (row: Record<string, SQLOutputValue>) => ({
    ...row,
    diagnosticComplete: row.diagnosticComplete === 1,
  });
  const getActive = () => {
    const selection = activeItem.get();
    if (!selection) return null;
    const id = Schema.decodeUnknownSync(TutorItemId)(selection.item_id);
    const row = item.get(id);
    return row
      ? Schema.decodeUnknownSync(TutorTopic)({ ...diagnosticBoolean(row), skills: skills.all(id) })
      : null;
  };
  const getContext = () => books.getActive() ?? getActive();
  const read = () =>
    Schema.decodeUnknownSync(TutorState)({
      items: [...list.all().map(diagnosticBoolean), ...books.list()],
      active: getContext(),
    });
  const mutate = <T>(operation: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    let value: T;
    try {
      value = operation();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (listeners.size) {
      const state = read();
      for (const notify of listeners) notify(state);
    }
    return value;
  };
  const requireActive = (id: string) => {
    const active = getActive();
    if (!active || active.id !== id) throw new Error("That Tutor item is not active");
    return active;
  };
  const activeAfter = () => {
    const active = getActive();
    if (!active) throw new Error("Select a Tutor topic first");
    return active;
  };
  const dueAt = (value: number) => (value === 0 ? null : now() + DAY * (reviewDelay[value] ?? 1));

  return {
    close: () => db.close(),
    read,
    getActive,
    getContext,
    activeBookSection: books.activeSection,
    readBookChapter: books.readChapter,
    readBookSection: books.readSection,
    citePage: books.cite,
    hasBook: books.known,
    findBookHash: books.findHash,
    insertBook: (
      ...args: Parameters<typeof books.insert> extends [...infer Input, number] ? Input : never
    ) => mutate(() => books.insert(...args, now())),
    subscribe(notify: (value: TutorState) => void) {
      notify(read());
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    select(selection: TutorSelection) {
      return mutate(() => {
        switch (selection._tag) {
          case "SetBookPageOne":
            books.setPageOne(selection.bookId, selection.physicalPage);
            return getContext();
          case "SetBookInverted":
            books.setInverted(selection.bookId, selection.inverted);
            return getContext();
          case "SelectBookSection":
            books.selectSection(selection.bookId, selection.chapterId, selection.sectionId);
            return getContext();
          case "SelectItem":
            if (books.known(selection.itemId)) {
              books.activate(selection.itemId);
              return getContext();
            }
        }
        books.clear();
        const id = selection._tag === "CreateTopic" ? randomUUID() : selection.itemId;
        if (selection._tag === "CreateTopic") {
          db.prepare(
            "INSERT INTO tutor_items (id, kind, title, created_at) VALUES (?, 'topic', ?, ?)",
          ).run(id, title(selection.title), now());
        } else if (!item.get(id)) throw new Error("Tutor item not found");
        db.prepare(
          "INSERT INTO tutor_active_state VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET item_id = excluded.item_id",
        ).run(id);
        return activeAfter();
      });
    },
    recordDiagnostic(id: string, placements: readonly DiagnosticPlacement[], focusIndex: number) {
      return mutate(() => {
        if (requireActive(id).diagnosticComplete) throw new Error("Diagnostic already recorded");
        if (!placements.length || placements.length > 10 || !placements[focusIndex])
          throw new Error("Provide 1–10 placements and a valid starting focus");
        const insert = db.prepare(
          "INSERT INTO tutor_skills (id, item_id, position, title, level, misconception, review_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        const ids = placements.map((placement, index) => {
          const skillId = randomUUID();
          const mastery = level(placement.level);
          insert.run(
            skillId,
            id,
            index,
            title(placement.title),
            mastery,
            placement.rationale,
            dueAt(mastery),
          );
          return skillId;
        });
        db.prepare("UPDATE tutor_items SET diagnostic_at = ?, focus_skill_id = ? WHERE id = ?").run(
          now(),
          ids[focusIndex] ?? null,
          id,
        );
        return activeAfter();
      });
    },
    updateSkills(
      id: string,
      input: {
        updates?: readonly SkillUpdate[];
        focusSkillId?: string;
        difficulty?: "harder" | "easier";
      },
      learnerEntry?: string,
    ) {
      return mutate(() => {
        const current = requireActive(id);
        if (input.difficulty)
          db.prepare(
            "UPDATE tutor_items SET difficulty = max(-2, min(2, difficulty + ?)) WHERE id = ?",
          ).run(input.difficulty === "harder" ? 1 : -1, id);
        if (input.focusSkillId) {
          if (!current.skills.some((skill) => skill.id === input.focusSkillId))
            throw new Error("Focus must be a skill in the active topic");
          db.prepare("UPDATE tutor_items SET focus_skill_id = ? WHERE id = ?").run(
            input.focusSkillId,
            id,
          );
        }
        const get = db.prepare(
          "SELECT checks, recall, last_check_entry FROM tutor_skills WHERE item_id = ? AND id = ?",
        );
        const update = db.prepare(
          "UPDATE tutor_skills SET level = ?, misconception = ?, review_at = ?, checks = ?, recall = ?, last_check_entry = ? WHERE id = ?",
        );
        for (const change of input.updates ?? []) {
          const previous = current.skills.find((skill) => skill.id === change.skillId);
          const row = get.get(id, change.skillId);
          if (!previous || !row) throw new Error("Skill does not belong to the active topic");
          const desired = level(change.level);
          const evidence = Schema.decodeUnknownSync(persistedEvidence)(row);
          let checks = evidence.checks;
          let recall = evidence.recall === 1;
          let actual = previous.level;
          let reviewAt = previous.reviewAt;
          let last = evidence.last_check_entry;
          if (learnerEntry && change.check && last !== learnerEntry) {
            last = learnerEntry;
            if (change.check === "failed_review") {
              actual = Math.min(previous.level, desired);
              checks = 0;
              recall = false;
              reviewAt = now();
            } else {
              checks += 1;
              recall ||= change.check === "unprompted";
              reviewAt = dueAt(actual);
              if (checks >= 2 && recall && desired > actual) {
                actual += 1;
                checks = 0;
                recall = false;
                reviewAt = dueAt(actual);
              }
            }
          }
          update.run(
            actual,
            change.misconception ?? previous.misconception,
            reviewAt,
            checks,
            Number(recall),
            last,
            change.skillId,
          );
        }
        return activeAfter();
      });
    },
  };
}

export type TopicStorage = ReturnType<typeof openTopicStorage>;
