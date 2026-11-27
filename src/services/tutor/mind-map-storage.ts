import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import {
  TutorMindMap,
  TutorMindMapInput,
  tutorMindMapPageRange,
  type TutorMindMapScope,
} from "../../contracts/tutor/tutor-mind-map";
import { tutorMindMapRanks } from "../../contracts/tutor/tutor-mind-map-topology";
import { tutorPhysicalPage } from "../../contracts/tutor/tutor-page-display";

export interface TutorMindMapContext extends TutorMindMapScope {
  readonly skills: readonly { readonly id: string }[];
  readonly book?: { readonly pageCount: number; readonly pageOneOffset: number };
}

const decodeMap = Schema.decodeUnknownSync(Schema.fromJsonString(TutorMindMap));
const decodeInput = Schema.decodeUnknownSync(TutorMindMapInput, { onExcessProperty: "error" });

/** Store one graph per topic or book chapter using the existing Tutor SQLite connection. */
export function makeTutorMindMapStorage(db: DatabaseSync, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_mind_maps (
      item_id TEXT NOT NULL,
      chapter_id TEXT NOT NULL,
      graph_json TEXT NOT NULL,
      PRIMARY KEY (item_id, chapter_id)
    ) STRICT;
  `);
  const get = db.prepare(
    "SELECT graph_json FROM tutor_mind_maps WHERE item_id = ? AND chapter_id = ?",
  );
  const upsert = db.prepare(`
    INSERT INTO tutor_mind_maps (item_id, chapter_id, graph_json) VALUES (?, ?, ?)
    ON CONFLICT (item_id, chapter_id) DO UPDATE SET graph_json = excluded.graph_json
  `);

  return {
    read({ itemId, chapterId }: TutorMindMapScope): TutorMindMap | null {
      const row = get.get(itemId, chapterId ?? "");
      return row ? decodeMap(row.graph_json) : null;
    },
    set(untrusted: TutorMindMapInput, active: TutorMindMapContext | null): TutorMindMap {
      const input = decodeInput(untrusted);
      if (!active || input.itemId !== active.itemId || input.chapterId !== active.chapterId)
        throw new Error("Set the Mind Map for the active Tutor topic or book chapter");
      if (Boolean(active.book) !== Boolean(active.chapterId))
        throw new Error("Select a book chapter before generating its Mind Map");

      tutorMindMapRanks(input);
      const skillIds = new Set(active.skills.map((skill) => skill.id));
      for (const node of input.nodes) {
        if (!node.label.trim() || !node.summary.trim())
          throw new Error("Concepts need a label and summary");
        if (node.skillId && !skillIds.has(node.skillId))
          throw new Error("A linked skill must belong to the active learning context");
        if (node.pages !== undefined) {
          const range = tutorMindMapPageRange(node.pages);
          if (
            !range ||
            !active.book ||
            tutorPhysicalPage(range.start, active.book.pageOneOffset) < 1 ||
            tutorPhysicalPage(range.end, active.book.pageOneOffset) > active.book.pageCount
          )
            throw new Error(
              "Concept citations must name a valid printed page or range in the active book",
            );
        }
      }

      const map: TutorMindMap = { ...input, updatedAt: now() };
      upsert.run(input.itemId, input.chapterId ?? "", JSON.stringify(map));
      return map;
    },
  };
}
