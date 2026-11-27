import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { Schema } from "effect";
import {
  TutorItemId,
  TutorState,
  TutorTopic,
  type TutorBook,
  type TutorSelection,
} from "../../contracts/tutor/tutor-state";
import type {
  TutorMindMap,
  TutorMindMapInput,
  TutorMindMapScope,
} from "../../contracts/tutor/tutor-mind-map";
import { bookStorage } from "./book-storage";
import { openCheckpointStorage, type CheckpointStorageOptions } from "./checkpoint-storage";
import { openTutorMasteryStorage } from "./mastery-storage";
import { openTutorBookStudyStorage } from "./book-study-storage";
import { makeTutorMindMapStorage } from "./mind-map-storage";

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
    CREATE TABLE IF NOT EXISTS tutor_mind_map_focus (
      item_id TEXT NOT NULL, chapter_id TEXT NOT NULL, node_id TEXT NOT NULL,
      PRIMARY KEY (item_id, chapter_id)
    );
  `);
  const books = bookStorage(db);
  const mastery = openTutorMasteryStorage(db, now);
  const bookStudy = openTutorBookStudyStorage(db, now);
  const maps = makeTutorMindMapStorage(db, now);
  const listeners = new Set<(value: TutorState) => void>();
  const activeItem = db.prepare("SELECT item_id FROM tutor_active_state WHERE singleton = 1");
  const itemFields = "id, kind, title, diagnostic_at IS NOT NULL AS diagnosticComplete";
  const list = db.prepare(`SELECT ${itemFields} FROM tutor_items ORDER BY created_at, rowid`);
  const item = db.prepare(
    `SELECT ${itemFields}, focus_skill_id AS focusSkillId, difficulty FROM tutor_items WHERE id = ?`,
  );
  const mapFocus = db.prepare(
    "SELECT node_id FROM tutor_mind_map_focus WHERE item_id = ? AND chapter_id = ?",
  );
  const setMapFocus = db.prepare(`
    INSERT INTO tutor_mind_map_focus VALUES (?, ?, ?)
    ON CONFLICT (item_id, chapter_id) DO UPDATE SET node_id = excluded.node_id
  `);
  const clearMapFocus = db.prepare(
    "DELETE FROM tutor_mind_map_focus WHERE item_id = ? AND chapter_id = ?",
  );
  const setTopicFocus = db.prepare("UPDATE tutor_items SET focus_skill_id = ? WHERE id = ?");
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
      ? Schema.decodeUnknownSync(TutorTopic)({
          ...diagnosticBoolean(row),
          skills: mastery.readTopicSkills(id),
        })
      : null;
  };
  const getContext = () => {
    const book = books.getActive();
    if (!book) return getActive();
    const chapter = mastery.readChapter(book.id, book.activeChapterId);
    if (!chapter) throw new Error("No current Tutor chapter");
    return { ...book, ...chapter, difficulty: bookStudy.readDifficulty(book.id) };
  };
  const mapContext = (
    active = getContext(),
  ): (TutorMindMapScope & { skills: TutorTopic["skills"]; book?: TutorBook }) | null => {
    if (!active) return null;
    const scope = { itemId: active.id, skills: active.skills };
    return active.kind === "book"
      ? { ...scope, chapterId: active.activeChapterId, book: active }
      : scope;
  };
  const earnedMap = (map: TutorMindMap, skills: TutorTopic["skills"]): TutorMindMap => ({
    ...map,
    nodes: map.nodes.map((node) => ({
      ...node,
      level: skills.find((skill) => skill.id === node.skillId)?.level ?? 0,
    })),
  });
  const getMap = (active = getContext()) => {
    const scope = mapContext(active);
    if (!scope) return { mindMap: null, focusedMindMapNodeId: null };
    const map = maps.read(scope);
    const nodeId = mapFocus.get(scope.itemId, scope.chapterId ?? "")?.node_id;
    return {
      mindMap: map && earnedMap(map, scope.skills),
      focusedMindMapNodeId: map?.nodes.find((node) => node.id === nodeId)?.id ?? null,
    };
  };
  const resolveSource: CheckpointStorageOptions["resolveSource"] = ({ itemId, chapterId }) => {
    if (chapterId === undefined) {
      const row = item.get(itemId);
      if (!row) throw new Error("Select a topic or an explicit book chapter for this checkpoint");
      return {
        label: title(Schema.decodeUnknownSync(Schema.String)(row.title)),
        skills: mastery.readTopicSkills(itemId).map(({ id, title }) => ({ id, title })),
      };
    }
    const placed = mastery.readChapter(itemId, chapterId);
    if (!placed) throw new Error("That chapter does not belong to this book");
    return {
      ...books.readCheckpointChapter(itemId, chapterId),
      skills: placed.skills.map(({ id, title }) => ({ id, title })),
    };
  };
  const checkpoints = openCheckpointStorage(db, {
    resolveSource,
    resolveCitation: books.checkpointCitation,
    applyCredits: mastery.applyCredits,
    onChange: () => publish(),
  });
  const read = () => {
    const active = getContext();
    return Schema.decodeUnknownSync(TutorState)({
      items: [...list.all().map(diagnosticBoolean), ...books.list()],
      bookProgress: bookStudy.readProgress(),
      active,
      ...getMap(active),
      checkpoints: checkpoints.read(),
    });
  };
  const publish = () => {
    if (!listeners.size) return;
    const state = read();
    for (const notify of listeners) notify(state);
  };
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
    publish();
    return value;
  };
  const requireActive = (id: string) => {
    const active = getContext();
    if (active?.kind !== "topic" || active.id !== id)
      throw new Error("That Tutor topic is not active");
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
    getMap,
    checkpoints,
    setMindMap(input: TutorMindMapInput) {
      return mutate(() => {
        const scope = mapContext();
        const map = maps.set(input, scope);
        const chapterId = map.chapterId ?? "";
        const focused = mapFocus.get(map.itemId, chapterId)?.node_id;
        if (focused !== undefined && !map.nodes.some((node) => node.id === focused))
          clearMapFocus.run(map.itemId, chapterId);
        return earnedMap(map, scope?.skills ?? []);
      });
    },
    activeBookSection: books.activeSection,
    citePage: books.cite,
    searchBookPdf: books.searchPdf,
    readBookPdfPage: books.readPdfPage,
    resolveBookPdfPage: books.resolvePdfPage,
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
      if (selection._tag === "UseQuizHint")
        return checkpoints.useQuizHint(selection.checkpointId, selection.questionId);
      return mutate(() => {
        switch (selection._tag) {
          case "FocusMindMapNode": {
            const active = getContext();
            const scope = mapContext(active);
            if (
              !active ||
              scope?.itemId !== selection.itemId ||
              scope.chapterId !== selection.chapterId
            )
              throw new Error("Select a concept in the active Tutor Mind Map");
            const node = maps.read(scope)?.nodes.find(({ id }) => id === selection.nodeId);
            if (!node) throw new Error("That concept is not in the active Tutor Mind Map");
            setMapFocus.run(active.id, scope.chapterId ?? "", node.id);
            if (node.skillId) {
              if (active.kind === "book")
                mastery.updateChapterSkills(active.id, active.activeChapterId, {
                  focusSkillId: node.skillId,
                });
              else setTopicFocus.run(node.skillId, active.id);
            }
            return getContext();
          }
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
    recordChapterDiagnostic(
      bookId: string,
      chapterId: string,
      placements: readonly DiagnosticPlacement[],
      focusIndex: number,
    ) {
      return mutate(() =>
        mastery.recordChapterDiagnostic(bookId, chapterId, placements, focusIndex),
      );
    },
    updateChapterSkills(
      bookId: string,
      chapterId: string,
      input: {
        updates?: readonly SkillUpdate[];
        focusSkillId?: string;
        difficulty?: "harder" | "easier";
      },
      learnerEntry?: string,
    ) {
      return mutate(() => {
        const chapter = mastery.updateChapterSkills(bookId, chapterId, input, learnerEntry);
        if (input.difficulty) bookStudy.changeDifficulty(bookId, input.difficulty);
        return { ...chapter, difficulty: bookStudy.readDifficulty(bookId) };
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
          setTopicFocus.run(input.focusSkillId, id);
        }
        mastery.updateTopicSkills(id, input.updates ?? [], learnerEntry);
        return activeAfter();
      });
    },
  };
}

export type TopicStorage = ReturnType<typeof openTopicStorage>;
