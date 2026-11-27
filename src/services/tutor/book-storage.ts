import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Option, Schema } from "effect";
import { TutorBookOutline, TutorItemId, TutorSection } from "../../contracts/tutor/tutor-state";
import {
  normalizeTutorQuote,
  tutorPageLabel,
  tutorPhysicalPage,
} from "../../contracts/tutor/tutor-page-display";
import { planTutorSections, type planTutorOutline } from "./book-pipeline";

const BookRow = Schema.Struct({
  id: TutorItemId,
  title: TutorBookOutline.fields.title,
  pageCount: TutorBookOutline.fields.pageCount,
  pageOneOffset: TutorBookOutline.fields.pageOneOffset,
  warning: TutorBookOutline.fields.warning,
  outlineSource: TutorBookOutline.fields.outlineSource,
  inverted: Schema.Int,
  activeSectionId: TutorItemId,
});
const SectionText = Schema.Struct({ ...TutorSection.fields, text: Schema.String });

export function bookStorage(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_books (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, sha256 TEXT NOT NULL UNIQUE,
      page_count INTEGER NOT NULL, page_one INTEGER NOT NULL, warning TEXT,
      outline_source TEXT NOT NULL, inverted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tutor_pdf_pages (
      book_id TEXT NOT NULL REFERENCES tutor_books(id), page_number INTEGER NOT NULL,
      plain_text TEXT NOT NULL, char_count INTEGER NOT NULL, PRIMARY KEY(book_id, page_number)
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
  const fields =
    "b.id, b.title, b.page_count AS pageCount, b.page_one AS pageOneOffset, b.warning, b.outline_source AS outlineSource, b.inverted";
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
  const get = (id: string) => {
    const book = rowFor(id);
    if (!book) return null;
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
        return { ...chapter, id, sections: sections.all(id) };
      });
    return Schema.decodeUnknownSync(TutorBookOutline)({
      ...book,
      kind: "book",
      inverted: Boolean(book.inverted),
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
  const sectionFields = `s.id, s.title, s.start_page AS startPage, s.end_page AS endPage,
    s.token_estimate AS tokenEstimate, s.plain_text AS text`;
  const sectionWithLabels = (
    row: ReturnType<ReturnType<DatabaseSync["prepare"]>["get"]>,
    offset: number,
  ) => {
    if (!row) return null;
    const section = Schema.decodeUnknownSync(SectionText)(row);
    const start = Math.max(section.startPage, offset);
    return {
      ...section,
      printedPages: Array.from(
        { length: Math.max(0, section.endPage - start + 1) },
        (_, i) => start + i - offset + 1,
      ),
    };
  };
  return {
    get,
    readChapter(bookId: string, chapterId: string) {
      const book = get(bookId);
      const chapter = book?.chapters.find((candidate) => candidate.id === chapterId);
      if (!book || !chapter) return null;
      return {
        title: book.title,
        pageOneOffset: book.pageOneOffset,
        currentSectionId: book.activeSectionId,
        chapter,
      };
    },
    readSection(bookId: string, chapterId: string, sectionId?: string) {
      const book = rowFor(bookId);
      if (!book) return null;
      const base = `SELECT ${sectionFields} FROM tutor_sections s JOIN tutor_chapters c ON c.id = s.chapter_id WHERE c.book_id = ? AND c.id = ?`;
      if (sectionId)
        return sectionWithLabels(
          db.prepare(`${base} AND s.id = ?`).get(bookId, chapterId, sectionId),
          book.pageOneOffset,
        );
      // Select one readable chunk in SQL: prefer the retained lesson, without reading the entire chapter.
      return sectionWithLabels(
        db
          .prepare(`${base} AND s.has_text = 1 ORDER BY (s.id = ?) DESC, s.position LIMIT 1`)
          .get(bookId, chapterId, book.activeSectionId),
        book.pageOneOffset,
      );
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
      db.prepare("UPDATE tutor_books SET page_one = ? WHERE id = ?").run(physicalPage, id);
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
      outline: Awaited<ReturnType<typeof planTutorOutline>>,
      now: number,
    ) {
      db.prepare(
        "INSERT INTO tutor_books (id, title, sha256, page_count, page_one, warning, outline_source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        outline.title,
        hash,
        pages.length,
        outline.pageOneOffset,
        warning,
        outline.outlineSource,
        now,
      );
      const insertPage = db.prepare("INSERT INTO tutor_pdf_pages VALUES (?, ?, ?, ?)");
      pages.forEach((text, i) => insertPage.run(id, i + 1, text, text.length));
      const insertChapter = db.prepare("INSERT INTO tutor_chapters VALUES (?, ?, ?, ?, ?)");
      const insertSection = db.prepare(
        "INSERT INTO tutor_sections VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      let firstSection: string | undefined;
      let firstReadable: string | undefined;
      for (const chapter of outline.chapters) {
        const chapterId = randomUUID();
        insertChapter.run(chapterId, id, chapter.title, chapter.startPage, chapter.endPage);
        planTutorSections(pages, chapter).forEach((section, position) => {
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
          .prepare("SELECT plain_text FROM tutor_pdf_pages WHERE book_id = ? AND page_number = ?")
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
