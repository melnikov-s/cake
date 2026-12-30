import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { processState } from "../helpers/process-state";
import { TestClock } from "effect/testing";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessageSave } from "../../../src/contracts/cake-chats/chat-memory";
import {
  memoryTables,
  type MemoryQuery,
} from "../../../src/contracts/cake-chats/chat-memory-operations";
import * as recall from "../../../src/domain/cake-chats/chatMemoryRecall";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import {
  answer,
  ask,
  cakeChat,
  chat,
  electronAsNode,
  otherChat,
  project,
  sideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const from = (scope: ChatScope, ...turnIds: string[]): recall.RecallContext => ({
  scope,
  executingTurnIds: () => Effect.succeed(turnIds),
  timeZone: "America/New_York",
});
const query = (scope: ChatScope, sql: string, input: Partial<MemoryQuery> = {}) =>
  recall.query(from(scope), { sql, ...input });
const rows = (...input: Parameters<typeof query>) =>
  Effect.map(query(...input), (result) => result.rows);
const values = (...input: Parameters<typeof query>) =>
  Effect.map(rows(...input), (all) => all.flat());
const refusal = (scope: ChatScope, sql: string) =>
  query(scope, sql).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );
const report = (key: string, extra: Partial<AgentMessageSave> = {}): AgentMessageSave => ({
  ...chat,
  key,
  direction: "received",
  agent: "cake://session/worker",
  agentTitle: "Worker",
  text: `report ${key}`,
  createdAt: 50,
  turnId: "t1",
  sourceSessionId: "session",
  ref: "cake://session/worker?message=e1",
  otherwise: topicNamed("a"),
  ...extra,
});

