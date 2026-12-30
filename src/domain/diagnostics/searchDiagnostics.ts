import { Clock, Effect, Predicate, Schema } from "effect";
import { agentListPage } from "../../contracts/agent/agent-list-data";
import type {
  DiagnosticDetail,
  DiagnosticEntry,
  DiagnosticKind,
  DiagnosticsPage,
  DiagnosticsSearchInput,
} from "../../contracts/diagnostics/diagnostics-search";
import type {
  OwnTime,
  SafeFields,
  SavedTrace,
  TraceNeighbour,
  TraceOperation,
} from "../../contracts/diagnostics/saved-trace";
import { diskDay, diskDayStart, LOG_LIMIT_REACHED } from "../../services/diagnostics/log-budget";
import { OperationalLogs, type LogEntry } from "../../services/diagnostics/OperationalLogs";
import { OperationTraces } from "../../services/diagnostics/OperationTraces";
import { ResourceIncidents } from "../../services/diagnostics/ResourceIncidents";
import type { SafeError } from "../../utils/safe-error";

const MINUTE = 60_000;
const units = { m: MINUTE, h: 60 * MINUTE, d: 24 * 60 * MINUTE };
const RETENTION_MS = 30 * units.d;
const MAX_TIMELINE = 80;
const MAX_LOG_LINES = 30;

class DiagnosticsSearchError extends Schema.TaggedError<DiagnosticsSearchError>()(
  "DiagnosticsSearchError",
  { message: Schema.String },
) {}

/** An entry with what the filters look at. */
interface Found {
  readonly at: number;
  readonly entry: DiagnosticEntry;
  readonly names: readonly (string | undefined)[];
  readonly error: SafeError | undefined;
  readonly sessions: readonly (string | undefined)[];
}

const moment = (value: string, now: number) => {
  const [, count, unit] = /^(\d+)([mhd])$/.exec(value) ?? [];
  return count && (unit === "m" || unit === "h" || unit === "d")
    ? now - Number(count) * units[unit]
    : Date.parse(value);
};

const errorText = (error: SafeError | undefined): string =>
  error
    ? [
        error.type,
        error.code,
        error.hint && `(${error.hint})`,
        error.at?.[0] && `at ${error.at[0]}`,
        error.cause && `← ${errorText(error.cause)}`,
      ]
        .filter(Boolean)
        .join(" ")
    : "";
/** A failed request is named already. What the backend answered says more than who asked. */
const requestErrorText = ({ cause, ...error }: SafeError) =>
  errorText({ ...(cause ?? error), at: [] });
const errorParts = (error: SafeError | undefined): readonly (string | undefined)[] =>
  error ? [error.type, error.code, ...(error.at ?? []), ...errorParts(error.cause)] : [];

const fieldsText = (fields: SafeFields | undefined, without: readonly string[] = []) =>
  Object.entries(fields ?? {})
    .filter(([key]) => !without.includes(key))
    .map(([key, value]) =>
      key === "startsAt" && Predicate.isNumber(value) && Math.abs(value) <= 8.64e15
        ? `startsAt=${new Date(value).toISOString()}`
        : `${key}=${value}`,
    )
    .join(" ");

const words = (...parts: readonly (string | undefined)[]) => parts.filter(Boolean).join(" ");
const shortened = (value: string) => (value.length > 240 ? `${value.slice(0, 239)}…` : value);
const rounded = (ms: number) => Math.round(ms * 10) / 10;
const duration = (ms: number) => (ms >= 10_000 ? `${(ms / 1_000).toFixed(1)} s` : `${ms} ms`);
const sessionOf = (fields: SafeFields | undefined) =>
  fields?.sessionId === undefined ? undefined : String(fields.sessionId);

const fromLog = (line: LogEntry): Found => {
  const sessionId = sessionOf(line.fields);
  return {
    at: line.at,
    names: [line.event, line.operation, String(line.fields?.request ?? "")],
    error: line.error,
    sessions: [sessionId],
    entry: {
      id: line.id,
      at: new Date(line.at).toISOString(),
      kind: "log",
      summary: shortened(
        words(
          `${line.level}:`,
          line.event ?? "(no fixed text)",
          line.error && line.fields?.request !== undefined
            ? requestErrorText(line.error)
            : errorText(line.error),
          fieldsText(line.fields, ["trace", "sessionId", "type", "started"]),
        ),
      ),
      ...(line.trace ? { trace: line.trace } : null),
      ...(sessionId ? { sessionId } : null),
    },
  };
};

