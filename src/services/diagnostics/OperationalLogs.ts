import { createHash } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Option, Path, Predicate, Schema } from "effect";
import type { SafeFields } from "../../contracts/diagnostics/saved-trace";
import { SafeError } from "../../utils/safe-error";
import { isSafeField, safeFields } from "./safe-fields";

const FILES = ["desktop.log", "server.log"].flatMap((name) => [
  [name, `${name}.1`, `${name}.2`, `${name}.3`],
]);
/** Parsing is the slow part; other work gets a turn between batches. */
const LINES_PER_TURN = 1_000;

const Line = Schema.fromJsonString(
  Schema.Struct({
    timestamp: Schema.String,
    level: Schema.String,
    message: Schema.Unknown,
    event: Schema.optionalKey(Schema.String),
    trace: Schema.optionalKey(Schema.String),
    operation: Schema.optionalKey(Schema.String),
  }),
);
const decodeLine = Schema.decodeUnknownOption(Line);
const decodeError = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: SafeError })),
);

/** A log line without anything that could quote a chat, a file, a command or a secret. */
export interface LogEntry {
  readonly id: string;
  readonly at: number;
  readonly level: "info" | "warning" | "error";
  /** Cake's own fixed text. Missing for a line that starts with an error. */
  readonly event?: string;
  readonly operation?: string;
  readonly trace?: string;
  readonly fields?: SafeFields;
  readonly error?: SafeError;
  /** Values of this line that are only in the file. */
  readonly withheld: number;
  readonly file: string;
}

interface OperationalLogsService {
  /** Newest first. `containing` skips lines without that text before they are parsed. */
  readonly read: (range: {
    readonly since: number;
    readonly until: number;
    readonly containing?: string;
  }) => Effect.Effect<readonly LogEntry[]>;
}

const levels = new Map<string, LogEntry["level"]>([
  ["WARN", "warning"],
  ["ERROR", "error"],
  ["FATAL", "error"],
]);
const traceId = /^[0-9a-f]{32}$/;

function parse(line: string, file: string): LogEntry | undefined {
  const decoded = Option.getOrUndefined(decodeLine(line));
  if (!decoded) return undefined;
  const { timestamp, level, message, event } = decoded;
  const at = Date.parse(timestamp);
  if (Number.isNaN(at)) return undefined;
  const data = (Array.isArray(message) ? message : [message]).filter(
    (part) => Predicate.isObject(part) && !Array.isArray(part),
  );
  const values: Record<string, SafeFields[string]> = {};
  let withheld = (Array.isArray(message) ? message : [message]).filter(
    (part) => Predicate.isString(part) && part !== event,
  ).length;
  for (const part of data) {
    Object.assign(values, safeFields(part));
    withheld += Object.entries(part).filter(
      ([key, value]) => key !== "error" && !isSafeField(key, value),
    ).length;
  }
  const error =
    Option.getOrUndefined(decodeError(line))?.error ??
    data
      .map((part) => ("error" in part ? part.error : undefined))
      .map((value) => Option.getOrUndefined(Schema.decodeUnknownOption(SafeError)(value)))
      .find((value) => value !== undefined);
  const trace = Predicate.isString(values.trace) ? values.trace : decoded.trace;
  return {
    id: `log-${at}-${createHash("sha256").update(line).digest("hex").slice(0, 8)}`,
    at,
    level: levels.get(level) ?? "info",
    ...(event ? { event: event.slice(0, 200) } : null),
    ...(decoded.operation ? { operation: decoded.operation } : null),
    ...(trace && traceId.test(trace) ? { trace } : null),
    ...(Object.keys(values).length ? { fields: values } : null),
    ...(error ? { error } : null),
    withheld,
    file,
  };
}

/** Cake's own log files, read for diagnosis. Empty where a host keeps none. */
export const OperationalLogs = Context.Reference<OperationalLogsService>(
  "cake/services/diagnostics/OperationalLogs",
  { defaultValue: () => ({ read: () => Effect.succeed([]) }) },
);

export const makeOperationalLogsLive = (directory: string) =>
  Layer.effect(
    OperationalLogs,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const read = Effect.fn("OperationalLogs.read")(function* ({
        since,
        until,
        containing,
      }: Parameters<OperationalLogsService["read"]>[0]) {
        const readHost = Effect.fn("OperationalLogs.readHost")(function* (
          names: readonly string[],
        ) {
          const entries: LogEntry[] = [];
          for (const name of names) {
            const text = yield* fs
              .readFileString(path.join(directory, name))
              .pipe(Effect.orElseSucceed(() => undefined));
            if (text === undefined) break;
            const lines = text.split("\n");
            for (let index = lines.length - 1; index >= 0; index--) {
              if (index % LINES_PER_TURN === 0) yield* Effect.yieldNow;
              const line = lines[index]!;
              if (!line || (containing && !line.includes(containing))) continue;
              const entry = parse(line, name);
              if (!entry || entry.at > until) continue;
              // Lines are in order, and older files hold older lines.
              if (entry.at < since) return entries;
              entries.push(entry);
            }
          }
          return entries;
        });
        const entries = yield* Effect.forEach(FILES, readHost);
        return entries.flat().sort((a, b) => b.at - a.at);
      });
      return { read };
    }),
  );
