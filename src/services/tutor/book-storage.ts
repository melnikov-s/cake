import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Option, Schema } from "effect";
import {
  TutorBookOutline,
  TutorItemId,
  TutorPageOneSource,
  TutorPdfPageLimit,
  type TutorPdfPageQuality,
  TutorSection,
} from "../../contracts/tutor/tutor-state";
import {
  normalizeTutorQuote,
  tutorPageLabel,
  tutorPhysicalCitation,
  tutorPhysicalPage,
} from "../../contracts/tutor/tutor-page-display";
import { PdfSourceQuality, type PlannedTutorOutline } from "./book-pipeline";
import { tutorPdfSearch, TUTOR_PDF_SEARCH_HITS } from "./pdf-document-search";
import {
  canUseTutorPdfText,
  tutorPdfPageQuality,
  TUTOR_PDF_SCAN_WARNING,
} from "./pdf-source-quality";
import { checkpointChapterSource } from "./checkpoint-source";

const BookRow = Schema.Struct({
  id: TutorItemId,
  title: TutorBookOutline.fields.title,
  pageCount: TutorBookOutline.fields.pageCount,
  pageOneOffset: TutorBookOutline.fields.pageOneOffset,
  pageOneSource: TutorPageOneSource,
  warning: TutorBookOutline.fields.warning,
  outlineSource: TutorBookOutline.fields.outlineSource,
  inverted: Schema.Int,
  activeSectionId: TutorItemId,
});
const SectionText = Schema.Struct({ ...TutorSection.fields, text: Schema.String });
const PageRow = Schema.Struct({
  physicalPage: TutorPdfPageLimit.fields.physicalPage,
  quality: PdfSourceQuality,
  text: Schema.String,
});
const optionalPageQuality = Schema.decodeUnknownOption(PdfSourceQuality);
const MAX_PAGE_TEXT_CHARACTERS = 6_000;

