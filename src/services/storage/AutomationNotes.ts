import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Context, Effect, Layer, Schema } from "effect";
import { AutomationError } from "../../contracts/automations/automation-data";
import {
  AutomationNote,
  type AutomationNotePage,
  type AutomationNoteReadInput,
  type AutomationNotesPage,
  type AutomationNotesPageInput,
} from "../../contracts/automations/automation-notes";

export class AutomationNotes extends Context.Service<
  AutomationNotes,
  {
    list(
      owner: string,
      page: AutomationNotesPageInput,
    ): Effect.Effect<AutomationNotesPage, AutomationError>;
    read(
      owner: string,
      page: AutomationNoteReadInput,
    ): Effect.Effect<AutomationNotePage, AutomationError>;
    write(
      owner: string,
      text: string,
      sourceSessionId: string,
    ): Effect.Effect<Pick<typeof AutomationNote.Type, "sourceId">, AutomationError>;
  }
>()("cake/services/storage/AutomationNotes") {}

const row = Schema.Struct({ id: Schema.Int, data: Schema.String });
const decodeRow = Schema.decodeUnknownSync(row);
const decodeNote = Schema.decodeUnknownSync(Schema.fromJsonString(AutomationNote));
const rows = Schema.decodeUnknownSync(Schema.Array(row));
const page = (note: typeof AutomationNote.Type, offset: number, maxChars: number) => {
  const text = note.text.slice(offset, offset + maxChars);
  return {
    ...note,
    text,
    offset,
    totalChars: note.text.length,
    nextOffset: offset + text.length < note.text.length ? offset + text.length : null,
  };
};
const unavailable = (cause: unknown) =>
  cause instanceof AutomationError
    ? cause
    : new AutomationError({
        operation: "notes",
        code: "unavailable",
        message: cause instanceof Error ? cause.message : String(cause),
      });

/** Reuse only the existing original-note table. Derived tables stay untouched. */
export const makeAutomationNotesLive = (stateDirectory: string) =>
  Layer.effect(
    AutomationNotes,
    Effect.gen(function* () {
      let database: DatabaseSync | undefined;
      yield* Effect.addFinalizer(() => Effect.sync(() => database?.close()));
      const db = () => {
        if (database) return database;
        const opened = new DatabaseSync(join(stateDirectory, "automation-memory.sqlite"));
        try {
          const version = opened.prepare("PRAGMA user_version").get()?.user_version;
          if (version !== 0 && version !== 1)
            throw new Error(`Unsupported automation notes database version ${version}`);
          opened.exec(`
          CREATE TABLE IF NOT EXISTS memory_notes (
            id INTEGER PRIMARY KEY, memory_id TEXT NOT NULL, data TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS memory_notes_owner ON memory_notes(memory_id, id);
        `);
          database = opened;
          return opened;
        } catch (cause) {
          opened.close();
          throw cause;
        }
      };
      return AutomationNotes.of({
        list: Effect.fn("AutomationNotes.list")((owner, { before, limit = 8 }) =>
          Effect.try({
            try: () => {
              const result = rows(
                db()
                  .prepare(`SELECT id, data FROM memory_notes
            WHERE memory_id = ? AND id < ? ORDER BY id DESC LIMIT ?`)
                  .all(owner, before ?? Number.MAX_SAFE_INTEGER, limit + 1),
              );
              const included = result.slice(0, limit);
              return {
                notes: included.map(({ data }) => page(decodeNote(data), 0, 320)),
                nextBefore: result.length > limit ? (included.at(-1)?.id ?? null) : null,
              };
            },
            catch: unavailable,
          }),
        ),
        read: Effect.fn("AutomationNotes.read")((owner, { sourceId, offset = 0 }) =>
          Effect.try({
            try: () => {
              const result = db()
                .prepare(`SELECT id, data FROM memory_notes
            WHERE memory_id = ? AND json_extract(data, '$.sourceId') = ? LIMIT 1`)
                .get(owner, sourceId);
              if (!result)
                throw new AutomationError({
                  operation: "notes.read",
                  code: "not-found",
                  message: "Note not found in this automation.",
                });
              return page(decodeNote(decodeRow(result).data), offset, 4_000);
            },
            catch: unavailable,
          }),
        ),
        write: Effect.fn("AutomationNotes.write")((owner, text, sourceSessionId) =>
          Effect.try({
            try: () => {
              const sourceId = crypto.randomUUID();
              db()
                .prepare("INSERT INTO memory_notes(memory_id, data) VALUES (?, ?)")
                .run(owner, JSON.stringify({ sourceId, text, sourceSessionId }));
              return { sourceId };
            },
            catch: unavailable,
          }),
        ),
      });
    }),
  );
