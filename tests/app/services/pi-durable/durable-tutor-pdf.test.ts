import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage, createCanvas } from "@napi-rs/canvas";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, MemoryStorage } from "@earendil-works/pi-durable";
import type { ToolCall } from "@earendil-works/pi-durable-ai";
import { expect, it, vi } from "vitest";
import { encodeTutorCheckpointTurn } from "../../../../src/contracts/tutor/tutor-checkpoint";
import type { TutorPdfView } from "../../../../src/contracts/tutor/tutor-pdf-view";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  markTutorContext,
  tutorRequestMessages,
} from "../../../../src/services/pi-durable/durable-tutor";
import { tutorPdfRetrieval } from "../../../../src/services/pi-durable/durable-tutor-pdf";
import { importTutorBook, renderTutorBookPage } from "../../../../src/services/tutor/book-files";
import { planTutorSections } from "../../../../src/services/tutor/book-sections";
import { openTopicStorage } from "../../../../src/services/tutor/topic-storage";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";
import { tutorPdfFixture } from "../../../fixtures/tutor-pdf";

it("reads a pinned viewer page, follows up across the active book, and keeps PDF evidence out of history", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-retrieval-"));
  const learning = openTopicStorage(join(root, "learning.sqlite"));
  const directory = join(root, "books");
  const signal = new AbortController().signal;
  const context = BACKGROUND_CONTEXT;
  const testMarker = "ONLY_FROM_REQUESTED_EXCERPT";
  try {
    const foreignPath = join(root, "foreign.pdf");
    await writeFile(
      foreignPath,
      tutorPdfFixture({
        title: "Foreign book",
        pages: [["FOREIGN_BOOK_ONLY needle target must never reach this Tutor turn."]],
      }),
    );
    const foreign = (await importTutorBook(learning, directory, foreignPath, signal)).active;
    if (foreign?.kind !== "book") throw new Error("Expected a second book");
    const path = join(root, "textbook.pdf");
    const pages = Array.from({ length: 420 }, (_, page) =>
      page === 2
        ? []
        : Array.from({ length: 26 }, (_, line) =>
            page >= 400 && line === 3
              ? `${testMarker} needle target: the answer is bounded by the figure and this passage.`
              : `Page ${page + 1}, example ${line + 1}. Readable text and worked examples of separation and scaling.`,
          ),
    );
    await writeFile(
      path,
      tutorPdfFixture({
        pages,
        title: "Large Study Book",
        pageOne: 2,
        diagramPages: [3],
        bookmarks: [
          { title: "First Part", page: 2 },
          { title: "Second Part", page: 301 },
        ],
      }),
    );
    const state = await importTutorBook(learning, directory, path, signal);
    const book = state.active;
    if (book?.kind !== "book") throw new Error("Expected a book");
    expect(book).toMatchObject({
      pageCount: 420,
      pageOneOffset: 2,
      pageOneSource: "labels",
      limitedPages: [{ physicalPage: 3, quality: "empty" }],
    });
    expect(
      book.chapters[1]?.sections.some(({ sourceQuality }) => sourceQuality === "partial"),
    ).toBe(true);
    expect(
      learning.searchBookPdf(book.id, "needle target", { startPage: 1, endPage: 300 }),
    ).toMatchObject({ hits: [], skippedPages: 1 });
    expect(
      learning.searchBookPdf(book.id, "needle target").hits.map(({ physicalPage }) => physicalPage),
    ).toEqual([401, 402, 403, 404]);
    expect(() =>
      learning.searchBookPdf(book.id, "needle target", { startPage: 1, endPage: 421 }),
    ).toThrow("ordered physical range");
    await expect(
      renderTutorBookPage(learning, directory, "../../not-a-book", 3, signal),
    ).rejects.toThrow("active Tutor book");
    await expect(renderTutorBookPage(learning, directory, book.id, 421, signal)).rejects.toThrow(
      "not in this PDF",
    );

    let vision = true;
    const retrieval = tutorPdfRetrieval({
      topics: learning,
      root: () => engine.root,
      directory,
      supportsImages: () => vision,
    });
    const registry = createRegistry();
    const extension = defineExtension({ name: "tutor-pdf-fixture", tools: retrieval.tools });
    registry.install(extension);
    let callSequence = 0;
    const action = (name: string, args: ToolCall["arguments"] = {}): ToolCall => ({
      type: "toolCall",
      name,
      arguments: args,
      id: `retrieval-${callSequence++}`,
    });
    const viewer = () => action("tutor_get_pdf_context");
    const read = (physicalPage: number, bookId = book.id) =>
      action("tutor_read_pdf_page", { bookId, physicalPage });
    const search = () =>
      action("tutor_search_document", { bookId: book.id, query: "needle target" });
    const image = () => action("tutor_get_pdf_page_image", { bookId: book.id, physicalPage: 3 });
    let steps: ToolCall[] = [];
    const fixture = durableModels(() => {
      const call = steps.shift();
      return call ? durableAnswer("", [call]) : durableAnswer("Fixture response");
    });
    const projectTutor = tutorRequestMessages(learning);
    const engine = await openDurableChatEngine({
      projectRequestMessages: (messages) => retrieval.projectMessages(projectTutor(messages)),
      storage: new MemoryStorage(),
      models: fixture.models,
      registry,
      agent: { model: { provider: "fixture", modelId: "fixture" }, extensions: [extension] },
      memory: { budget: () => 4_000, summarize: async () => "Fixture summary" },
      settings: { contextRetentionMs: 0 },
      onChanged: vi.fn(),
      onReport: vi.fn(),
    });
    try {
      await markTutorContext(engine.root, book);
      const send = async (text: string, pdfView: TutorPdfView, ...calls: ToolCall[]) => {
        const start = fixture.requests.length;
        steps = calls;
        const submission = await engine.root.submit(
          {
            type: "input",
            content: durableInputText(
              text,
              [],
              false,
              false,
              undefined,
              undefined,
              undefined,
              undefined,
              false,
              undefined,
              undefined,
              pdfView,
            ),
          },
          context,
        );
        await submission.wait(context);
        expect(steps).toEqual([]);
        return fixture.requests.slice(start).map(({ messages }) => messages);
      };
      const teaching = await send(
        "What is happening on this page?",
        { bookId: book.id, physicalPage: 401 },
        viewer(),
        read(401),
        search(),
        read(3),
        image(),
        read(402),
      );
      const resultAt = (turn: typeof teaching, index: number) => {
        const result = turn[index]?.findLast(({ role }) => role === "toolResult");
        if (result?.role !== "toolResult" || result.content[0]?.type !== "text")
          throw new Error(`Missing tool result at request ${index}`);
        return { result, raw: result.content[0].text };
      };
      expect(JSON.stringify(teaching[0])).not.toContain(testMarker);
      expect(JSON.parse(resultAt(teaching, 1).raw)).toMatchObject({
        activeBook: {
          bookId: book.id,
          title: "Large Study Book",
          pageCount: 420,
          pageOneOffset: 2,
        },
        viewer: { status: "visible", bookId: book.id, physicalPage: 401, printedPage: "400" },
      });
      expect(JSON.parse(resultAt(teaching, 2).raw)).toMatchObject({
        physicalPage: 401,
        printedPage: "400",
        quality: "readable",
        truncated: false,
        text: expect.stringMatching(/^\[PDF page 401\][\s\S]*ONLY_FROM_REQUESTED_EXCERPT/),
      });
      const found: unknown = JSON.parse(resultAt(teaching, 3).raw);
      expect(found).toMatchObject({
        bookId: book.id,
        skippedPages: 1,
        hits: Array.from({ length: 4 }, (_, index) => ({
          physicalPage: 401 + index,
          printedPage: String(400 + index),
          excerpt: expect.stringContaining(testMarker),
        })),
      });
      expect(resultAt(teaching, 3).raw.length).toBeLessThan(1500);
      expect(JSON.parse(resultAt(teaching, 4).raw)).toMatchObject({
        physicalPage: 3,
        quality: "empty",
        hasText: false,
        text: null,
      });
      const { result } = resultAt(teaching, 5);
      const rendered = result.content.find(({ type }) => type === "image");
      expect(
        teaching[5]?.find(
          (message) => message.role === "toolResult" && message.toolName === "tutor_read_pdf_page",
        ),
      ).toMatchObject({
        content: [{ text: expect.stringContaining(testMarker) }],
      });
      expect(resultAt(teaching, 6).raw).toContain("Up to 4 PDF source calls");
      expect(result).toMatchObject({
        role: "toolResult",
        content: [
          { type: "text", text: expect.stringContaining('"physicalPage":3') },
          { type: "image" },
        ],
      });
      if (!rendered || rendered.type !== "image") throw new Error("Missing actual page image");
      const bytes = Buffer.from(rendered.data, "base64");
      expect(bytes.byteLength).toBeLessThanOrEqual(512 * 1024);
      const bitmap = await loadImage(bytes);
      expect(Math.max(bitmap.width, bitmap.height)).toBe(1440);
      const canvas = createCanvas(bitmap.width, bitmap.height);
      const pixels = canvas.getContext("2d");
      pixels.drawImage(bitmap, 0, 0);
      const blue = pixels.getImageData(
        Math.round(bitmap.width * 0.2),
        Math.round(bitmap.height * 0.38),
        1,
        1,
      ).data;
      expect(blue[0]).toBeLessThan(80);
      expect(blue[2]).toBeGreaterThan(170);
      vision = false;
      const hidden = await send("What is this about?", null, viewer(), image(), read(402));
      expect(JSON.parse(resultAt(hidden, 1).raw)).toMatchObject({
        viewer: { status: "not_visible" },
        supportsPageImages: false,
      });
      expect(resultAt(hidden, 2).raw).toContain("vision-capable model");
      expect(resultAt(hidden, 3).raw).toContain("[PDF page 402]");
      expect(JSON.stringify(hidden[0])).not.toContain(testMarker);
      expect(JSON.stringify(hidden)).not.toContain(rendered.data);
      const foreignView = await send(
        "Can you explain this?",
        { bookId: foreign.id, physicalPage: 1 },
        viewer(),
        read(1, foreign.id),
        read(421),
      );
      expect(JSON.parse(resultAt(foreignView, 1).raw)).toMatchObject({
        viewer: { status: "different_book" },
      });
      expect(resultAt(foreignView, 2).raw).toContain("active Tutor book only");
      expect(resultAt(foreignView, 3).raw).toContain("not in this PDF");
      const assessment = await send(
        encodeTutorCheckpointTurn({
          _tag: "Start",
          target: { itemId: book.id, chapterId: book.activeChapterId },
          kind: "quiz",
        }),
        { bookId: book.id, physicalPage: 401 },
        viewer(),
        read(401),
      );
      expect(resultAt(assessment, 1).raw).toContain("unavailable on checkpoint turns");
      expect(resultAt(assessment, 2).raw).toContain("unavailable on checkpoint turns");
      expect(JSON.stringify(assessment)).not.toContain(testMarker);
      expect(JSON.stringify(fixture.requests)).not.toContain("FOREIGN_BOOK_ONLY");
      const history = JSON.stringify(
        (await engine.root.entries({}, 100, undefined, context)).items,
      );
      expect(history).not.toContain(testMarker);
      expect(history).not.toContain(rendered.data);
      expect(learning.getContext()).toMatchObject({
        id: book.id,
        activeSectionId: book.activeSectionId,
      });
    } finally {
      await engine.close();
    }
  } finally {
    learning.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

it("marks a long cached page as truncated without including adjacent pages", () => {
  const storage = openTopicStorage(":memory:");
  try {
    const bookId = randomUUID();
    const pages = [
      "One page of longer material. ".repeat(300) + "END OF FIRST PAGE",
      "SECOND PAGE",
    ];
    const chapter = { title: "Chapter", startPage: 1, endPage: 2 };
    storage.insertBook(bookId, "fixture", pages, null, {
      title: "Long page",
      outlineSource: "bookmarks",
      pageOneOffset: 1,
      pageOneSource: "unconfirmed",
      pageQualities: ["readable", "sparse"],
      chapters: [{ ...chapter, sections: planTutorSections(pages, chapter) }],
    });
    const result = storage.readBookPdfPage(bookId, 1);
    expect(result).toMatchObject({ physicalPage: 1, truncated: true });
    expect(result.text).toMatch(/^\[PDF page 1\]\nOne page/);
    expect(result.text?.length).toBeLessThanOrEqual(6_013);
    expect(result.text).not.toContain("END OF FIRST PAGE");
    expect(result.text).not.toContain("SECOND PAGE");
  } finally {
    storage.close();
  }
});
