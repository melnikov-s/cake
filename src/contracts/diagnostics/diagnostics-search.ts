import { Schema } from "effect";
import { SafeError } from "../../utils/safe-error";
import { SafeFields } from "./saved-trace";

const text = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));
/** `15m`, `6h` and `2d` ago, or a date. */
const moment = Schema.String.check(
  Schema.isMaxLength(40),
  Schema.makeFilter((value) => /^\d{1,4}[mhd]$/.test(value) || !Number.isNaN(Date.parse(value)), {
    message: "Use 15m, 6h or 2d for a time ago, or an ISO date",
  }),
);

export const DiagnosticKind = Schema.Literals(["log", "trace", "incident", "operation"]);
export type DiagnosticKind = typeof DiagnosticKind.Type;

export const DiagnosticsSearchInput = Schema.Struct({
  id: Schema.optionalKey(
    text(100).annotate({
      description: "An entry's id, or a trace ID, for everything known about it. Use it alone.",
    }),
  ),
  since: Schema.optionalKey(moment.annotate({ description: "15m, 6h, 2d or ISO. Default 1h" })),
  until: Schema.optionalKey(moment.annotate({ description: "15m, 6h, 2d or ISO. Default now" })),
  kinds: Schema.optionalKey(
    Schema.Array(DiagnosticKind).check(Schema.isMinLength(1), Schema.isUnique()),
  ),
  trace: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/))),
  sessionId: Schema.optionalKey(text(256)),
  order: Schema.optionalKey(Schema.Literals(["oldest", "newest"])),
  pid: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  batchId: Schema.optionalKey(text(160)),
  turnId: Schema.optionalKey(text(160)),
  operation: Schema.optionalKey(
    text(120).annotate({ description: "Part of an operation, request or log title" }),
  ),
  error: Schema.optionalKey(
    text(80).annotate({ description: "Part of an error type, code or code location" }),
  ),
  level: Schema.optionalKey(Schema.Literals(["info", "warning", "error"])),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export interface DiagnosticsSearchInput extends Schema.Schema.Type<typeof DiagnosticsSearchInput> {}

export const DiagnosticEntry = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  kind: DiagnosticKind,
  summary: Schema.String,
  trace: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
});
export interface DiagnosticEntry extends Schema.Schema.Type<typeof DiagnosticEntry> {}

export const DiagnosticsPage = Schema.Struct({
  since: Schema.String,
  total: Schema.Int,
  nextOffset: Schema.NullOr(Schema.Int),
  entries: Schema.Array(DiagnosticEntry),
  /** When a log had reached its daily limit, so that missing entries prove nothing. */
  gaps: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface DiagnosticsPage extends Schema.Schema.Type<typeof DiagnosticsPage> {}

export const DiagnosticDetail = Schema.Struct({
  ...DiagnosticEntry.fields,
  fields: Schema.optionalKey(SafeFields),
  error: Schema.optionalKey(SafeError),
  /** One line per operation: start, duration, name. Indented below its caller. */
  timeline: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Where the time went, by operation, without the operations inside each. */
  ownTime: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Other entry points that ran at the same time. */
  alongside: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Log lines of the same trace. */
  log: Schema.optionalKey(Schema.Array(DiagnosticEntry)),
  evidence: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  notes: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface DiagnosticDetail extends Schema.Schema.Type<typeof DiagnosticDetail> {}

export const DiagnosticsSearchOutput = Schema.Struct({
  ok: Schema.Literal(true),
  command: Schema.Literal("diagnostics.search"),
  value: Schema.Union([DiagnosticsPage, DiagnosticDetail]),
});

export const diagnosticsSearchDefinition = {
  command: "diagnostics.search",
  topic: "diagnostics",
  summary: "Find out what Cake itself was doing when something failed or was slow",
  guidance: [
    "Covers Cake, not the user's code or an agent's commands. Read-only. Start without filters, or with since around the time in question, then pass one entry's id for full detail.",
    "log: Cake's log. trace: operations saved because one failed unexpectedly, was unusually slow or got stuck. incident: too much memory, CPU or disk writing. operation: the last five minutes from memory, only when asked for with kinds or trace. Without a filter, successful ones under 1 ms are left out.",
    "A trace ID joins a click or key press in a window, the requests it started, the operations and log lines behind them, and errors in that window.",
    "For a session timeline use sessionId and order: oldest. pid, turnId and batchId select log lines only. A missing exit has unknown cause; stopRequest=cake records intent, not proof of cause.",
    "Log entries below Warning are left out unless level, trace, sessionId, operation or a log identifier is given.",
    "A gap line means a log had reached its daily size limit in the time searched. Entries missing from then on prove nothing.",
    "Error messages, chat text, paths and URLs are never recorded in traces and never shown here. Errors have a type, code and code locations in Cake's built files. A detail says which log file holds the rest.",
  ],
  examples: [
    { input: {} },
    { input: { since: "6h", error: "StorageError" } },
    { input: { id: "20261226T102030123Z-1a2b3c4d-9f3e" }, description: "One entry in full." },
    { input: { kinds: ["operation"], operation: "projectSessions.start" } },
  ],
  result:
    "Rows of time, kind, summary, session, trace and id, newest first by default; next=N continues with offset. With id: the operations as a timeline, own time by operation, what ran alongside, and the log lines of the same trace.",
} as const;
