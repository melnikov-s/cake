import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import type { TutorMindMapInput } from "../../../src/contracts/tutor/tutor-mind-map";
import { makeTutorMindMapStorage } from "../../../src/services/tutor/mind-map-storage";

const topicId = "00000000-0000-4000-8000-000000000001";
const bookId = "00000000-0000-4000-8000-000000000002";
const chapterId = "00000000-0000-4000-8000-000000000003";
const secondChapterId = "00000000-0000-4000-8000-000000000004";
const skillId = "00000000-0000-4000-8000-000000000005";

const input: TutorMindMapInput = {
  itemId: topicId,
  nodes: [
    { id: "vectors", label: "Vectors", summary: "Add and scale vectors.", level: 4, skillId },
    { id: "span", label: "Span", summary: "Reach vectors by linear combination.", level: 1 },
  ],
  edges: [{ from: "vectors", to: "span" }],
};
const topic = { itemId: topicId, skills: [{ id: skillId }] };
const book = {
  itemId: bookId,
  chapterId,
  skills: [{ id: skillId }],
  book: { pageCount: 12, pageOneOffset: 5 },
};

it("upserts one graph per topic or book chapter and restores independently after reopening SQLite", () => {
  const root = mkdtempSync(join(tmpdir(), "cake-tutor-map-"));
  const path = join(root, "learning.sqlite");
  let now = 123;
  try {
    {
      using db = new DatabaseSync(path);
      const maps = makeTutorMindMapStorage(db, () => now++);
      expect(maps.read(topic)).toBeNull();
      maps.set(input, topic);
      const chapter = maps.set({ ...input, itemId: bookId, chapterId }, book);
      expect(chapter.updatedAt).toBe(124);
      maps.set(
        { ...input, itemId: bookId, chapterId: secondChapterId, edges: [] },
        { ...book, chapterId: secondChapterId },
      );
      maps.set({ ...input, edges: [] }, topic);
    }
    {
      using db = new DatabaseSync(path);
      const maps = makeTutorMindMapStorage(db);
      expect(maps.read(topic)).toEqual({ ...input, edges: [], updatedAt: 126 });
      expect(maps.read(book)).toEqual({ ...input, itemId: bookId, chapterId, updatedAt: 124 });
      expect(maps.read({ itemId: bookId })).toBeNull();
      expect(maps.read({ itemId: bookId, chapterId: secondChapterId })?.edges).toEqual([]);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

it("rejects invalid graphs and out-of-scope writes without replacing the saved graph", () => {
  using db = new DatabaseSync(":memory:");
  const maps = makeTutorMindMapStorage(db);
  const initial = maps.set(input, topic);

  expect(() => maps.set(input, null)).toThrow(/active Tutor/);
  expect(() => maps.set({ ...input, chapterId: secondChapterId }, book)).toThrow(/active Tutor/);
  expect(() => maps.set(input, { ...topic, skills: [] })).toThrow(/linked skill/);
  expect(() => maps.set({ ...input, nodes: [input.nodes[0]!, input.nodes[0]!] }, topic)).toThrow(
    /Concept IDs must be unique/,
  );
  expect(() => maps.set({ ...input, edges: [{ from: "vectors", to: "missing" }] }, topic)).toThrow(
    /reference two map concepts/,
  );
  expect(() => maps.set({ ...input, edges: [{ from: "vectors", to: "vectors" }] }, topic)).toThrow(
    /cannot connect to itself/,
  );
  expect(() =>
    maps.set({ ...input, edges: [...input.edges, { from: "span", to: "vectors" }] }, topic),
  ).toThrow(/cannot form a cycle/);
  expect(() =>
    maps.set(
      {
        ...input,
        edges: [
          { from: "vectors", to: "span", relation: "related" },
          { from: "span", to: "vectors", relation: "related" },
        ],
      },
      topic,
    ),
  ).toThrow(/connections must be unique/);
  expect(() => maps.set({ ...input, nodes: [{ ...input.nodes[0]!, level: 6 }] }, topic)).toThrow();
  expect(maps.read(topic)).toEqual(initial);
});

it("retains legacy map concepts but does not infer a destination from a printed-only range", () => {
  using db = new DatabaseSync(":memory:");
  const maps = makeTutorMindMapStorage(db);
  const legacy = { ...input, itemId: bookId, chapterId, updatedAt: 100 };
  db.prepare("INSERT INTO tutor_mind_maps VALUES (?, ?, ?)").run(
    bookId,
    chapterId,
    JSON.stringify({
      ...legacy,
      nodes: [{ ...input.nodes[0], pages: "3–5" }, input.nodes[1]],
    }),
  );
  expect(maps.read(book)).toEqual(legacy);
  expect(maps.read({ ...book, book: { ...book.book, pageOneOffset: 3 } })).toEqual(legacy);
});

it("accepts book printed ranges through the final offset-adjusted page and rejects invalid citations", () => {
  using db = new DatabaseSync(":memory:");
  const maps = makeTutorMindMapStorage(db);
  const cited = {
    ...input,
    itemId: bookId,
    chapterId,
    nodes: [{ ...input.nodes[0]!, pages: "pp. 7–8" }],
    edges: [],
  };
  expect(maps.set(cited, book).nodes[0]?.source).toEqual({
    start: 11,
    startLabel: "7",
    label: "pp. 7–8",
  });
  for (const pages of ["8–9", "5–3", "0", "about seven"]) {
    const nodes = [{ ...cited.nodes[0]!, pages }];
    expect(() => maps.set({ ...cited, nodes }, book)).toThrow(/valid printed page/);
  }
  expect(() => maps.set({ ...input, nodes: cited.nodes, edges: [] }, topic)).toThrow(
    /valid printed page/,
  );
});
