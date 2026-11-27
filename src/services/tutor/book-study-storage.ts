import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { TutorItemId, TutorTopic } from "../../contracts/tutor/tutor-state";

const decodeBookId = Schema.decodeUnknownSync(TutorItemId);
const decodeDifficulty = Schema.decodeUnknownSync(TutorTopic.fields.difficulty);

/** Public progress facts derived from existing cursors and earned mastery, never from chat text. */
export function openTutorBookStudyStorage(db: DatabaseSync, now: () => number) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_book_difficulty (
      book_id TEXT PRIMARY KEY REFERENCES tutor_books(id),
      offset INTEGER NOT NULL CHECK(offset BETWEEN -2 AND 2)
    );
  `);
  const selectDifficulty = db.prepare("SELECT offset FROM tutor_book_difficulty WHERE book_id = ?");
  const changeDifficulty = db.prepare(`
    INSERT INTO tutor_book_difficulty VALUES (?, ?)
    ON CONFLICT (book_id) DO UPDATE SET offset = max(-2, min(2, offset + excluded.offset))
  `);
  const resume = db.prepare(`
    SELECT b.book_id AS bookId, c.title AS chapterTitle, s.title AS sectionTitle
    FROM tutor_book_cursor b
    JOIN tutor_sections s ON s.id = b.section_id
    JOIN tutor_chapters c ON c.id = s.chapter_id AND c.book_id = b.book_id
  `);
  const progress = db.prepare(`
    SELECT c.id AS chapterId,
      count(k.id) AS skills,
      count(CASE WHEN k.level >= 4 THEN 1 END) AS independentSkills,
      count(CASE WHEN k.review_at <= ? THEN 1 END) AS dueSkills
    FROM tutor_chapters c
    LEFT JOIN tutor_chapter_skills k ON k.chapter_id = c.id
    WHERE c.book_id = ?
    GROUP BY c.id
    ORDER BY c.start_page
  `);
  return {
    readDifficulty: (bookId: string) => decodeDifficulty(selectDifficulty.get(bookId)?.offset ?? 0),
    changeDifficulty: (bookId: string, direction: "harder" | "easier") =>
      changeDifficulty.run(bookId, direction === "harder" ? 1 : -1),
    readProgress() {
      const timestamp = now();
      return resume.all().map((row) => ({
        ...row,
        chapters: progress.all(timestamp, decodeBookId(row.bookId)),
      }));
    },
  };
}
