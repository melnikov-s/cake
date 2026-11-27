import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { tutorRequestMessages } from "../../../src/services/pi-durable/durable-tutor";
import { importTutorBook, readTutorPdfChunk } from "../../../src/services/tutor/book-files";
import { extractTutorPdf, planTutorOutline } from "../../../src/services/tutor/book-pipeline";
import {
  planTutorSections,
  SECTION_BUDGET,
  tutorTokenEstimate,
} from "../../../src/services/tutor/book-sections";
import { tutorPdfPageQuality } from "../../../src/services/tutor/pdf-source-quality";
import { openTopicStorage } from "../../../src/services/tutor/topic-storage";
import { tutorPdfFixture } from "../../fixtures/tutor-pdf";

const readSignal = () => new AbortController().signal;
const pages = [
  [],
  ["Chapter 1 First", "A short front passage used by the worker during extraction."],
  ["Exact citation phrase used by the PDF text layer."],
  ["Chapter 2 Second", "PRIVATE_OTHER_SECTION sentinel is not in chapter one."],
  [
    "Last source page. Extra readable material belongs only to the second chapter of the test book.",
  ],
];
const makeBook = () =>
  tutorPdfFixture({
    title: "Bounded Tutor",
    pageOne: 2,
    pages,
    bookmarks: [
      { title: "First", page: 2 },
      { title: "Second", page: 4 },
    ],
  });