function upgradePdfSourceMetadata(db: DatabaseSync) {
  if (
    !db
      .prepare("PRAGMA table_info(tutor_books)")
      .all()
      .some(({ name }) => name === "page_one_source")
  )
    db.exec(
      "ALTER TABLE tutor_books ADD COLUMN page_one_source TEXT NOT NULL DEFAULT 'unconfirmed'",
    );
  if (
    db
      .prepare("PRAGMA table_info(tutor_pdf_pages)")
      .all()
      .some(({ name }) => name === "source_quality")
  )
    return;
  db.function("tutor_pdf_page_quality", { deterministic: true }, (text) =>
    Schema.is(Schema.String)(text) ? tutorPdfPageQuality(text) : "empty",
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`ALTER TABLE tutor_pdf_pages ADD COLUMN source_quality TEXT NOT NULL DEFAULT 'readable';
      UPDATE tutor_pdf_pages SET source_quality = tutor_pdf_page_quality(plain_text);`);
    db.prepare(
      "UPDATE tutor_books SET warning = ? WHERE warning LIKE '%Tutor cannot read page images.'",
    ).run(TUTOR_PDF_SCAN_WARNING);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function sectionQuality(
  section: { startPage: number; endPage: number },
  limits: ReadonlyMap<number, TutorPdfPageQuality>,
) {
  let constrained = false;
  let anyText = false;
  for (let page = section.startPage; page <= section.endPage; page++) {
    const quality = limits.get(page);
    if (quality) constrained = true;
    if (!quality || canUseTutorPdfText(quality)) anyText = true;
  }
  return !anyText ? "unreadable" : constrained ? "partial" : "readable";
}

export function bookStorage(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_books (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, sha256 TEXT NOT NULL UNIQUE,
      page_count INTEGER NOT NULL, page_one INTEGER NOT NULL, warning TEXT,
      outline_source TEXT NOT NULL, inverted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      page_one_source TEXT NOT NULL DEFAULT 'unconfirmed'
    );
    CREATE TABLE IF NOT EXISTS tutor_pdf_pages (
      book_id TEXT NOT NULL REFERENCES tutor_books(id), page_number INTEGER NOT NULL,
      plain_text TEXT NOT NULL, char_count INTEGER NOT NULL, source_quality TEXT NOT NULL,
      PRIMARY KEY(book_id, page_number)
    );
    CREATE TABLE IF NOT EXISTS tutor_chapters (
      id TEXT PRIMARY KEY, book_id TEXT NOT NULL REFERENCES tutor_books(id),
      title TEXT NOT NULL, start_page INTEGER NOT NULL, end_page INTEGER NOT NULL,
      UNIQUE(book_id, start_page)
    );
    CREATE TABLE IF NOT EXISTS tutor_sections (
      id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES tutor_chapters(id),
      position INTEGER NOT NULL, title TEXT NOT NULL, start_page INTEGER NOT NULL, end_page INTEGER NOT NULL,
      plain_text TEXT NOT NULL, token_estimate INTEGER NOT NULL, has_text INTEGER NOT NULL, UNIQUE(chapter_id, position)
    );
    CREATE TABLE IF NOT EXISTS tutor_book_cursor (
      book_id TEXT PRIMARY KEY REFERENCES tutor_books(id), section_id TEXT NOT NULL REFERENCES tutor_sections(id)
    );
    CREATE TABLE IF NOT EXISTS tutor_active_book (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), book_id TEXT NOT NULL REFERENCES tutor_books(id)
    );
  `);
  upgradePdfSourceMetadata(db);
  const fields =
    "b.id, b.title, b.page_count AS pageCount, b.page_one AS pageOneOffset, b.page_one_source AS pageOneSource, b.warning, b.outline_source AS outlineSource, b.inverted";
  const activeId = () =>
    db.prepare("SELECT book_id FROM tutor_active_book WHERE singleton = 1").get()?.book_id;
  const rowFor = (id: string) => {
    const row = db
      .prepare(
        `SELECT ${fields}, c.section_id AS activeSectionId FROM tutor_books b JOIN tutor_book_cursor c ON c.book_id = b.id WHERE b.id = ?`,
      )
      .get(id);
    return row && Schema.decodeUnknownSync(BookRow)(row);
  };
  const pagesWithLimits = db.prepare(`SELECT page_number AS physicalPage, source_quality AS quality
    FROM tutor_pdf_pages WHERE book_id = ? AND source_quality <> 'readable' ORDER BY page_number`);
  const get = (id: string) => {
    const book = rowFor(id);
    if (!book) return null;
    const limitedPages = Schema.decodeUnknownSync(Schema.Array(TutorPdfPageLimit))(
      pagesWithLimits.all(id),
    );
    const limits = new Map(
      limitedPages.map(({ physicalPage, quality }) => [physicalPage, quality]),
    );
    const sections = db.prepare(
      `SELECT id, title, start_page AS startPage, end_page AS endPage, token_estimate AS tokenEstimate FROM tutor_sections WHERE chapter_id = ? ORDER BY position`,
    );
    const chapters = db
      .prepare(
        "SELECT id, title, start_page AS startPage, end_page AS endPage FROM tutor_chapters WHERE book_id = ? ORDER BY start_page",
      )
      .all(id)
      .map((chapter) => {
        const id = Schema.decodeUnknownSync(TutorItemId)(chapter.id);
        return {
          ...chapter,
          id,
          sections: Schema.decodeUnknownSync(Schema.Array(TutorSection))(sections.all(id)).map(
            (section) => ({
              ...section,
              sourceQuality: sectionQuality(section, limits),
            }),
          ),
        };
      });
    return Schema.decodeUnknownSync(TutorBookOutline)({
      ...book,
      kind: "book",
      inverted: Boolean(book.inverted),
      limitedPages,
      chapters,
      activeChapterId: chapters.find((chapter) =>
        chapter.sections.some((section) => section.id === book.activeSectionId),
      )?.id,
    });
  };
  const activate = (id: string) => {
    if (!rowFor(id)) throw new Error("Tutor book not found");
    db.prepare("DELETE FROM tutor_active_state").run();
    db.prepare(
      "INSERT INTO tutor_active_book VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET book_id = excluded.book_id",
    ).run(id);
  };
  const selectSection = (bookId: string, chapterId: string, sectionId: string) => {
    if (activeId() !== bookId)
      throw new Error("Select that book in Library before changing sections");
    const found = db
      .prepare(
        "SELECT 1 FROM tutor_sections s JOIN tutor_chapters c ON c.id = s.chapter_id WHERE c.book_id = ? AND c.id = ? AND s.id = ?",
      )
      .get(bookId, chapterId, sectionId);
    if (!found) throw new Error("That section does not belong to this chapter and book");
    db.prepare("UPDATE tutor_book_cursor SET section_id = ? WHERE book_id = ?").run(
      sectionId,
      bookId,
    );
  };
  const pageQuality = db.prepare(
    "SELECT source_quality FROM tutor_pdf_pages WHERE book_id = ? AND page_number = ?",
  );
  const readPage = db.prepare(`SELECT page_number AS physicalPage, source_quality AS quality,
    CASE WHEN source_quality IN ('readable', 'sparse') THEN substr(plain_text, 1, ?) ELSE '' END AS text
    FROM tutor_pdf_pages WHERE book_id = ? AND page_number = ?`);
  const searchPages =
    db.prepare(`SELECT page_number AS physicalPage, plain_text AS text, source_quality AS quality
    FROM tutor_pdf_pages WHERE book_id = ? AND page_number BETWEEN ? AND ? ORDER BY page_number`);
  const requireActiveBook = (bookId: string) => {
    if (activeId() !== bookId) throw new Error("Use the active Tutor book only");
    const book = rowFor(bookId);
    if (!book) throw new Error("Tutor book not found");
    return book;
  };
  const pageIn = (page: number, count: number) =>
    Number.isInteger(page) && page >= 1 && page <= count;
  const sectionFields = `s.id, s.title, s.start_page AS startPage, s.end_page AS endPage,
    s.token_estimate AS tokenEstimate, s.plain_text AS text`;
  const checkpointChapter = db.prepare(`SELECT c.title, b.page_one AS pageOneOffset
    FROM tutor_chapters c JOIN tutor_books b ON b.id = c.book_id WHERE b.id = ? AND c.id = ?`);
  const checkpointSections = db.prepare(`SELECT id FROM tutor_sections
    WHERE chapter_id = ? AND has_text = 1 ORDER BY position`);
  const checkpointSection = db.prepare(`SELECT ${sectionFields} FROM tutor_sections s
    WHERE s.chapter_id = ? AND s.id = ?`);
  const decodeCheckpointChapter = Schema.decodeUnknownSync(
    Schema.Struct({
      title: Schema.String,
      pageOneOffset: TutorBookOutline.fields.pageOneOffset,
    }),
  );
  return {
    get,
    checkpointCitation(bookId: string, physicalPage: number) {
      const book = rowFor(bookId);
      const citation = book && tutorPhysicalCitation(book, physicalPage);
      return citation && pageQuality.get(bookId, physicalPage) ? citation : undefined;
    },
    readCheckpointChapter(bookId: string, chapterId: string) {
      const row = checkpointChapter.get(bookId, chapterId);
      if (!row) throw new Error("That chapter does not belong to this book");
      const { title, pageOneOffset } = decodeCheckpointChapter(row);
      return checkpointChapterSource({
        chapterTitle: title,
        pageOneOffset,
        sections: checkpointSections.all(chapterId),
        readSection: ({ id }) =>
          Schema.decodeUnknownSync(SectionText)(
            checkpointSection.get(chapterId, Schema.decodeUnknownSync(TutorItemId)(id)),
          ),
      });
    },
    known: (id: string) => Boolean(rowFor(id)),
    activate,
    selectSection,
    getActive() {
      const id = Option.getOrUndefined(Schema.decodeUnknownOption(TutorItemId)(activeId()));
      return id ? get(id) : null;
    },
    clear: () => db.prepare("DELETE FROM tutor_active_book").run(),
    list() {
      return db
        .prepare(`SELECT ${fields}, b.created_at FROM tutor_books b ORDER BY b.created_at, b.rowid`)
        .all()
        .map((row) => ({ ...row, kind: "book", inverted: Boolean(row.inverted) }));
    },
    findHash(sha256: string) {
      const row = db.prepare("SELECT id FROM tutor_books WHERE sha256 = ?").get(sha256);
      return row ? Schema.decodeUnknownSync(TutorItemId)(row.id) : undefined;
    },
    setPageOne(id: string, physicalPage: number) {
      const book = rowFor(id);
      if (
        !book ||
        physicalPage < 1 ||
        physicalPage > book.pageCount ||
        !Number.isInteger(physicalPage)
      )
        throw new Error("Page one must be a physical page in this PDF");
      db.prepare(
        "UPDATE tutor_books SET page_one = ?, page_one_source = 'manual' WHERE id = ?",
      ).run(physicalPage, id);
    },
    setInverted(id: string, inverted: boolean) {
      if (!rowFor(id)) throw new Error("Tutor book not found");
      db.prepare("UPDATE tutor_books SET inverted = ? WHERE id = ?").run(Number(inverted), id);
    },
    insert(
      id: string,
      hash: string,
      pages: readonly string[],
      warning: string | null,
      outline: PlannedTutorOutline,
      now: number,
    ) {
      db.prepare(
        "INSERT INTO tutor_books (id, title, sha256, page_count, page_one, warning, outline_source, created_at, page_one_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        outline.title,
        hash,
        pages.length,
        outline.pageOneOffset,
        warning,
        outline.outlineSource,
        now,
        outline.pageOneSource,
      );
      const insertPage = db.prepare(
        "INSERT INTO tutor_pdf_pages (book_id, page_number, plain_text, char_count, source_quality) VALUES (?, ?, ?, ?, ?)",
      );
      pages.forEach((text, i) => {
        const quality = outline.pageQualities[i];
        if (!quality) throw new Error("Missing PDF page quality");
        insertPage.run(id, i + 1, text, text.length, quality);
      });
      const insertChapter = db.prepare("INSERT INTO tutor_chapters VALUES (?, ?, ?, ?, ?)");
      const insertSection = db.prepare(
        "INSERT INTO tutor_sections VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      let firstSection: string | undefined;
      let firstReadable: string | undefined;
      for (const chapter of outline.chapters) {
        const chapterId = randomUUID();
        insertChapter.run(chapterId, id, chapter.title, chapter.startPage, chapter.endPage);
        chapter.sections.forEach((section, position) => {
          const sectionId = randomUUID();
          firstSection ??= sectionId;
          const readable = Boolean(section.text.replace(/^\[PDF page \d+\]/gm, "").trim());
          if (!firstReadable && section.endPage >= outline.pageOneOffset && readable)
            firstReadable = sectionId;
          insertSection.run(
            sectionId,
            chapterId,
            position,
            section.title,
            section.startPage,
            section.endPage,
            section.text,
            section.tokenEstimate,
            Number(readable),
          );
        });
      }
      if (!firstSection) throw new Error("PDF has no sections");
      db.prepare("INSERT INTO tutor_book_cursor VALUES (?, ?)").run(
        id,
        firstReadable ?? firstSection,
      );
      activate(id);
    },
    activeSection() {
      const row = db
        .prepare(`SELECT ${sectionFields}
        FROM tutor_active_book a JOIN tutor_book_cursor c ON c.book_id = a.book_id
        JOIN tutor_sections s ON s.id = c.section_id WHERE a.singleton = 1`)
        .get();
      return row ? Schema.decodeUnknownSync(SectionText)(row) : null;
    },
    resolvePdfPage(bookId: string, physicalPage: number) {
      const book = requireActiveBook(bookId);
      if (!pageIn(physicalPage, book.pageCount)) throw new Error("That page is not in this PDF");
      const quality = Option.getOrUndefined(
        optionalPageQuality(pageQuality.get(bookId, physicalPage)?.source_quality),
      );
      if (!quality) throw new Error("That page is not indexed");
      return {
        bookId,
        physicalPage,
        printedPage: tutorPageLabel(physicalPage, book.pageOneOffset),
        quality,
      };
    },
    readPdfPage(bookId: string, physicalPage: number) {
      const book = requireActiveBook(bookId);
      if (!pageIn(physicalPage, book.pageCount)) throw new Error("That page is not in this PDF");
      const row = readPage.get(MAX_PAGE_TEXT_CHARACTERS + 1, bookId, physicalPage);
      if (!row) throw new Error("That page is not indexed. Open it in the PDF viewer.");
      const { quality, text } = Schema.decodeUnknownSync(PageRow)(row);
      const excerpt = text.slice(0, MAX_PAGE_TEXT_CHARACTERS).trim();
      return {
        bookId,
        physicalPage,
        printedPage: tutorPageLabel(physicalPage, book.pageOneOffset),
        quality,
        truncated: text.length > MAX_PAGE_TEXT_CHARACTERS,
        text: excerpt ? `[PDF page ${physicalPage}]\n${excerpt}` : null,
      };
    },
    searchPdf(bookId: string, query: string, range?: { startPage: number; endPage: number }) {
      const book = requireActiveBook(bookId);
      if (!query.trim() || query.length > 120)
        throw new Error("Use a PDF search query of 1–120 characters");
      const { startPage, endPage } = range ?? { startPage: 1, endPage: book.pageCount };
      if (
        !pageIn(startPage, book.pageCount) ||
        !pageIn(endPage, book.pageCount) ||
        startPage > endPage
      )
        throw new Error("Search must use an ordered physical range in the active PDF");
      const match = tutorPdfSearch(query);
      const decode = Schema.decodeUnknownSync(PageRow);
      const hits: { physicalPage: number; printedPage: string; score: number; excerpt: string }[] =
        [];
      let skippedPages = 0;
      let sparsePages = 0;
      for (const value of searchPages.iterate(bookId, startPage, endPage)) {
        const { physicalPage, text, quality } = decode(value);
        if (!canUseTutorPdfText(quality)) {
          skippedPages++;
          continue;
        }
        if (quality === "sparse") sparsePages++;
        const hit = match(text);
        if (!hit) continue;
        const position = hits.findIndex(({ score }) => score < hit.score);
        if (position < 0 && hits.length >= TUTOR_PDF_SEARCH_HITS) continue;
        hits.splice(position < 0 ? hits.length : position, 0, {
          physicalPage,
          printedPage: tutorPageLabel(physicalPage, book.pageOneOffset),
          ...hit,
        });
        if (hits.length > TUTOR_PDF_SEARCH_HITS) hits.pop();
      }
      return { bookId, startPage, endPage, skippedPages, sparsePages, hits };
    },
    cite(bookId: string, page: { printedPage: number } | { physicalPage: number }, quote?: string) {
      if (activeId() !== bookId) throw new Error("Cite the active Tutor book only");
      const book = rowFor(bookId);
      if (!book) throw new Error("Tutor book not found");
      const physicalPage =
        "printedPage" in page
          ? tutorPhysicalPage(page.printedPage, book.pageOneOffset)
          : page.physicalPage;
      if (!Number.isInteger(physicalPage) || physicalPage < 1 || physicalPage > book.pageCount)
        throw new Error("Citation page is not in this PDF");
      const snippet = quote?.trim();
      if (snippet) {
        const extracted = db
          .prepare(
            "SELECT plain_text FROM tutor_pdf_pages WHERE book_id = ? AND page_number = ? AND source_quality IN ('readable', 'sparse')",
          )
          .get(bookId, physicalPage)?.plain_text;
        if (
          !Schema.is(Schema.String)(extracted) ||
          !normalizeTutorQuote(extracted).includes(normalizeTutorQuote(snippet))
        )
          throw new Error("That exact quote was not found on the cited page");
      }
      return {
        bookId,
        physicalPage,
        printedPage: tutorPageLabel(physicalPage, book.pageOneOffset),
        ...(snippet ? { quote: snippet } : null),
      };
    },
  };
}