describe("querying memory with SQL", () => {
  it.effect("finds a cleaned message by what it says and by what the user said", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const attached = "Comment on “the header”: Too tall.";
        const original = "turn on the merge cube\nComment: um too tall";
        yield* ask(chat, "t1", 10, { text: "Turn on the merge queue.", attached, original });
        // Rows from before Cake kept originals look like these two.
        yield* ask(chat, "t2", 20, { text: "Is it on?", attached: "notes.md" });
        yield* ask(chat, "t3", 30, { text: "Thanks" });
        for (const words of ["merge queue", "merge cube", "um too tall"])
          expect(
            yield* values(
              chat,
              `SELECT m.id FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
               WHERE messages_fts MATCH '"${words}"'`,
            ),
          ).toEqual(["m1"]);
        expect(yield* rows(chat, "SELECT text, attached, original FROM messages")).toEqual([
          ["Turn on the merge queue.", attached, original],
          ["Is it on?", "notes.md", null],
          ["Thanks", null, null],
        ]);
        const alone = yield* recall.read(from(chat), { messageId: "m1" });
        expect(alone.messages).toEqual([
          expect.objectContaining({ text: "Turn on the merge queue.", attached, original }),
        ]);
        // A page only says that the message was corrected, so that nothing is read twice.
        const page = yield* recall.read(from(chat), { subjectId: alone.subject.id });
        expect(page.messages[0]).toMatchObject({
          text: "Turn on the merge queue.",
          corrected: true,
        });
        expect(JSON.stringify(page)).not.toContain("merge cube");
      }),
    ),
  );

  it.effect("joins, counts and ranks messages, in the user's time", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const at = Date.parse("2026-12-23T23:30:00-05:00");
        const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        const subject = { _tag: "Todo", id: todo.id, chatId: chat.chatId } as const;
        const attached = "Comment on “the header”: too tall";
        yield* ask(chat, "t1", at, { text: "toolbar", attached, messageId: "e1", subject });
        yield* answer(chat, "t1", at + 1_000, { text: "The toolbar icons are 16 px" });
        yield* ask(chat, "t2", at + 2_000, { text: "Now the icons", subject: topicNamed("a") });
        yield* (yield* ChatMemoryStorage).saveAgentMessages([
          report("r1", { createdAt: at + 3_000 }),
        ]);
        const all = yield* query(chat, "SELECT * FROM messages ORDER BY rowid");
        expect(all.columns).toEqual(Object.keys(memoryTables.messages));
        const [first] = all.rows;
        expect(Object.fromEntries(all.columns.map((name, at) => [name, first?.[at]]))).toEqual({
          id: "m1",
          role: "user",
          at: "2026-12-23 23:30:00",
          text: "toolbar",
          attached,
          original: null,
          subject_id: todo.id,
          turn_id: "t1",
          interim: null,
          chat: "Cake",
          ref: `cake://session/${encodeURIComponent(chat.chatId)}?message=e1`,
          direction: null,
          agent: null,
          agent_link: null,
          missing: null,
        });
        expect(
          yield* rows(
            chat,
            `SELECT s.title, s.state, m.role, count(*) FROM messages m
             JOIN subjects s ON s.id = m.subject_id WHERE m.role <> 'agent'
             GROUP BY s.id, m.role ORDER BY s.kind, m.role`,
          ),
        ).toEqual([
          ["Fix toolbar", "open", "assistant", 1],
          ["Fix toolbar", "open", "user", 1],
          ["Topic a", null, "user", 1],
        ]);
        expect(
          yield* rows(
            chat,
            `SELECT m.id, snippet(messages_fts, -1, '[', ']', '…', 3) FROM messages_fts
             JOIN messages m ON m.rowid = messages_fts.rowid
             WHERE messages_fts MATCH '"toolbar icons" OR tall' ORDER BY bm25(messages_fts), m.id`,
          ),
        ).toEqual(
          expect.arrayContaining([
            ["m1", expect.stringContaining("[tall]")],
            ["m2", expect.stringContaining("[toolbar icons]")],
          ]),
        );
        expect(
          yield* rows(chat, "SELECT id, direction, agent, ref FROM messages WHERE role = 'agent'"),
        ).toEqual([["a1", "received", "Worker", "cake://session/worker?message=e1"]]);
        expect(yield* values(chat, "SELECT DISTINCT date(at) FROM messages")).toEqual([
          "2026-12-23",
        ]);
        // The question itself is not an answer to it.
        const other = yield* recall.query(from(chat, "t2"), {
          sql: "SELECT count(*) FROM subjects",
        });
        expect(other.rows).toEqual([[2]]);
        expect(
          (yield* recall.query(from(chat, "t2"), { sql: "SELECT id FROM messages" })).rows.flat(),
        ).not.toContain("m3");
      }),
    ),
  );

  it.effect("says what it left out", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 1, { text: "x".repeat(900), subject: topicNamed("a") });
        const count = (to: number) =>
          `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${to}) SELECT i FROM n`;
        const many = yield* query(chat, count(1_000_000));
        expect(many.rows).toHaveLength(200);
        expect(many.notice).toContain("first 200 rows");
        expect(yield* query(chat, count(200))).not.toHaveProperty("notice");
        const small = yield* query(chat, count(150), { maxChars: 100 });
        expect(small.rows.length).toBeLessThan(150);
        expect(small.notice).toContain("reached 100 characters");
        const long = yield* query(chat, "SELECT text FROM messages", { maxChars: 500 });
        expect(long.rows).toEqual([[`${"x".repeat(500)}…[+400]`]]);
        expect(long.notice).toContain("memory.read");
        expect(
          yield* values(chat, "SELECT 9007199254740993, 9e999, x'00ff', NULL, 1.5 AS a, 2 AS a"),
        ).toEqual(["9007199254740993", "Infinity", "<2 bytes>", null, 1.5, 2]);
      }),
    ),
  );

  it.effect("explains an error, so that the query can be corrected", () =>
    withPermanentChats(
      Effect.gen(function* () {
        expect(yield* refusal(chat, "SELECT body FROM messages")).toMatch(
          /no such column: body.*messages\(id, role, at/,
        );
        expect(yield* refusal(chat, "SELECT * FROM memory")).toContain("subjects(id, kind, title");
        expect(
          yield* refusal(
            chat,
            "SELECT 1 FROM messages_fts WHERE messages_fts MATCH 'history-memory'",
          ),
        ).toContain("double quotes");
        expect(yield* refusal(chat, "SELEC 1")).toContain("syntax error");
        expect(yield* refusal(chat, "SELECT 1; SELECT 2")).toContain("one statement");
        expect(yield* values(chat, "SELECT 1; -- done")).toEqual([1]);
      }),
    ),
  );
});

/** Something secret in every place that a chat may not look. */
const secrets = Effect.gen(function* () {
  const memory = yield* ChatMemoryStorage;
  yield* ask(chat, "t1", 10, { text: "own", subject: topicNamed("a") });
  yield* ask(otherChat, "o1", 20, { text: "secret bakery", subject: topicNamed("bakery") });
  yield* ask(cakeChat, "g1", 30, { text: "secret global", subject: topicNamed("global") });
  yield* ask(sideChat, "s1", 40, {
    text: "secret aside",
    subject: { _tag: "Topic", id: "topic-a" },
  });
  yield* memory.saveAgentMessages([
    report("withheld", { missing: "withheld", text: "secret report" }),
    report("aside", { ...sideChat, sourceSessionId: "side-session", text: "secret aside report" }),
    report("bakery", {
      ...otherChat,
      sourceSessionId: "other-session",
      text: "secret bakery report",
      otherwise: topicNamed("bakery"),
    }),
  ]);
});
const everything = "SELECT text FROM messages ORDER BY rowid";

