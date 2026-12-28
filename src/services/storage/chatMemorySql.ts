import { spawn } from "node:child_process";
import type { SQLInputValue } from "node:sqlite";
import { Effect, Schema } from "effect";
import { ChatMemoryError } from "../../contracts/cake-chats/chat-memory";
import { memoryTables } from "../../contracts/cake-chats/chat-memory-operations";

/** What an agent asks, with what only the domain knows about the messages. */
export interface MemorySqlRequest {
  readonly sql: string;
  readonly maxChars: number;
  readonly timeZone: string;
  /** Left out, because they hold the question itself. */
  readonly exceptTurnIds: readonly string[];
  readonly subjects: readonly {
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly state: string | null;
  }[];
  /** `link` lacks only the message ID at its end. */
  readonly chats: readonly { readonly id: string; readonly name: string; readonly link: string }[];
}

/** For the program, in its process. */
export interface MemorySqlInput extends MemorySqlRequest {
  readonly database: string;
  /** Fixed Cake SQL: ordered keys (two arms) and scoped point reads (id, then scope). */
  readonly rows: {
    readonly sql: string;
    readonly values: readonly SQLInputValue[];
    readonly message: string;
    readonly agent: string;
    readonly messageText: string;
    readonly agentText: string;
  };
  readonly columns: { readonly messages: readonly string[]; readonly subjects: readonly string[] };
  readonly maxRows: number;
  readonly maxLifetimeMs: number;
}

const MemorySqlRows = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Union([Schema.String, Schema.Finite, Schema.Null]))),
  /** Some values are only shown in part. */
  cut: Schema.Boolean,
  /** The limit that was reached before the last row. */
  stopped: Schema.optionalKey(Schema.Literals(["rows", "chars"])),
});
export type MemorySqlRows = typeof MemorySqlRows.Type;
const MemorySqlOutput = Schema.Union([MemorySqlRows, Schema.Struct({ error: Schema.String })]);
export type MemorySqlOutput = typeof MemorySqlOutput.Type;
const decodeOutput = Schema.decodeUnknownEffect(Schema.fromJsonString(MemorySqlOutput));

export const MEMORY_SQL_ROWS = 200;
const SECONDS = 10;

const fail = (message: string) => new ChatMemoryError({ operation: "query", message });

/** Adds what an agent needs to correct its query. */
function explain(error: string, sql: string) {
  if (
    /not authorized|authorization denied|too many attached databases|cannot (?:UPDATE|INSERT into) generated column/.test(
      error,
    )
  )
    return "Only a SELECT can run here. Writing, PRAGMA, ATTACH and extensions are not possible.";
  if (/out of memory|too big/.test(error))
    return "The query needs too much memory. Select fewer or shorter values, or aggregate them.";
  const hints = [
    ...(/\bmatch\b/i.test(sql)
      ? [
          `In MATCH, put a phrase or anything with punctuation in double quotes, such as '"history-memory"'.`,
        ]
      : []),
    ...(/no such (table|column)|ambiguous column/.test(error)
      ? [
          `Tables: ${Object.entries(memoryTables)
            .map(([table, columns]) => `${table}(${Object.keys(columns).join(", ")})`)
            .join("; ")}.`,
        ]
      : []),
  ];
  return [`${error}.`, ...hints].join(" ");
}

/** Resolves with everything the program wrote. Aborting kills it, even in the middle of a query. */
const runProgram = async (node: string, input: MemorySqlInput, signal: AbortSignal) => {
  // Loaded here, because Electron specs import this module without Vite's `?raw`.
  const { default: program } = await import("./chat-memory-sql-program.ts?raw");
  return new Promise<string>((resolve, reject) => {
    const child = spawn(node, ["--input-type=module-typescript", "--eval", program], {
      // Nothing of Cake's environment: it can hold keys, and options that change Node.
      env: { ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "ignore"],
      signal,
      killSignal: "SIGKILL",
    });
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    // It can end before it has read everything. `close` says so.
    child.stdin.on("error", () => undefined);
    child.once("error", reject);
    child.once("close", () => resolve(Buffer.concat(output).toString("utf8")));
    child.stdin.end(JSON.stringify(input));
  });
};

/** Runs one SELECT in an isolated database, in a process that ends with it. */
export const runMemorySql = Effect.fn("runMemorySql")(function* (
  node: string,
  database: string,
  { rows, ...request }: MemorySqlRequest & Pick<MemorySqlInput, "rows">,
) {
  const input: MemorySqlInput = {
    ...request,
    database,
    rows,
    columns: {
      messages: Object.keys(memoryTables.messages),
      subjects: Object.keys(memoryTables.subjects),
    },
    maxRows: MEMORY_SQL_ROWS,
    maxLifetimeMs: (SECONDS + 5) * 1_000,
  };
  const written = yield* Effect.tryPromise({
    try: (signal) => runProgram(node, input, signal),
    catch: (cause) => fail(cause instanceof Error ? cause.message : String(cause)),
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${SECONDS} seconds`,
      orElse: () =>
        Effect.fail(
          fail(
            `The query was stopped after ${SECONDS} seconds. Filter earlier, join on id, subject_id or turn_id, and give a recursive query an end.`,
          ),
        ),
    }),
  );
  // It writes nothing if it ran out of memory.
  if (!written) return yield* fail(explain("out of memory", request.sql));
  const output = yield* decodeOutput(written).pipe(
    Effect.mapError(() => fail("The query gave no readable result")),
  );
  return "error" in output ? yield* fail(explain(output.error, request.sql)) : output;
});
