import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage, createCanvas } from "@napi-rs/canvas";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, MemoryStorage } from "@earendil-works/pi-durable";
import type { ToolCall } from "@earendil-works/pi-durable-ai";
import { expect, it, vi } from "vitest";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  markTutorContext,
  tutorRequestMessages,
} from "../../../../src/services/pi-durable/durable-tutor";
import { tutorPdfRetrieval } from "../../../../src/services/pi-durable/durable-tutor-pdf";
import { importTutorBook, renderTutorBookPage } from "../../../../src/services/tutor/book-files";
import { openTopicStorage } from "../../../../src/services/tutor/topic-storage";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";
import { tutorPdfFixture } from "../../../fixtures/tutor-pdf";

it("sends one bounded result only on the explicit Tutor turn and renders a real diagram among readable pages", async () => {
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
    const action = (index: number, name: string, args: ToolCall["arguments"]): ToolCall => ({
      type: "toolCall" as const,
      name,
      arguments: args,
      id: `retrieval-${index}`,
    });
    const search = (index: number, bookId = book.id) =>
      action(index, "tutor_search_document", { bookId, query: "needle target" });
    const image = (index: number, physicalPage = 3) =>
      action(index, "tutor_get_pdf_page_image", { bookId: book.id, physicalPage });
    const fixture = durableModels((_request, count) => {
      const index = count - 1;
      const call = {
        0: search(0),
        2: search(2),
        3: image(3), // A second attempt in the same turn is denied.
        5: image(5, 4),
        7: image(7),
        9: image(9),
        12: search(12, foreign.id),
      }[index];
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
      const send = async (text: string) => {
        const submission = await engine.root.submit(
          { type: "input", content: durableInputText(text, [], false) },
          context,
        );
        await submission.wait(context);
      };
      await send("Continue normal teaching about needle target");
      const request = (index: number) => fixture.requests[index]?.messages ?? [];
      expect(JSON.stringify(request(1))).toContain("explicit request");
      expect(JSON.stringify(request(1))).not.toContain(testMarker);
      await send("Search the PDF for needle target");
      const searchResult = request(3).findLast(({ role }) => role === "toolResult");
      if (searchResult?.role !== "toolResult" || searchResult.content[0]?.type !== "text")
        throw new Error("Missing search result");
      const found: unknown = JSON.parse(searchResult.content[0].text);
      expect(found).toMatchObject({
        bookId: book.id,
        skippedPages: 1,
        hits: Array.from({ length: 4 }, (_, index) => ({
          physicalPage: 401 + index,
          printedPage: String(400 + index),
          excerpt: expect.stringContaining(testMarker),
        })),
      });
      expect(searchResult.content[0].text.length).toBeLessThan(1500);
      expect(JSON.stringify(request(4))).toContain("Only one PDF retrieval");
      await send("Inspect PDF page 3");
      expect(JSON.stringify(request(6))).toContain("single PDF page");
      expect(JSON.stringify(request(6))).not.toContain(testMarker);
      vision = false;
      await send("Inspect page 2"); // Printed 2 resolves to physical 3.
      expect(JSON.stringify(request(8))).toContain("vision-capable model");
      vision = true;
      await send("Inspect page 2");
      const result = request(10).findLast(({ role }) => role === "toolResult");
      const rendered =
        result?.role === "toolResult"
          ? result.content.find(({ type }) => type === "image")
          : undefined;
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
      await send("Next question, please");
      expect(JSON.stringify(request(11))).not.toContain(rendered.data);
      expect(JSON.stringify(request(11))).not.toContain(testMarker);
      await send("Search the PDF for needle target");
      expect(JSON.stringify(request(13))).toContain("active Tutor book only");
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