const fromTrace = (trace: SavedTrace): Found => {
  const sessions = [trace.fields, ...trace.operations.map(({ fields }) => fields)].map(sessionOf);
  const sessionId = sessions.find(Boolean);
  return {
    at: Date.parse(trace.at),
    names: [trace.operation, trace.origin, ...trace.operations.map(({ name }) => name)],
    error: trace.error,
    sessions,
    entry: {
      id: trace.id,
      at: trace.at,
      kind: "trace",
      summary: shortened(
        words(
          `${trace.reason}:`,
          trace.operation,
          `after ${duration(trace.ms)}`,
          trace.usualMs === undefined ? undefined : `(usually below ${duration(trace.usualMs)})`,
          trace.repeats ? `repeated ${trace.repeats} times before` : undefined,
          trace.fields?.["cake.action"] === undefined
            ? undefined
            : `action="${trace.fields["cake.action"]}"`,
          trace.origin && `in ${trace.origin}`,
          errorText(trace.error),
        ),
      ),
      trace: trace.trace,
      ...(sessionId ? { sessionId } : null),
    },
  };
};

/** Entry points, or with a filter also what ran inside them. */
const recentOperations = Effect.fn("Diagnostics.recentOperations")(function* (
  input: DiagnosticsSearchInput,
  now: number,
) {
  const { recorder } = yield* OperationTraces;
  return (
    recorder
      .recentRecords(now)
      .filter(
        ({ entry, trace }) => entry || input.sessionId || input.operation || trace === input.trace,
      )
      // Every second Cake's own passes find nothing to do. They must not bury the rest.
      .filter(
        (record) =>
          input.operation ||
          input.trace ||
          input.sessionId ||
          record.outcome !== "ok" ||
          (record.end ?? now) - record.start >= 1,
      )
      .map((record): Found => {
        const at = recorder.wallTime(record.start);
        const sessionId = sessionOf(record.fields);
        return {
          at,
          names: [record.name],
          error: record.error,
          sessions: [sessionId],
          entry: {
            id: record.trace,
            at: new Date(at).toISOString(),
            kind: "operation",
            summary: shortened(
              words(
                `${record.outcome}:`,
                record.name,
                duration(Math.max(0, rounded((record.end ?? now) - record.start))),
                errorText(record.error),
                fieldsText(record.fields, ["sessionId", "rpc.method", "cake.rpc.correlation_id"]),
              ),
            ),
            trace: record.trace,
            ...(sessionId ? { sessionId } : null),
          },
        };
      })
  );
});

const includes = (parts: readonly (string | undefined)[], query: string | undefined) =>
  !query || parts.some((part) => part?.toLowerCase().includes(query.toLowerCase()));
const ranks = { info: 0, warning: 1, error: 2 };

/** When a log left entries out because of its daily limit, which holds until the UTC day ends. */
const logGaps = Effect.fn("Diagnostics.logGaps")(function* (
  since: number,
  until: number,
  level: DiagnosticsSearchInput["level"] = "info",
) {
  const notices = (yield* (yield* OperationalLogs).read({
    since: diskDayStart(diskDay(since)),
    until,
    containing: LOG_LIMIT_REACHED,
  })).filter(
    ({ event, fields }) =>
      event === LOG_LIMIT_REACHED && (level === "info" || fields?.routineOnly !== true),
  );
  // Newest first, so the first notice of a day stays: a restart can add another.
  const first = new Map(
    notices.map(({ at, file, fields }) => {
      const log = file.replace(/\.\d$/, "");
      const routineOnly = fields?.routineOnly === true;
      return [`${log} ${diskDay(at)} ${routineOnly}`, { at, log, routineOnly }];
    }),
  );
  return [...first.values()].map(({ at, log, routineOnly }) =>
    words(
      `${log} reached its daily size limit${routineOnly ? " for routine entries" : ""} at ${new Date(at).toISOString()}.`,
      `Until ${new Date(diskDayStart(diskDay(at) + 1)).toISOString()},`,
      routineOnly
        ? "info entries were left out, so a missing one proves nothing."
        : "entries were left out, errors too, so missing entries prove nothing.",
    ),
  );
});

