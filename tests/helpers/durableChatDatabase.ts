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

type Revisions = readonly (readonly ["base" | "delta", unknown])[];

/** The documents that hold a chat's model, as Pi Durable wrote them. */
export const durableModel = (
  model: { readonly provider: string; readonly modelId: string } | null,
  thinkingLevel: string,
  preset?: object,
): Readonly<Record<string, Revisions>> => ({
  "pi.agent": [
    ["base", { model: { provider: "openai", modelId: "replaced" }, thinkingLevel: "low" }],
    ["base", { model, thinkingLevel }],
  ],
  "cake.model-preset": [
    ["base", {}],
    ...(preset ? ([["delta", [["s", ["preset"], preset]]]] as const) : []),
  ],
});

/** The parts of a Durable database that hold dialogue, labels and the model. */
export async function writeDurableChat(
  directory: string,
  entries: Readonly<Record<number, object | string>>,
  labels: Revisions = [],
  documents: Readonly<Record<string, Revisions>> = {},
) {
  await mkdir(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, "coordinator.sqlite"));
  db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
    CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT, scope_kind TEXT, owner_id INTEGER);
    CREATE TABLE document_revisions (document_id INTEGER, seq INTEGER, kind TEXT, content TEXT);`);
  for (const [id, record] of Object.entries(entries))
    db.prepare("INSERT INTO entries VALUES (?, 1, ?)").run(
      Number(id),
      typeof record === "string" ? record : JSON.stringify(record),
    );
  Object.entries({ "cake.task-attribution": labels, ...documents }).forEach(
    ([document, revisions], index) => {
      db.prepare("INSERT INTO documents VALUES (?, ?, 'conversation', 1)").run(index + 1, document);
      revisions.forEach(([kind, content], seq) =>
        db
          .prepare("INSERT INTO document_revisions VALUES (?, ?, ?, ?)")
          .run(index + 1, seq, kind, JSON.stringify(content)),
      );
    },
  );
  db.close();
}
