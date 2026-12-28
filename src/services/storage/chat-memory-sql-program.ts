import { readFileSync } from "node:fs";
import { DatabaseSync, constants, type SQLOutputValue } from "node:sqlite";
import { getHeapStatistics } from "node:v8";
import { Worker } from "node:worker_threads";
import type { MemorySqlInput, MemorySqlOutput } from "./chatMemorySql";

/**
 * Runs one query of an agent, in a process of its own: SQLite blocks the thread it runs on, and
 * only ending the process stops a query that never returns.
 *
 * Cake starts this file from its source text, so it can import nothing but Node's modules.
 *
 * Agent SQL only sees an isolated in-memory schema. A second, never attached connection
 * serves fixed, scoped Cake statements from one read-only snapshot.
 */
const input: MemorySqlInput = JSON.parse(readFileSync(0, "utf8"));

// Cake stops this process in time. This is for when Cake itself is gone.
new Worker(`setTimeout(() => process.kill(process.pid, "SIGKILL"), ${input.maxLifetimeMs})`, {
  eval: true,
}).unref();

const MEGABYTE = 1_048_576;
const QUERY_MEMORY = 256 * MEGABYTE;
const LONGEST_VALUE = 32 * MEGABYTE;

const keys = ["id", "subject_id", "turn_id"];
const fields = new Set(input.columns.messages.filter((name) => !keys.includes(name)));

const isText = (value: SQLOutputValue): value is string => typeof value === "string";

// During reads SQLite computes virtual columns on demand. Even with arbitrary arguments,
// this function can only return a public field from a visible message.
function reader(real: DatabaseSync) {
  const { message, agent, messageText, agentText, values } = input.rows;
  const dialogue = real.prepare(message);
  const reports = real.prepare(agent);
  const dialogueText = real.prepare(messageText);
  const reportText = real.prepare(agentText);
  const chats = new Map(input.chats.map((chat) => [chat.id, chat]));
  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: input.timeZone,
    dateStyle: "short",
    timeStyle: "medium",
  });
  // A metadata filter must not fetch every body. Share one lookup per group of
  // columns for the current id, even if SQLite interleaves them (SELECT *).
  let last:
    | {
        id: string;
        body?: Record<string, SQLOutputValue>;
        metadata?: Record<string, SQLOutputValue>;
      }
    | undefined;
  return (id: SQLOutputValue, field: SQLOutputValue) => {
    // A single sqlite3_step (e.g. an aggregate) can retain callback handles until
    // it returns. SQLite's hard_heap_limit does not account for those V8 allocations.
    if (getHeapStatistics().used_heap_size > QUERY_MEMORY) throw new Error("out of memory");
    if (!isText(id) || !isText(field) || !fields.has(field)) return null;
    if (last?.id !== id) {
      if (!/^[ma][0-9]+$/.test(id)) return null;
      last = { id };
    }
    const chatMessage = id.startsWith("m");
    if (field === "text" || field === "attached" || field === "original") {
      last.body ??= (chatMessage ? dialogueText : reportText).get(id.slice(1), ...values) ?? {};
      return last.body[field] ?? null;
    }
    if (!last.metadata) {
      const row = (chatMessage ? dialogue : reports).get(id.slice(1), ...values);
      if (!row) return null;
      const chat = chats.get(String(row.chat_id));
      row.at = clock.format(Number(row.created_at));
      row.chat = chat?.name ?? row.source_title ?? null;
      row.ref ??=
        (chat || row.source_title) && row.message_id
          ? `${chat?.link ?? `cake://session/${encodeURIComponent(String(row.chat_id))}?message=`}${encodeURIComponent(String(row.message_id))}`
          : null;
      last.metadata = row;
    }
    return last.metadata[field] ?? null;
  };
}

function schema() {
  const db = new DatabaseSync(":memory:", { limits: { attach: 0 } });
  // SQLite evaluates even VIRTUAL columns at INSERT time. No constraints or indexes
  // use these values; install the real reader only after all keys are in place.
  db.function("memory_field", { deterministic: true }, (_id, _field) => null);
  const messages = input.columns.messages.map((name) =>
    fields.has(name) ? `${name} AS (memory_field(id, '${name}')) VIRTUAL` : name,
  );
  db.exec(`
    PRAGMA temp_store = MEMORY;
    CREATE TABLE messages(${messages.join(", ")});
    CREATE TABLE subjects(${input.columns.subjects.join(", ")});
    CREATE VIRTUAL TABLE messages_fts USING fts5(
      text, attached, original, content='messages', tokenize='unicode61');
    CREATE UNIQUE INDEX messages_by_id ON messages(id);
    CREATE INDEX messages_by_subject ON messages(subject_id);
    CREATE INDEX messages_by_turn ON messages(turn_id);
    CREATE UNIQUE INDEX subjects_by_id ON subjects(id);`);
  return db;
}