const search = Effect.fn("Diagnostics.search")(function* (input: DiagnosticsSearchInput) {
  const now = yield* Clock.currentTimeMillis;
  const since = moment(input.since ?? "1h", now);
  const until = input.until === undefined ? now : moment(input.until, now);
  const { trace, sessionId, operation } = input;
  const { pid, turnId, batchId } = input;
  const logOnly = pid !== undefined || turnId !== undefined || batchId !== undefined;
  const kinds: readonly DiagnosticKind[] = logOnly
    ? input.kinds && !input.kinds.includes("log")
      ? []
      : ["log"]
    : (input.kinds ?? (trace ? ["log", "trace", "operation"] : ["log", "trace", "incident"]));
  const level = input.level ?? (trace || sessionId || operation || logOnly ? "info" : "warning");
  const containing = trace ?? sessionId ?? turnId ?? batchId ?? pid?.toString();
  const found: Found[] = [];
  if (kinds.includes("log"))
    found.push(
      ...(yield* (yield* OperationalLogs).read({
        since,
        until,
        ...(containing ? { containing } : null),
      }))
        .filter(
          (line) =>
            ranks[line.level] >= ranks[level] &&
            (pid === undefined || line.fields?.pid === pid) &&
            (turnId === undefined || line.fields?.turnId === turnId) &&
            (batchId === undefined || line.fields?.batchId === batchId),
        )
        .map(fromLog),
    );
  if (kinds.includes("trace"))
    found.push(...(yield* (yield* OperationTraces).saved(since)).map(fromTrace));
  if (kinds.includes("operation")) found.push(...(yield* recentOperations(input, now)));
  if (kinds.includes("incident"))
    found.push(
      ...(yield* (yield* ResourceIncidents).list()).map(({ id, at, resource, title }): Found => ({
        at: Date.parse(at),
        names: [title, resource],
        error: undefined,
        sessions: [],
        entry: { id, at, kind: "incident", summary: title },
      })),
    );
  const matching = found
    .filter(
      (item) =>
        item.at >= since &&
        item.at <= until &&
        (!trace || item.entry.trace === trace) &&
        (!sessionId || item.sessions.includes(sessionId)) &&
        includes(item.names, operation) &&
        (!input.error || includes(errorParts(item.error), input.error)),
    )
    .sort((a, b) => b.at - a.at);
  // Reverse equal timestamps too: log files are read from the end.
  if (input.order === "oldest") matching.reverse();
  const { items, total, nextOffset } = agentListPage(matching, input);
  const gaps = kinds.includes("log") ? yield* logGaps(since, until, level) : [];
  const page: DiagnosticsPage = {
    since: new Date(since).toISOString(),
    total,
    nextOffset,
    entries: items.map(({ entry }) => entry),
    ...(gaps.length ? { gaps } : null),
  };
  return page;
});

/**
 * Callers above what they called, each with when it began and how long it took. Successful
 * operations too quick to matter are only counted: under 1 ms, or more when many are left.
 */
function timeline(operations: readonly TraceOperation[]): readonly string[] {
  const known = new Set(operations.map(({ id }) => id));
  const children = Map.groupBy(operations, ({ parent }) =>
    parent !== undefined && known.has(parent) ? parent : undefined,
  );
  const longerThan = (quick: number) => {
    const branch = (parent: number | undefined, depth: number): readonly string[] =>
      (children.get(parent) ?? []).flatMap(({ id, name, startMs, ms, outcome, error, fields }) => {
        const inside = branch(id, depth + 1);
        if (ms < quick && outcome === "ok" && !inside.length) return [];
        const line = words(
          `${"  ".repeat(Math.min(depth, 20))}+${startMs} ms`,
          duration(ms),
          name,
          outcome === "ok" ? undefined : `[${words(outcome, errorText(error))}]`,
          fieldsText(fields, ["rpc.method", "cake.rpc.correlation_id"]),
        );
        return [line, ...inside];
      });
    return branch(undefined, 0);
  };
  const longest = Math.max(...operations.map(({ ms }) => ms));
  let quick = Math.min(1, longest);
  let lines = longerThan(quick);
  while (lines.length > MAX_TIMELINE && quick < longest) {
    quick = Math.min(longest, quick * 2);
    lines = longerThan(quick);
  }
  const shown = lines.slice(0, MAX_TIMELINE);
  return shown.length < operations.length
    ? [...shown, `${operations.length - shown.length} quicker operations left out`]
    : shown;
}

const ownTimes = (times: readonly OwnTime[]) =>
  times.map(
    ({ name, count, ownMs }) => `${duration(ownMs)} ${name}${count > 1 ? ` ×${count}` : ""}`,
  );