describe("what SQL can reach", () => {
  it.effect("holds only the messages of the chosen project", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* secrets;
        expect(yield* values(chat, everything)).toEqual(["own", ""]);
        expect(yield* values(chat, "SELECT title FROM subjects")).toEqual(["Topic a"]);
        // The full-text index knows no other words either, and neither do its statistics.
        expect(
          yield* values(chat, "SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'secret'"),
        ).toEqual([]);
        expect(yield* values(chat, "SELECT count(*) FROM messages_fts_docsize")).toEqual([2]);
        expect(
          yield* values(
            chat,
            "SELECT count(*) FROM messages_fts_data WHERE instr(block, 'secret')",
          ),
        ).toEqual([0]);
        expect(yield* values(chat, everything, { project: "Bakery" })).toEqual([
          "secret bakery",
          "secret bakery report",
        ]);
        expect(yield* values(cakeChat, everything, { project: "cake-chat" })).toEqual([
          "secret global",
        ]);
        expect(yield* refusal(cakeChat, everything)).toContain("Which project?");
      }),
    ),
  );

  it.effect("holds a side chat's messages only for that side chat, until it is merged", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* secrets;
        const aside = ["secret aside", "secret aside report"];
        expect(yield* values(sideChat, everything)).toEqual(["own", aside[0], "", aside[1]]);
        expect(yield* values(sideChat, everything, { project: "Bakery" })).not.toContain(aside[0]);
        expect(yield* values(cakeChat, everything, { project })).not.toContain(aside[0]);
        yield* (yield* ChatMemoryStorage).mergeSideChat(
          { chatId: chat.chatId, sideChatId: sideChat.sideChatId ?? "" },
          60,
        );
        expect(yield* values(chat, everything)).toEqual(expect.arrayContaining(aside));
      }),
    ),
  );

  it.effect("holds what Cake Chat filed under a to-do of the project, and nothing else of it", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* secrets;
        const { id } = yield* todos.create(project, { title: "Shared", description: "" });
        yield* ask(cakeChat, "g2", 45, {
          text: "about the to-do",
          subject: { _tag: "Todo", id, chatId: chat.chatId },
        });
        expect(yield* rows(chat, "SELECT text, chat FROM messages WHERE role = 'user'")).toEqual([
          ["own", "Cake"],
          ["about the to-do", "Cake Chat"],
        ]);
      }),
    ),
  );

  it.effect("does not expose the point reader, even through aliases or nested SQL", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* secrets;
        for (const sql of [
          "SELECT memory_field('m2', 'text')",
          "WITH messages(id) AS (VALUES('m2')) SELECT MeMoRy_FiElD(id, 'chat_id') FROM messages",
          "SELECT (SELECT memory_field('a1', 'text'))",
          "SELECT * FROM main.agent_messages",
          "SELECT * FROM pragma_table_info('messages')",
        ])
          expect(yield* refusal(chat, sql)).toMatch(/Only a SELECT|no such table/);
        expect(
          yield* values(
            chat,
            `WITH hits AS (
          SELECT f.rowid FROM main."MESSAGES_FTS" AS f WHERE messages_fts MATCH 'own'
        ) SELECT text FROM messages JOIN hits ON hits.rowid = messages.rowid`,
          ),
        ).toEqual(["own"]);
        const excluded = yield* recall.query(from(chat, "t1"), {
          sql: "SELECT count(*) FROM messages_fts_docsize",
        });
        expect(excluded.rows).toEqual([[0]]);
      }),
    ),
  );

  it.effect("reads nothing but its public schema, and writes nothing", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* secrets;
        const file = join(tmpdir(), `cake-memory-query-${process.pid}.sqlite`);
        for (const sql of [
          `ATTACH '${file}' AS other`,
          `VACUUM INTO '${file}'`,
          "DELETE FROM messages",
          "UPDATE messages SET text = ''",
          "INSERT INTO messages_fts(messages_fts) VALUES ('delete-all')",
          "WITH x AS (SELECT 1) INSERT INTO subjects(id) SELECT * FROM x",
          "CREATE TABLE mine(a)",
          "CREATE TEMP TABLE mine(a)",
          "CREATE VIRTUAL TABLE temp.words USING fts5vocab(main, messages_fts, 'row')",
          "DROP TABLE messages",
          "BEGIN",
          "PRAGMA query_only = OFF",
          "PRAGMA hard_heap_limit = 0",
          "PRAGMA database_list",
          "SELECT * FROM pragma_database_list",
          "SELECT load_extension('/tmp/evil')",
        ])
          expect(yield* refusal(chat, sql), sql).toContain("Only a SELECT can run here");
        expect(existsSync(file)).toBe(false);
        // Cake's own tables and columns are not there, and the schema shows only the copy's.
        for (const table of ["agent_messages", "sources", "notes", "turn_subjects", "message_text"])
          expect(yield* refusal(chat, `SELECT * FROM ${table}`)).toContain("no such table");
        for (const column of ["chat_id", "side_chat_id", "source_session_id"])
          expect(yield* refusal(chat, `SELECT ${column} FROM messages`)).toContain(
            "no such column",
          );
        const schema = (yield* values(
          chat,
          "SELECT sql FROM sqlite_schema WHERE type = 'table'",
        )).join("\n");
        expect(schema).toContain("CREATE TABLE messages");
        expect(schema).not.toContain("chat_id");
        for (const sql of ["SELECT readfile('/etc/hosts')", "SELECT writefile('/tmp/x', 'y')"])
          expect(yield* refusal(chat, sql)).toContain("no such function");
        expect(yield* values(chat, everything)).toEqual(["own", ""]);
      }),
    ),
  );
});

