import { readFileSync } from "node:fs";
import { DatabaseSync, constants, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { MemorySqlInput, MemorySqlOutput } from "./chatMemorySql";

/**
 * Runs one query of an agent, in a process of its own: SQLite blocks the thread it runs on, and
 * only ending the process stops a query that never returns.
 *
 * Cake starts this file from its source text, so it can import nothing but Node's modules.
 *
 * The query never runs on the real database. The rows that the chat may see are copied to an empty
 * one in memory, and the real one is closed before the query is even compiled.
 */
const input: MemorySqlInput = JSON.parse(readFileSync(0, "utf8"));

// Cake stops this process in time. This is for when Cake itself is gone.
new Worker(`setTimeout(() => process.kill(process.pid, "SIGKILL"), ${input.maxLifetimeMs})`, {
  eval: true,
}).unref();

const MEGABYTE = 1_048_576;
/** For sorting and grouping, on top of the copy. */
const QUERY_MEMORY = 256 * MEGABYTE;
const LONGEST_VALUE = 32 * MEGABYTE;

function copyVisibleRows() {
  // Without attached databases there is no other file, also not for VACUUM INTO.
  const copy = new DatabaseSync(":memory:", { limits: { attach: 0 } });
  const { messages, subjects } = input.columns;
  copy.exec(`
    CREATE TABLE messages(${messages.join(", ")});
    CREATE TABLE subjects(${subjects.join(", ")});
    CREATE VIRTUAL TABLE messages_fts USING fts5(
      text, attached, original, content='messages', tokenize='unicode61');`);
  const insert = (table: string, columns: readonly string[]) => {
    const statement = copy.prepare(
      `INSERT INTO ${table} VALUES (${columns.map((name) => `:${name}`).join(", ")})`,
    );
    return (row: Record<string, SQLInputValue>) =>
      statement.run(Object.fromEntries(columns.map((name) => [name, row[name] ?? null])));
  };
  const chats = new Map(input.chats.map((chat) => [chat.id, chat]));
  // Swedish dates are ISO dates, which SQLite's date functions read.
  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: input.timeZone,
    dateStyle: "short",
    timeStyle: "medium",
  });
  const real = new DatabaseSync(input.database, { readOnly: true, timeout: 2_000 });
  try {
    copy.exec("BEGIN");
    const addMessage = insert("messages", messages);
    for (const row of real.prepare(input.rows.sql).iterate(...input.rows.values)) {
      const chat = chats.get(String(row.chat_id));
      addMessage({
        ...row,
        at: clock.format(Number(row.created_at)),
        chat: chat?.name ?? row.source_title ?? null,
        ref:
          row.ref ??
          ((chat || row.source_title) && row.message_id
            ? `${chat?.link ?? `cake://session/${encodeURIComponent(String(row.chat_id))}?message=`}${encodeURIComponent(String(row.message_id))}`
            : null),
      });
    }
    const addSubject = insert("subjects", subjects);
    for (const subject of input.subjects) addSubject({ ...subject });
    copy.exec("COMMIT");
  } finally {
    real.close();
  }
  copy.exec(`
    INSERT INTO messages_fts(messages_fts) VALUES ('rebuild');
    CREATE UNIQUE INDEX messages_by_id ON messages(id);
    CREATE INDEX messages_by_subject ON messages(subject_id);
    CREATE INDEX messages_by_turn ON messages(turn_id);
    CREATE UNIQUE INDEX subjects_by_id ON subjects(id);
    ANALYZE;`);
  return copy;
}

/** What a SELECT needs. FTS5 itself asks for data_version, which only reads. */
const reading = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_RECURSIVE,
  constants.SQLITE_FUNCTION,
]);

function lock(copy: DatabaseSync) {
  const size = ["page_count", "page_size"].reduce(
    (product, name) => product * Number(copy.prepare(`PRAGMA ${name}`).get()?.[name]),
    1,
  );
  copy.limits.length = LONGEST_VALUE;
  copy.exec(`
    PRAGMA temp_store = MEMORY;
    PRAGMA hard_heap_limit = ${String(size + QUERY_MEMORY)};
    PRAGMA query_only = ON;`);
  copy.setAuthorizer((action, name, detail) => {
    const allowed =
      (reading.has(action) &&
        !(action === constants.SQLITE_FUNCTION && detail === "load_extension")) ||
      (action === constants.SQLITE_PRAGMA && name === "data_version" && detail === null);
    return allowed ? constants.SQLITE_OK : constants.SQLITE_DENY;
  });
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
    const copy = copyVisibleRows();
    lock(copy);
    return run(copy);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

process.stdout.write(JSON.stringify(answer()));
