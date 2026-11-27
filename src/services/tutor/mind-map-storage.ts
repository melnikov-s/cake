import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { TutorPage } from "../../contracts/tutor/tutor-citation";
import {
  type TutorMindMap,
  TutorMindMapInput,
  TutorMindMapInputNode,
  tutorMindMapPageRange,
  type TutorMindMapScope,
} from "../../contracts/tutor/tutor-mind-map";
import { tutorMindMapRanks } from "../../contracts/tutor/tutor-mind-map-topology";
import { tutorPageLabel, tutorPhysicalPage } from "../../contracts/tutor/tutor-page-display";

export interface TutorMindMapContext extends TutorMindMapScope {
  readonly skills: readonly { readonly id: string }[];
  readonly book?: { readonly pageCount: number; readonly pageOneOffset: number };
}

const StoredMap = Schema.Struct({
  ...TutorMindMapInput.fields,
  nodes: Schema.Array(
    Schema.Struct({
      ...TutorMindMapInputNode.fields,
      physicalRange: Schema.optionalKey(Schema.Struct({ start: TutorPage, end: TutorPage })),
    }),
  ),
  updatedAt: Schema.Int,
});
type StoredMap = typeof StoredMap.Type;
const decodeMap = Schema.decodeUnknownSync(Schema.fromJsonString(StoredMap));

function project(map: StoredMap, book: TutorMindMapContext["book"]): TutorMindMap {
  return {
    ...map,
    nodes: map.nodes.map(({ pages: _legacy, physicalRange, ...node }) => {
      // A printed-only legacy range does not identify a physical destination.
      if (
        !book ||
        !physicalRange ||
        physicalRange.end < physicalRange.start ||
        physicalRange.end > book.pageCount
      )
        return node;
      const { start, end } = physicalRange;
      const startLabel = tutorPageLabel(start, book.pageOneOffset);
      const endLabel = tutorPageLabel(end, book.pageOneOffset);
      return {
        ...node,
        source: {
          start,
          startLabel,
          label: start === end ? `p. ${startLabel}` : `pp. ${startLabel}–${endLabel}`,
        },
      };
    }),
  };
}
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
    read({
      itemId,
      chapterId,
      book,
    }: TutorMindMapScope & Pick<TutorMindMapContext, "book">): TutorMindMap | null {
      const row = get.get(itemId, chapterId ?? "");
      return row ? project(decodeMap(row.graph_json), book) : null;
    },
    set(untrusted: TutorMindMapInput, active: TutorMindMapContext | null): TutorMindMap {
      const input = decodeInput(untrusted);
      if (!active || input.itemId !== active.itemId || input.chapterId !== active.chapterId)
        throw new Error("Set the Mind Map for the active Tutor topic or book chapter");
      if (Boolean(active.book) !== Boolean(active.chapterId))
        throw new Error("Select a book chapter before generating its Mind Map");

      tutorMindMapRanks(input);
      const skillIds = new Set(active.skills.map((skill) => skill.id));
      const nodes = input.nodes.map(({ pages, ...node }) => {
        if (!node.label.trim() || !node.summary.trim())
          throw new Error("Concepts need a label and summary");
        if (node.skillId && !skillIds.has(node.skillId))
          throw new Error("A linked skill must belong to the active learning context");
        if (pages === undefined) return node;
        const range = tutorMindMapPageRange(pages);
        const book = active.book;
        const start = range && book && tutorPhysicalPage(range.start, book.pageOneOffset);
        const end = range && book && tutorPhysicalPage(range.end, book.pageOneOffset);
        if (start === undefined || end === undefined || !book || start < 1 || end > book.pageCount)
          throw new Error(
            "Concept citations must name a valid printed page or range in the active book",
          );
        return { ...node, physicalRange: { start, end } };
      });

      const map: StoredMap = { ...input, nodes, updatedAt: now() };
      upsert.run(input.itemId, input.chapterId ?? "", JSON.stringify(map));
      return project(map, active.book);
    },
  };
}
