import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tutorRequestMessages } from "../../../src/services/pi-durable/durable-tutor";
import { importTutorBook } from "../../../src/services/tutor/book-files";
import { extractTutorPdf } from "../../../src/services/tutor/book-pipeline";
import { openTopicStorage } from "../../../src/services/tutor/topic-storage";
import { tutorPdfFixture } from "../../fixtures/tutor-pdf";

const signal = () => new AbortController().signal;

it("excludes unreliable columns from teaching, chapter assessments, text search and exact quotes", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-pdf-layout-"));
  const path = join(root, "layout.pdf");
  const storage = openTopicStorage(join(root, "tutor.sqlite"));
  const left = "Unreliable left prose";
  const right = "Unreliable right code";
  const heading = "A full-width heading that extends past the column boundary in this PDF";
  const body = "Single-column prose is legitimate teaching and checkpoint evidence.";
  // Match the reference's column starts and use both near-aligned and staggered rows.
  const columns = (stagger: number) =>
    [712, 702, 692, 682].flatMap((y, i) => [
      { x: 54, y, text: `${left} ${i}. This line stays in the left column.` },
      { x: 317, y: y + stagger, text: `${right} ${i}` },
    ]);
  try {
    await writeFile(
      path,
      tutorPdfFixture({
        fontSize: 9,
        pages: [[], [], []],
        bookmarks: [
          { title: "Mixed chapter", page: 1 },
          { title: "Excluded chapter", page: 3 },
        ],
        positionedText: {
          1: [
            { x: 54, y: 750, text: heading },
            { x: 54, y: 720, text: body },
            { x: 54, y: 710, text: "This line follows the one above in the same column." },
          ],
          2: columns(1.8),
          3: columns(5),
        },
      }),
    );
    const { active: book } = await importTutorBook(storage, join(root, "books"), path, signal());
    if (book?.kind !== "book") throw new Error("Expected an imported book");
    const [mixed, excluded] = book.chapters;
    if (!mixed || !excluded?.sections[0]) throw new Error("Expected two chapters");
    expect(book.warning).toContain("unreliable text reading order");
    expect(book.limitedPages).toEqual([
      { physicalPage: 2, quality: "layout" },
      { physicalPage: 3, quality: "layout" },
    ]);
    expect(mixed.sections[0]?.sourceQuality).toBe("partial");
    expect(excluded.sections[0].sourceQuality).toBe("unreadable");
    expect(storage.readBookPdfPage(book.id, 2)).toMatchObject({ quality: "layout", text: null });
    expect(storage.searchBookPdf(book.id, left)).toMatchObject({ hits: [], skippedPages: 2 });
    expect(storage.searchBookPdf(book.id, "Single-column prose").hits).toMatchObject([
      { physicalPage: 1 },
    ]);
    expect(() => storage.citePage(book.id, { physicalPage: 2 }, left)).toThrow("not found");
    expect(storage.citePage(book.id, { physicalPage: 1 }, body).quote).toBe(body);
    const [message] = tutorRequestMessages(storage)([]);
    const teaching = message?.role === "system" ? message.sections?.tutor_context : undefined;
    expect(teaching).toContain(heading);
    expect(teaching).toContain(body);
    expect(teaching).toContain('"quality":"layout"');
    expect(teaching).not.toContain(left);
    expect(teaching).not.toContain(right);
    const source = storage.checkpoints.resolveSource({ itemId: book.id, chapterId: mixed.id });
    expect(source.chapter?.passages).toMatchObject([
      { physicalPage: 1, text: expect.stringContaining(heading) },
    ]);
    expect(() =>
      storage.checkpoints.resolveSource({ itemId: book.id, chapterId: excluded.id }),
    ).toThrow("No extracted text");
  } finally {
    storage.close();
    await rm(root, { recursive: true, force: true });
  }
});

// The reference PDF carries ACM's redistribution notice. Test against the local
// Learn Anything copy without vendoring it or making normal tests network-dependent.
const traceMonkey = process.env.TUTOR_TRACEMONKEY_PDF;
it.skipIf(!traceMonkey)(
  "rejects the interleaved text on physical page 2 of Learn Anything's TraceMonkey PDF",
  async () => {
    if (!traceMonkey)
      throw new Error(
        "Set TUTOR_TRACEMONKEY_PDF to Learn Anything's app/util/__tests__/tracemonkey.pdf",
      );
    const pdf = await extractTutorPdf(traceMonkey, signal());
    expect(pdf.pageQualities[1]).toBe("layout");
    expect(pdf.pages[1]).toBe("");
    expect(pdf.warning).toContain("unreliable text reading order");
  },
);