function populate(db: DatabaseSync, real: DatabaseSync, tables: Set<string>) {
  db.exec("BEGIN");
  const stats = tables.has("sqlite_stat1");
  if (stats || tables.has("subjects")) {
    const columns = input.columns.subjects;
    const insert = db.prepare(
      `INSERT INTO subjects VALUES (${columns.map((name) => `:${name}`).join(", ")})`,
    );
    for (const subject of input.subjects) insert.run({ ...subject });
  }
  const fts = stats || [...tables].some((name) => name.startsWith("messages_fts"));
  if (fts || tables.has("messages")) {
    const insert = db.prepare(`INSERT INTO messages(${keys.join(", ")}) VALUES (?, ?, ?)`);
    const { sql, values } = input.rows;
    for (const row of real.prepare(sql).iterate(...values, ...values)) {
      insert.run(row.id ?? null, row.subject_id ?? null, row.turn_id ?? null);
    }
    db.function("memory_field", { deterministic: true }, reader(real));
    // External content: only postings, never another copy of the bodies. Global FTS
    // would leak other chats through ranking, document counts and shadow tables.
    if (fts) {
      // Step once per row, not one FTS 'rebuild' that retains all callback results.
      const index = db.prepare(
        "INSERT INTO messages_fts(rowid, text, attached, original) VALUES (?, ?, ?, ?)",
      );
      for (const row of db
        .prepare("SELECT rowid, text, attached, original FROM messages")
        .iterate()) {
        index.run(row.rowid ?? null, row.text ?? null, row.attached ?? null, row.original ?? null);
      }
    }
  }
  db.exec("COMMIT; ANALYZE");
}

/** What a SELECT needs. FTS5 itself asks for data_version, which only reads. */
const reading = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_RECURSIVE,
  constants.SQLITE_FUNCTION,
]);

function lock(db: DatabaseSync, tables?: Set<string>) {
  db.limits.length = LONGEST_VALUE;
  db.exec("PRAGMA query_only = ON");
  db.setAuthorizer((action, name, detail) => {
    if (action === constants.SQLITE_READ && name) tables?.add(name);
    const allowed =
      (reading.has(action) &&
        !(
          action === constants.SQLITE_FUNCTION &&
          (detail === "load_extension" || detail === "memory_field")
        )) ||
      (action === constants.SQLITE_PRAGMA && name === "data_version" && detail === null);
    return allowed ? constants.SQLITE_OK : constants.SQLITE_DENY;
  });
}

// Let SQLite resolve aliases, nested queries and FTS shadow tables. Never unlock a
// connection that has seen agent SQL, even just for preparation.
function referencedTables() {
  const probe = schema();
  try {
    const tables = new Set<string>();
    probe.exec("ANALYZE");
    lock(probe, tables);
    probe.prepare(input.sql);
    return tables;
  } finally {
    probe.close();
  }
}

const isNumeric = (value: SQLOutputValue): value is number | bigint =>
  typeof value === "number" || typeof value === "bigint";

function run(copy: DatabaseSync): MemorySqlOutput {
  const statement = copy.prepare(input.sql);
  // SQLite compiles the first statement and ignores the rest, which would look like an answer.
  const rest = input.sql
    .slice(statement.sourceSQL.length)
    .replace(/--.*|\/\*[\s\S]*?(\*\/|$)/g, "")
    .replace(/[\s;]/g, "");
  if (rest) return { error: "Pass one statement at a time" };
  // An object would keep only one of two columns with the same name.
  statement.setReturnArrays(true);
  statement.setReadBigInts(true);
  const columns = statement.columns().map(({ name }) => name.slice(0, 100));
  // One row always fits, however many columns it has.
  const longest = Math.max(20, Math.floor(input.maxChars / Math.max(1, columns.length)));
  let cut = false;
  const cell = (value: SQLOutputValue) => {
    if (value === null) return null;
    if (value instanceof Uint8Array) return `<${String(value.length)} bytes>`;
    if (isNumeric(value)) {
      const number = Number(value);
      // JSON has no infinity, and would round a large integer.
      return Number.isFinite(number) && (Number.isSafeInteger(number) || !Number.isInteger(number))
        ? number
        : String(value);
    }
    if (value.length <= longest) return value;
    cut = true;
    return `${value.slice(0, longest)}…[+${String(value.length - longest)}]`;
  };
  const rows: (string | number | null)[][] = [];
  let chars = 0;
  let stopped: "rows" | "chars" | undefined;
  for (const row of statement.iterate()) {
    const cells = Object.values(row).map(cell);
    chars += cells.reduce<number>((sum, value) => sum + String(value ?? "").length + 1, 0);
    if (rows.length === input.maxRows) stopped = "rows";
    else if (rows.length && chars > input.maxChars) stopped = "chars";
    if (stopped) break;
    rows.push(cells);
  }
  return { columns, rows, cut, ...(stopped ? { stopped } : null) };
}

function answer(): MemorySqlOutput {
  // Before Node 24.10 nothing can keep a query from writing or opening files.
  if (!("setAuthorizer" in DatabaseSync.prototype))
    return { error: `memory.query needs Node 24.10 or later. Cake runs on ${process.version}` };
  try {
    const real = new DatabaseSync(input.database, { readOnly: true, timeout: 2_000 });
    real.limits.length = LONGEST_VALUE;
    real.exec(`PRAGMA hard_heap_limit = ${QUERY_MEMORY}; PRAGMA temp_store = MEMORY; BEGIN`);
    const tables = referencedTables();
    const db = schema();
    populate(db, real, tables);
    lock(db);
    return run(db);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

process.stdout.write(JSON.stringify(answer()));