const queryProcesses = () =>
  execFileSync("ps", ["-Ao", "ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.trim().startsWith(`${process.pid} ${electronAsNode}`));
const until = (condition: () => boolean) =>
  TestClock.withLive(processState(Effect.sync(condition), Boolean));
const endless =
  "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n";

describe("limits of a query", () => {
  it.effect("stops one that never ends, by time or when the call is cancelled", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 1, { text: "own", subject: topicNamed("a") });
        const slow = yield* Effect.forkChild(refusal(chat, endless));
        yield* until(() => queryProcesses().length === 1);
        // Cake goes on meanwhile, also with other queries.
        expect((yield* recall.search(from(chat), { query: "own" })).subjects).toHaveLength(1);
        expect(yield* values(chat, everything)).toEqual(["own"]);
        yield* TestClock.adjust("10 seconds");
        expect(yield* Fiber.join(slow)).toContain("stopped after 10 seconds");
        yield* until(() => queryProcesses().length === 0);
        const cancelled = yield* Effect.forkChild(query(chat, endless));
        yield* until(() => queryProcesses().length === 1);
        yield* Fiber.interrupt(cancelled);
        yield* until(() => queryProcesses().length === 0);
      }),
    ),
  );

  it.effect("ends with an error when a query needs too much memory", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 1, { text: "own", subject: topicNamed("a") });
        for (const sql of [
          "SELECT zeroblob(1000000000)",
          `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)
           SELECT printf('%0100000d', i) AS x FROM n ORDER BY x`,
        ])
          expect(yield* refusal(chat, sql)).toContain("too much memory");
      }),
    ),
  );

  it("fetches only the requested body, not the rest of a large project", () => {
    const path = join(
      import.meta.dirname,
      "../../../src/services/storage/chat-memory-sql-program.ts",
    );
    // A full scan of payloads would raise integer overflow on any id except m19999.
    const result = execFileSync(
      electronAsNode,
      ["--input-type=module-typescript", "--eval", readFileSync(path, "utf8")],
      {
        env: { ELECTRON_RUN_AS_NODE: "1" },
        input: JSON.stringify({
          sql: "SELECT text, (SELECT count(*) FROM messages WHERE role='user') FROM messages WHERE id='m19999' /* messages_fts */",
          database: ":memory:",
          timeZone: "UTC",
          chats: [],
          subjects: [],
          rows: {
            sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20000)
            SELECT 'm'||i AS id, 's' AS subject_id, 't'||i AS turn_id FROM n`,
            values: [],
            messageText:
              "SELECT CASE WHEN ? = '19999' THEN 'found' ELSE abs(-9223372036854775808) END AS text",
            message: "SELECT 'user' AS role, ? AS created_at",
            agent: "SELECT 1 WHERE 0",
            agentText: "SELECT 1 WHERE 0",
          },
          columns: {
            messages: Object.keys(memoryTables.messages),
            subjects: Object.keys(memoryTables.subjects),
          },
          maxChars: 100,
          maxRows: 1,
          maxLifetimeMs: 5000,
        }),
      },
    );
    expect(JSON.parse(result.toString())).toMatchObject({ rows: [["found", 20000]] });
  });

  it("ends on its own if Cake is gone", () => {
    const path = join(
      import.meta.dirname,
      "../../../src/services/storage/chat-memory-sql-program.ts",
    );
    const database = ":memory:";
    const { signal } = spawnSync(
      electronAsNode,
      ["--input-type=module-typescript", "--eval", readFileSync(path, "utf8")],
      {
        env: { ELECTRON_RUN_AS_NODE: "1" },
        input: JSON.stringify({
          sql: endless,
          maxChars: 100,
          timeZone: "UTC",
          exceptTurnIds: [],
          subjects: [],
          chats: [],
          database,
          rows: { sql: "SELECT 1 WHERE 0", values: [] },
          columns: {
            messages: ["id", "subject_id", "turn_id", "text", "attached", "original"],
            subjects: ["id"],
          },
          maxRows: 1,
          maxLifetimeMs: 1_500,
        }),
      },
    );
    expect(signal).toBe("SIGKILL");
  });
});
