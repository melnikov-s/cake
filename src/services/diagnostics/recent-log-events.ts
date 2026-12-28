import { Effect, FileSystem, Option, Schema } from "effect";

/** Metadata-only messages that say what Cake was doing: slow operations, frozen windows, merges. */
const kept = new Set([
  "Slow Cake operation",
  "Slow Cake tool execution",
  "Slow storage read",
  "Cake renderer lifecycle",
  "Cake did not respond",
  "Cake landing",
]);
const TAIL_BYTES = 256 * 1_024;
const MAX_EVENTS = 20;

const Line = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Tuple([Schema.String, Schema.Record(Schema.String, Schema.Json)]),
    timestamp: Schema.String,
  }),
);

const decodeLine = Schema.decodeUnknownOption(Line);

/** The latest of those messages, from the end of Cake's own log. The log rotates; a record stays. */
export const recentLogEvents = Effect.fn("RecentLogEvents.read")(
  function* (file: string, since: number) {
    const fs = yield* FileSystem.FileSystem;
    const handle = yield* fs.open(file, { flag: "r" });
    const size = Number((yield* handle.stat).size);
    yield* handle.seek(BigInt(Math.max(0, size - TAIL_BYTES)), "start");
    const tail = yield* handle.readAlloc(Math.min(size, TAIL_BYTES));
    const lines = Option.match(tail, {
      onNone: () => [],
      onSome: (bytes) => Buffer.from(bytes).toString("utf8").split("\n"),
    });
    return lines
      .flatMap((line) => Option.toArray(decodeLine(line)))
      .filter(({ message, timestamp }) => kept.has(message[0]) && Date.parse(timestamp) >= since)
      .slice(-MAX_EVENTS)
      .map(({ message: [event, fields], timestamp }) => ({ at: timestamp, event, ...fields }));
  },
  Effect.scoped,
  Effect.catch(() => Effect.succeed([])),
);