const neighbours = (alongside: readonly TraceNeighbour[]) =>
  alongside.map(({ trace, name, startMs, ms, outcome }) =>
    words(
      `${startMs < 0 ? "" : "+"}${startMs} ms`,
      duration(ms),
      name,
      outcome === "ok" ? undefined : `[${outcome}]`,
      trace,
    ),
  );

const logOf = Effect.fn("Diagnostics.logOf")(function* (trace: string, now: number) {
  const lines = yield* (yield* OperationalLogs).read({
    since: now - RETENTION_MS,
    until: now,
    containing: trace,
  });
  return lines
    .filter((line) => line.trace === trace)
    .slice(0, MAX_LOG_LINES)
    .toReversed()
    .map((line) => fromLog(line).entry);
});

const detail = Effect.fn("Diagnostics.detail")(function* (id: string) {
  const now = yield* Clock.currentTimeMillis;
  const traces = yield* OperationTraces;
  if (id.startsWith("log-")) {
    const at = Number(id.split("-")[1]);
    const line = (yield* (yield* OperationalLogs).read({ since: at, until: at })).find(
      (entry) => entry.id === id,
    );
    if (!line) return undefined;
    const result: DiagnosticDetail = {
      ...fromLog(line).entry,
      ...(line.fields ? { fields: line.fields } : null),
      ...(line.error ? { error: line.error } : null),
      ...(line.trace
        ? { log: (yield* logOf(line.trace, now)).filter((entry) => entry.id !== id) }
        : null),
      notes: [
        words(
          line.operation && `Logged in ${line.operation}.`,
          line.withheld
            ? `${line.withheld} values of this line are only in Cake's log folder, in ${line.file}.`
            : `In ${line.file}.`,
        ),
      ],
    };
    return result;
  }
  const saved = yield* traces.read(id);
  if (saved) {
    const end = Date.parse(saved.at);
    const notes = [
      ...(saved.omitted
        ? [`${saved.omitted} shorter operations of this trace were not saved.`]
        : []),
      ...(yield* logGaps(end - saved.ms, end)),
    ];
    const result: DiagnosticDetail = {
      ...fromTrace(saved).entry,
      ...(saved.fields ? { fields: saved.fields } : null),
      ...(saved.error ? { error: saved.error } : null),
      timeline: timeline(saved.operations),
      ownTime: ownTimes(saved.ownTime),
      ...(saved.alongside.length ? { alongside: neighbours(saved.alongside) } : null),
      log: yield* logOf(saved.trace, now),
      ...(notes.length ? { notes } : null),
    };
    return result;
  }
  const incident = yield* (yield* ResourceIncidents).get(id);
  if (incident) {
    const result: DiagnosticDetail = {
      id,
      at: incident.at,
      kind: "incident",
      summary: incident.message,
      evidence: incident.evidence,
    };
    return result;
  }
  const live = traces.recorder.assembleTrace(id, now);
  const log = /^[0-9a-f]{32}$/.test(id) ? yield* logOf(id, now) : [];
  const stored = (yield* traces.saved(now - RETENTION_MS)).filter(({ trace }) => trace === id);
  const first = live?.operations[0];
  if (!first && !log.length && !stored.length) return undefined;
  const at = first
    ? new Date(traces.recorder.wallTime(live.start)).toISOString()
    : (log[0]?.at ?? stored[0]!.at);
  const notes = [
    ...stored.map((trace) => `Saved as ${trace.id}`),
    ...(yield* logGaps(Date.parse(at), first ? now : Date.parse(at))),
  ];
  const result: DiagnosticDetail = {
    id,
    trace: id,
    at,
    kind: "operation",
    summary: first
      ? `${live.operations.length} operations in memory, starting with ${first.name}`
      : "No longer in memory",
    ...(live ? { timeline: timeline(live.operations), ownTime: ownTimes(live.ownTime) } : null),
    log,
    ...(notes.length ? { notes } : null),
  };
  return result;
});

/** Reads only what Cake recorded about itself. Never changes anything. */
export const searchDiagnostics = Effect.fnUntraced(function* (input: DiagnosticsSearchInput) {
  if (input.id === undefined) return yield* search(input);
  if (Object.keys(input).length > 1)
    return yield* new DiagnosticsSearchError({ message: "Use id alone, without filters." });
  const found = yield* detail(input.id);
  if (!found)
    return yield* new DiagnosticsSearchError({
      message:
        "Nothing is recorded under this id. Memory holds five minutes; saved traces and logs give way to newer ones.",
    });
  return found;
  // Looking must not fill the record with the looking.
}, Effect.withTracerEnabled(false));
