import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const input = (text: string, metadata: object = {}) =>
  `<cake-input-presentation>${JSON.stringify({ textLength: text.length, files: [], imageNames: [], markdown: false, ...metadata })}</cake-input-presentation>\n${text}`;
export const user = (text: string, timestamp: number, metadata?: object) => ({
  kind: "pi.user",
  model: [{ role: "user", timestamp, content: [{ type: "text", text: input(text, metadata) }] }],
});
export const assistant = (text: string, timestamp: number, stopReason = "stop") => ({
  kind: "pi.assistant",
  model: [
    {
      role: "assistant",
      timestamp,
      stopReason,
      content: [
        { type: "thinking", thinking: "private" },
        { type: "text", text },
      ],
    },
  ],
});

/** The parts of a Durable database that hold dialogue and labels. */
export async function writeDurableChat(
  directory: string,
  entries: Readonly<Record<number, object | string>>,
  revisions: readonly (readonly ["base" | "delta", unknown])[] = [],
) {
  await mkdir(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "coordinator.sqlite"));
  db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
    CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT, scope_kind TEXT, owner_id INTEGER);
    CREATE TABLE document_revisions (document_id INTEGER, seq INTEGER, kind TEXT, content TEXT);
    INSERT INTO documents VALUES (1, 'cake.task-attribution', 'conversation', 1);`);
  for (const [id, record] of Object.entries(entries))
    db.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(
      Number(id),
      typeof record === "string" ? record : JSON.stringify(record),
    );
  revisions.forEach(([kind, content], seq) =>
    db
      .prepare("INSERT INTO document_revisions VALUES (1, ?, ?, ?)")
      .run(seq, kind, JSON.stringify(content)),
  );
  db.close();
}