it("extracts a real PDF in a worker, deduplicates its hash, validates citations and restores the active section and page offset", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-book-"));
  const file = join(root, "source.pdf");
  const dir = join(root, "books");
  const db = join(root, "learning.sqlite");
  const bytes = makeBook();
  await writeFile(file, bytes);
  let storage = openTopicStorage(db);
  try {
    const infer = vi.fn();
    const result = await importTutorBook(storage, dir, file, readSignal(), infer);
    expect(infer).not.toHaveBeenCalled();
    const book = result.active;
    if (book?.kind !== "book") throw new Error("Book not active");
    expect(book).toMatchObject({
      title: "Bounded Tutor",
      pageCount: 5,
      pageOneOffset: 2,
      pageOneSource: "labels",
      outlineSource: "bookmarks",
      warning: null,
    });
    expect(book.chapters).toMatchObject([
      { title: "Front matter", startPage: 1, endPage: 1 },
      { title: "First", startPage: 2, endPage: 3 },
      { title: "Second", startPage: 4, endPage: 5 },
    ]);
    const [, first, second] = book.chapters;
    if (!first || !second || !second.sections[0]) throw new Error("No chapters to test");
    expect(book.activeChapterId).toBe(first.id);
    const checkpoint = storage.checkpoints.resolveSource({ itemId: book.id, chapterId: second.id });
    expect(checkpoint.chapter?.passages).toMatchObject([
      { physicalPage: 4, printedPage: 3, text: expect.stringContaining("PRIVATE_OTHER_SECTION") },
      { physicalPage: 5, printedPage: 4, text: expect.stringContaining("Last source page") },
    ]);
    expect(JSON.stringify(checkpoint)).not.toContain("Exact citation phrase");
    expect(() =>
      storage.checkpoints.resolveSource({ itemId: second.id, chapterId: second.id }),
    ).toThrow("does not belong");
    expect(storage.resolveBookPdfPage(book.id, 1)).toMatchObject({
      physicalPage: 1,
      quality: "empty",
    });
    expect(storage.searchBookPdf(book.id, "PRIVATE_OTHER_SECTION").hits).toMatchObject([
      { physicalPage: 4, printedPage: "3" },
    ]);
    expect(storage.getContext()).toMatchObject({ activeChapterId: first.id });
    expect(storage.citePage(book.id, { printedPage: 2 }, "Exact citation phrase")).toEqual({
      bookId: book.id,
      printedPage: "2",
      physicalPage: 3,
      quote: "Exact citation phrase",
    });
    expect(() => storage.citePage(book.id, { printedPage: 3 }, "Exact citation phrase")).toThrow(
      "not found",
    );
    expect(() => storage.citePage(book.id, { physicalPage: 6 })).toThrow("not in this PDF");
    const section = storage.activeBookSection();
    expect(section?.text).toContain("[PDF page 3]\nExact citation phrase");
    expect(section?.text).not.toContain("PRIVATE_OTHER_SECTION");
    const offset = 16;
    const saved = await readTutorPdfChunk(storage, dir, book.id, offset);
    expect(Buffer.from(saved.data, "base64")).toEqual(bytes.subarray(offset));
    await expect(readTutorPdfChunk(storage, dir, "../../source", 0)).rejects.toThrow("not found");

    storage.select({ _tag: "SetBookPageOne", bookId: book.id, physicalPage: 3 });
    storage.select({
      _tag: "SelectBookSection",
      bookId: book.id,
      chapterId: second.id,
      sectionId: second.sections[0].id,
    });
    const topic = storage.select({ _tag: "CreateTopic", title: "Other topic" });
    expect(storage.getContext()).toEqual(topic);
    const restored = await importTutorBook(storage, dir, file, readSignal(), infer);
    expect(restored.items).toHaveLength(2);
    expect(restored.active).toMatchObject({
      id: book.id,
      activeChapterId: second.id,
      pageOneOffset: 3,
      pageOneSource: "manual",
    });
    expect(await readdir(dir)).toEqual([book.id]);
    expect(await readFile(join(dir, book.id, "source.pdf"))).toEqual(bytes);
    storage.close();
    storage = openTopicStorage(db);
    expect(storage.getContext()).toMatchObject(restored.active!);
    expect(
      storage.citePage(book.id, { printedPage: 1 }, "Exact citation phrase").physicalPage,
    ).toBe(3);
  } finally {
    storage.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("locally warns on scans, cleans failed imports, and sends at most sampled excerpts for fallback outlines", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-scan-"));
  const path = join(root, "scan.pdf");
  const dir = join(root, "books");
  const storage = openTopicStorage(join(root, "tutor.sqlite"));
  try {
    await writeFile(path, "This is not a PDF.");
    await expect(importTutorBook(storage, dir, path, readSignal())).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
    expect(storage.read().items).toEqual([]);
    await writeFile(path, tutorPdfFixture({ pages: [[], []] }));
    await expect(extractTutorPdf(path)).resolves.toMatchObject({
      pages: ["", ""],
      warning: expect.stringMatching(/scanned/i),
    });
    const body = "No unsampled body should leave the local file.".repeat(24);
    await writeFile(
      path,
      tutorPdfFixture({ pages: Array.from({ length: 20 }, (_, i) => [`Heading ${i}`, body]) }),
    );
    const pdf = await extractTutorPdf(path);
    const infer = vi.fn(async (_instructions: string, input: string) => {
      expect(input).toContain("Heading 0");
      expect(input.length).toBeLessThan(3400);
      expect(input).not.toContain(body);
      expect(_instructions).not.toContain("pageOneOffset");
      return JSON.stringify({
        title: "Estimated",
        pageOneOffset: 4, // Uncorroborated model values cannot set printed page numbers.
        chapters: [
          { title: "A", startPage: 2 },
          { title: "B", startPage: 13 },
          { title: "Invalid", startPage: 999 },
        ],
      });
    });
    const plan = await planTutorOutline(pdf, "scan", readSignal(), infer);
    expect(infer).toHaveBeenCalledTimes(1);
    expect(plan).toMatchObject({
      outlineSource: "estimated",
      pageOneOffset: 1,
      pageOneSource: "unconfirmed",
      chapters: [
        { startPage: 1, endPage: 1 },
        { startPage: 2, endPage: 12 },
        { startPage: 13, endPage: 20 },
      ],
    });
  } finally {
    storage.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("backfills quality for an existing book without resetting its page preference", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-legacy-pdf-"));
  const path = join(root, "old.pdf");
  const dir = join(root, "books");
  const database = join(root, "tutor.sqlite");
  try {
    await writeFile(path, makeBook());
    const storage = openTopicStorage(database);
    let bookId: string;
    try {
      const book = (await importTutorBook(storage, dir, path, readSignal())).active;
      if (book?.kind !== "book") throw new Error("Expected a book");
      bookId = book.id;
      storage.select({ _tag: "SetBookPageOne", bookId, physicalPage: 3 });
    } finally {
      storage.close();
    }
    const prior = new DatabaseSync(database);
    try {
      prior.exec(`ALTER TABLE tutor_books DROP COLUMN page_one_source;
        ALTER TABLE tutor_pdf_pages DROP COLUMN source_quality;`);
    } finally {
      prior.close();
    }
    const upgraded = openTopicStorage(database);
    try {
      expect(upgraded.getContext()).toMatchObject({
        id: bookId,
        pageOneOffset: 3,
        pageOneSource: "unconfirmed",
        limitedPages: [{ physicalPage: 1, quality: "empty" }],
        chapters: [
          { sections: [{ sourceQuality: "unreadable" }] },
          expect.anything(),
          expect.anything(),
        ],
      });
      expect(upgraded.resolveBookPdfPage(bookId, 1).quality).toBe("empty");
    } finally {
      upgraded.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("corroborates a page-one reset with consecutive edge labels and rejects a lone numeral", async () => {
  const plan = async (pages: string[]) =>
    planTutorOutline(
      {
        title: null,
        pages,
        pageQualities: pages.map(tutorPdfPageQuality),
        bookmarks: [],
        pageOneOffset: null,
        warning: null,
      },
      "Unlabelled PDF",
      readSignal(),
    );
  await expect(
    plan(["Cover\n1", "Front matter", "Chapter opener\n1", "Body\n2", "Body\n3"]),
  ).resolves.toMatchObject({
    pageOneOffset: 3,
    pageOneSource: "page-text",
  });
  await expect(plan(["Cover\n1", "Front matter", "Body\n7"])).resolves.toMatchObject({
    pageOneOffset: 1,
    pageOneSource: "unconfirmed",
  });
});

it("splits a single dense page under budget without losing text or provenance", () => {
  const dense = Array.from({ length: 4000 }, (_, i) => `term-${i}-漢🙂`).join(" ");
  const chunks = planTutorSections([dense], { startPage: 1, endPage: 1 });
  expect(chunks.length).toBeGreaterThan(4);
  for (const chunk of chunks)
    expect(chunk).toMatchObject({
      startPage: 1,
      endPage: 1,
      text: expect.stringMatching(/^\[PDF page 1\]/),
    });
  expect(
    chunks.every(
      ({ text, tokenEstimate }) =>
        tokenEstimate === tutorTokenEstimate(text) && tokenEstimate <= SECTION_BUDGET,
    ),
  ).toBe(true);
  expect(chunks.map((chunk) => chunk.text.replace("[PDF page 1]\n", "")).join(" ")).toBe(dense);
});

// Provider grounding uses the committed SQLite selection, never an input history copy.
it("switches dynamic grounding without carrying foreign sections into a topic", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-context-"));
  const file = join(root, "source.pdf");
  await writeFile(file, makeBook());
  const storage = openTopicStorage(join(root, "learning.sqlite"));
  try {
    const { active } = await importTutorBook(storage, join(root, "books"), file, readSignal());
    if (active?.kind !== "book") throw new Error("No book");
    const [, , chapter] = active.chapters;
    if (!chapter?.sections[0]) throw new Error("No second lesson");
    const project = tutorRequestMessages(storage);
    const prompt = () => JSON.stringify(project([]));
    expect(prompt()).toContain("Exact citation phrase");
    expect(prompt()).not.toContain("PRIVATE_OTHER_SECTION");
    storage.select({
      _tag: "SelectBookSection",
      bookId: active.id,
      chapterId: chapter.id,
      sectionId: chapter.sections[0].id,
    });
    expect(prompt()).toContain("PRIVATE_OTHER_SECTION");
    expect(prompt()).not.toContain("Exact citation phrase");
    storage.select({ _tag: "CreateTopic", title: "A new topic" });
    const topic = prompt();
    expect(topic).toContain("A new topic");
    expect(topic).not.toContain("PDF page");
  } finally {
    storage.close();
    await rm(root, { recursive: true, force: true });
  }
});
