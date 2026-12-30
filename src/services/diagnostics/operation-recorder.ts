import { randomBytes } from "node:crypto";
import { Cause, Exit, Option, Predicate, Schema, Tracer, type Context, type Types } from "effect";
import type {
  OperationOutcome,
  OwnTime,
  SafeFields,
  SavedTrace,
  TraceOperation,
  TraceReason,
} from "../../contracts/diagnostics/saved-trace";
import { safeError, SafeError } from "../../utils/safe-error";
import { OperationDurations } from "./operation-durations";
import { isSafeField } from "./safe-fields";

/** Cake keeps this many operations, however busy it is. The oldest give way. */
const MAX_RECENT = 16_384;
const RECENT_MS = 5 * 60_000;
const MAX_FIELDS = 12;
// Charge retained data, not just slots. Allow for the record, array/set slot, IDs and
// string headers; names and values are charged at two bytes per character. Not a JS heap limit.
const RECORD_BYTES = 320;
const MAX_RECORDING_BYTES = 5_632 * 1024;
const MAX_RUNNING_BYTES = 512 * 1024;
const MAX_NAME = 160;
const MAX_OPEN_ENTRIES = 2_000;
const MAX_SAVED_OPERATIONS = 120;
const MAX_NEIGHBOURS = 12;
const MAX_OWN_TIMES = 12;
/** Work that starts this long after its starter ended is no longer part of the same action. */
const FOLLOW_UP_MS = 60_000;
/** An operation this far beyond slow has probably stopped, not only taken long. */
const STUCK_LEAST_MS = 60_000;
const STUCK_TIMES_SLOW = 3;

/** Plain data, so that a kept record retains no fiber, result or error. */
interface OperationRecord {
  readonly id: number;
  bytes: number;
  readonly parent: number | undefined;
  readonly trace: string;
  readonly name: string;
  readonly start: number;
  end: number | undefined;
  outcome: OperationOutcome;
  error: SafeError | undefined;
  /** Started by a window's request, an agent's command or Cake itself, not by an operation. */
  entry: boolean;
  /** Someone waits for the answer. */
  readonly request: boolean;
  fields: Record<string, SafeFields[string]> | undefined;
}

interface Fault {
  readonly error: SafeError;
  readonly origin: OperationRecord;
}

export interface TraceRequest {
  readonly reason: TraceReason;
  readonly record: OperationRecord;
  readonly fault?: Fault | undefined;
  readonly usualMs?: number | undefined;
}

/** Errors that say Cake or the system under it broke, not that a request was refused. */
const faultType =
  /^(?:UnknownError|TimeoutError|SqlError|RpcClientError|UnnamedError)$|(?:Storage|Read|Write|Encode|Decode|Migration|MalformedDocument|UnsupportedVersion|Environment|Composition|RuntimeHost|Coordinator)Error$/;
const ordinaryPlatformReasons = new Set(["NotFound", "AlreadyExists", "BadArgument"]);

function isFault(error: SafeError, thrown: unknown): boolean {
  if (error.type === "PlatformError") return !ordinaryPlatformReasons.has(error.code ?? "");
  if (error.cause?.type === "PlatformError") return isFault(error.cause, undefined);
  if (faultType.test(error.type)) return true;
  // A plain exception: thrown as is, or what one of Cake's typed errors says it came from.
  const wraps = error.cause && Predicate.hasProperty(thrown, "cause");
  const [source, type] = wraps ? [thrown.cause, error.cause.type] : [thrown, error.type];
  return source instanceof Error && !("_tag" in source) && type !== "AbortError";
}

/** Cancellation is never a failure, even when stopping also reported one. */
function failure(cause: Cause.Cause<unknown>): { error?: SafeError; fault: boolean } | undefined {
  const defect = cause.reasons.find(Cause.isDieReason);
  if (defect) return { error: safeError(defect.defect), fault: true };
  if (Cause.hasInterrupts(cause)) return undefined;
  const failed = cause.reasons.find(Cause.isFailReason);
  if (!failed) return { fault: false };
  const error = safeError(failed.error);
  return { error, fault: isFault(error, failed.error) };
}

const traceId = /^[0-9a-f]{32}$/;
const milliseconds = (time: bigint) => Number(time) / 1e6;
const rounded = (ms: number) => Math.round(ms * 10) / 10;

interface SpanOptions {
  readonly name: string;
  readonly parent: Option.Option<Tracer.AnySpan>;
  readonly annotations: Context.Context<never>;
  readonly links: Tracer.SpanLink[];
  readonly startTime: bigint;
  readonly kind: Tracer.SpanKind;
  readonly sampled: boolean;
}

class RecordedSpan implements Tracer.Span {
  readonly _tag = "Span";
  readonly name: string;
  readonly parent: Option.Option<Tracer.AnySpan>;
  readonly annotations: Context.Context<never>;
  readonly links: Tracer.SpanLink[];
  readonly kind: Tracer.SpanKind;
  readonly sampled: boolean;
  readonly traceId: string;
  status: Tracer.SpanStatus;
  /** The failure of an operation inside this one, until this one succeeds despite it. */
  inner: Fault | undefined;

  constructor(
    options: SpanOptions,
    readonly record: OperationRecord,
    private readonly recorder: OperationRecorder,
  ) {
    this.name = options.name;
    this.parent = options.parent;
    this.annotations = options.annotations;
    this.links = options.links;
    this.kind = options.kind;
    this.sampled = options.sampled;
    this.traceId = record.trace;
    this.status = { _tag: "Started", startTime: options.startTime };
  }

  get spanId() {
    return this.recorder.spanId(this.record.id);
  }

  get attributes(): ReadonlyMap<string, SafeFields[string]> {
    return new Map(Object.entries(this.record.fields ?? {}));
  }

  end(endTime: bigint, exit: Exit.Exit<unknown, unknown>) {
    if (this.status._tag === "Ended") return;
    // The real exit could hold a transcript for as long as a child fiber lives.
    this.status = { _tag: "Ended", startTime: this.status.startTime, endTime, exit: Exit.void };
    this.recorder.ended(this, milliseconds(endTime), exit);
  }

  attribute(key: string, value: unknown) {
    if (this.status._tag === "Ended" || !isSafeField(key, value)) return;
    const fields = (this.record.fields ??= {});
    if (!(key in fields) && Object.keys(fields).length >= MAX_FIELDS) return;
    const old = fields[key];
    fields[key] = value;
    const size = (v: unknown) => (Predicate.isString(v) ? v.length * 2 : 0);
    this.recorder.charge(
      this.record,
      (old === undefined ? 128 + key.length * 2 : 0) + size(value) - size(old),
    );
  }

  event() {}

  addLinks() {}
}

export interface RecorderOptions {
  /** Operations that are meant to run long: they are never slow or stuck. */
  readonly isLong?: (operation: string) => boolean;
  /** Asks for a trace to be saved. Must return at once. */
  readonly onTrace?: (request: TraceRequest) => void;
}

/**
 * Remembers what Cake did in the last minutes, in memory only. Effect creates a span for every
 * named operation anyway; this keeps a small record of each instead of dropping it.
 * Nothing here may throw into the operation it records.
 */
export class OperationRecorder {
  readonly durations = new OperationDurations();
  onTrace: (request: TraceRequest) => void;
  private readonly isLong: (operation: string) => boolean;
  private readonly recent: OperationRecord[] = [];
  private readonly openEntries = new Set<OperationRecord>();
  private readonly reported = new WeakSet<OperationRecord>();
  private readonly instance = randomBytes(12).toString("hex");
  private sequence = 0;
  private oldest = 1;
  private bytes = 0;
  private runningBytes = 0;

  get retainedBytes() {
    return this.bytes + this.runningBytes;
  }

  charge(record: OperationRecord, amount: number) {
    if (!record.bytes) return; // Already evicted. The Effect itself can still be running.
    record.bytes += amount;
    if (this.recent[record.id % MAX_RECENT] !== record) {
      this.runningBytes += amount;
      if (record.end !== undefined || this.runningBytes > MAX_RUNNING_BYTES) {
        this.runningBytes -= record.bytes;
        record.bytes = 0;
        this.openEntries.delete(record);
      }
      return;
    }
    this.bytes += amount;
    while (this.bytes > MAX_RECORDING_BYTES) {
      const oldest = this.recent[this.oldest % MAX_RECENT];
      this.oldest = (this.oldest + 1) >>> 0;
      if (oldest?.bytes) this.evict(oldest);
    }
  }

  private evict(record: OperationRecord) {
    this.bytes -= record.bytes;
    delete this.recent[record.id % MAX_RECENT];
    // Keep stuck-entry detection working under load without unbounded overflow.
    if (
      record.end === undefined &&
      this.openEntries.has(record) &&
      this.runningBytes + record.bytes <= MAX_RUNNING_BYTES
    ) {
      this.runningBytes += record.bytes;
      return;
    }
    record.bytes = 0;
    this.openEntries.delete(record);
  }

  constructor(options: RecorderOptions = {}) {
    this.isLong = options.isLong ?? (() => false);
    this.onTrace = options.onTrace ?? (() => undefined);
  }

  readonly tracer = Tracer.make({ span: (options) => this.start(options) });

  spanId(id: number) {
    return this.instance.slice(0, 8) + id.toString(16).padStart(8, "0");
  }

  private start(options: SpanOptions): Tracer.Span {
    const id = (this.sequence = (this.sequence + 1) >>> 0);
    const starter = Option.getOrUndefined(options.parent);
    const start = milliseconds(options.startTime);
    // A loop or a server keeps the span it was started in for as long as Cake runs.
    const parent =
      starter instanceof RecordedSpan && start - (starter.record.end ?? start) > FOLLOW_UP_MS
        ? undefined
        : starter;
    const inside = parent instanceof RecordedSpan ? parent : undefined;
    const name = options.name.length <= MAX_NAME ? options.name : "Unnamed.operation";
    const record: OperationRecord = {
      id,
      bytes: RECORD_BYTES + name.length * 2,
      parent: inside?.record.id,
      trace:
        parent && traceId.test(parent.traceId)
          ? parent.traceId
          : this.instance + id.toString(16).padStart(8, "0"),
      name,
      start,
      end: undefined,
      outcome: "running",
      error: undefined,
      entry: !inside || inside.record.end !== undefined,
      request: options.kind === "server",
      fields: undefined,
    };
    const previous = this.recent[id % MAX_RECENT];
    if (previous) {
      this.oldest = (previous.id + 1) >>> 0;
      this.evict(previous);
    }
    this.recent[id % MAX_RECENT] = record;
    this.bytes += record.bytes;
    this.charge(record, 0);
    if (record.entry && this.openEntries.size < MAX_OPEN_ENTRIES) this.openEntries.add(record);
    return new RecordedSpan(options, record, this);
  }

  ended(span: RecordedSpan, end: number, exit: Exit.Exit<unknown, unknown>) {
    const { record } = span;
    try {
      record.end = end;
      const failed = Exit.isFailure(exit) ? failure(exit.cause) : undefined;
      record.outcome = Exit.isSuccess(exit) ? "ok" : failed ? "failed" : "interrupted";
      let fault: Fault | undefined;
      if (failed) {
        record.error = failed.error;
        if (record.error) this.charge(record, 256 + JSON.stringify(record.error).length * 2);
        fault =
          span.inner ??
          (failed.fault && failed.error ? { error: failed.error, origin: record } : undefined);
      }
      span.inner = undefined;
      const parent = Option.getOrUndefined(span.parent);
      const waiting =
        parent instanceof RecordedSpan && parent.record.end === undefined ? parent : undefined;
      if (waiting) {
        // Whoever called this decides whether the failure matters.
        if (fault) waiting.inner = fault;
        return;
      }
      record.entry = true;
      if (this.recent[record.id % MAX_RECENT] !== record) this.charge(record, 0);
      this.openEntries.delete(record);
      if (fault) this.request({ reason: "failed", record, fault });
      if (record.outcome === "interrupted" || this.isLong(record.name)) return;
      const ms = end - record.start;
      if (ms >= this.durations.slowAfter(record.name) && !fault)
        this.request({ reason: "slow", record, usualMs: this.durations.usual(record.name) });
      this.durations.add(record.name, ms);
    } catch {
      // Recording is never a reason for an operation to fail.
    }
  }

  private request(request: TraceRequest) {
    if (this.reported.has(request.record)) return;
    this.reported.add(request.record);
    this.onTrace(request);
  }

  /** A boundary caught a failure and logged it as an error, so it was not expected. */
  loggedError(span: Tracer.AnySpan | undefined, error: SafeError | undefined) {
    if (!(span instanceof RecordedSpan)) return;
    const { record } = span;
    this.request({
      reason: "logged-error",
      record,
      ...(error ? { fault: { error, origin: span.inner?.origin ?? record } } : null),
    });
  }

  /** Not a worker that runs as long as Cake does, or something meant to take long. */
  private shouldEnd({ name, request }: OperationRecord) {
    return (request || this.durations.known(name)) && !this.isLong(name);
  }

  /** Entry points that should have finished long ago. */
  checkStuck(now: number) {
    for (const record of this.openEntries) {
      if (!this.shouldEnd(record)) continue;
      const limit = Math.max(
        STUCK_LEAST_MS,
        this.durations.slowAfter(record.name) * STUCK_TIMES_SLOW,
      );
      if (now - record.start >= limit)
        this.request({ reason: "stuck", record, usualMs: this.durations.usual(record.name) });
    }
  }

  /** Newest first, at most the last five minutes. Running entries are age-exempt, not budget-exempt. */
  recentRecords(now: number): readonly OperationRecord[] {
    const since = now - RECENT_MS;
    const records = this.recent.filter(
      (record) => record && (record.end ?? Number.POSITIVE_INFINITY) >= since,
    );
    for (const record of this.openEntries)
      if (this.recent[record.id % MAX_RECENT] !== record) records.push(record);
    return records.sort((a, b) => b.start - a.start);
  }

  /** Records and times share Effect's clock, whose nanoseconds count from the Unix epoch. */
  wallTime(time: number) {
    return Math.round(time);
  }

  /** What memory still holds of one trace. */
  assembleTrace(trace: string, now: number) {
    const records = this.recentRecords(now).filter((record) => record.trace === trace);
    if (!records.length) return undefined;
    const start = earliest(records);
    const operations = records
      .map((record) => projected(record, start, now))
      .sort((a, b) => a.startMs - b.startMs || a.id - b.id);
    return { start, operations, ownTime: ownTimeOf(operations) };
  }

  /** What Cake was busy with, for a resource limit that no single operation crossed. */
  snapshot(resource: string, now: number) {
    const records = this.recentRecords(now);
    const start = Math.min(now, earliest(records));
    const longest = records
      .filter(({ entry, name }) => entry && !this.isLong(name))
      .sort((a, b) => (b.end ?? now) - b.start - ((a.end ?? now) - a.start))
      .slice(0, MAX_SAVED_OPERATIONS / 2)
      .sort((a, b) => a.start - b.start);
    const byName = summarizeByName(records.map((record) => projected(record, start, now)));
    return {
      trace: {
        reason: "resource",
        trace: randomBytes(16).toString("hex"),
        operation: resource,
        ms: rounded(now - start),
        operations: longest.map((record) => projected(record, start, now)),
        ownTime: byName.slice(0, MAX_OWN_TIMES),
        alongside: [],
      } satisfies Omit<SavedTrace, "version" | "id" | "at">,
      running: longest
        .filter(({ end }) => end === undefined)
        .slice(0, 10)
        .map(({ name, start: started }) => ({ name, ms: rounded(now - started) })),
      busiest: [
        ...new Set([
          ...byName.slice(0, 10),
          ...byName.toSorted((a, b) => b.count - a.count).slice(0, 10),
        ]),
      ],
    };
  }

  /** The trace around one operation, bounded in size. */
  assemble(
    request: TraceRequest,
    now: number,
  ): Omit<SavedTrace, "version" | "id" | "at" | "repeats"> {
    const { reason, record, fault, usualMs } = request;
    const records = this.recentRecords(now);
    const own = records.filter(({ trace }) => trace === record.trace);
    const { kept, omitted } = select(own, [record, ...(fault ? [fault.origin] : [])]);
    const start = Math.min(record.start, earliest(own));
    const until = record.end ?? now;
    const overlap = (other: OperationRecord) =>
      Math.min(other.end ?? now, until) - Math.max(other.start, record.start);
    return {
      reason,
      trace: record.trace,
      operation: record.name,
      ms: rounded(until - record.start),
      ...(usualMs === undefined ? null : { usualMs }),
      ...(fault ? { error: fault.error } : null),
      ...(fault && fault.origin !== record ? { origin: fault.origin.name } : null),
      ...(record.fields ? { fields: record.fields } : null),
      operations: kept.map((entry) => projected(entry, start, now)),
      ...(omitted ? { omitted } : null),
      ownTime: ownTimeOf(own.map((entry) => projected(entry, start, now))),
      alongside: records
        .filter(
          (other) =>
            other.entry &&
            other.trace !== record.trace &&
            this.shouldEnd(other) &&
            overlap(other) >= Math.max(1, (until - record.start) / 100),
        )
        .sort((a, b) => overlap(b) - overlap(a))
        .slice(0, MAX_NEIGHBOURS)
        .map((other) => ({
          trace: other.trace,
          name: other.name,
          startMs: rounded(other.start - start),
          ms: rounded((other.end ?? now) - other.start),
          outcome: other.outcome,
        })),
    };
  }
}

const projected = (record: OperationRecord, start: number, now: number): TraceOperation => ({
  id: record.id,
  ...(record.parent === undefined ? null : { parent: record.parent }),
  name: record.name,
  startMs: rounded(record.start - start),
  ms: rounded((record.end ?? now) - record.start),
  outcome: record.outcome,
  ...(record.fields ? { fields: record.fields } : null),
  ...(record.error ? { error: record.error } : null),
});

/**
 * Where the time went: what each operation took itself, without the operations inside it.
 * Operations inside it that ran at the same time count once.
 */
function summarizeByName(operations: readonly TraceOperation[]): readonly OwnTime[] {
  const children = Map.groupBy(operations, ({ parent }) => parent);
  const names = new Map<string, Types.Mutable<OwnTime>>();
  for (const { id, name, startMs, ms } of operations) {
    let covered = 0;
    let until = startMs;
    for (const child of (children.get(id) ?? []).toSorted((a, b) => a.startMs - b.startMs)) {
      const end = Math.min(child.startMs + child.ms, startMs + ms);
      covered += Math.max(0, end - Math.max(child.startMs, until));
      until = Math.max(until, end);
    }
    const total = names.get(name) ?? { name, count: 0, ownMs: 0, longestMs: 0 };
    total.count += 1;
    total.ownMs = rounded(total.ownMs + Math.max(0, ms - covered));
    total.longestMs = Math.max(total.longestMs, ms);
    names.set(name, total);
  }
  return [...names.values()].sort((a, b) => b.ownMs - a.ownMs);
}

const ownTimeOf = (operations: readonly TraceOperation[]) =>
  summarizeByName(operations)
    .filter(({ ownMs }) => ownMs >= 1)
    .slice(0, MAX_OWN_TIMES);

const earliest = (records: readonly OperationRecord[]) =>
  records.reduce((start, record) => Math.min(start, record.start), Number.POSITIVE_INFINITY);

/** The operations that explain the focused ones: their callers first, then failures, then time. */
function select(records: readonly OperationRecord[], focus: readonly OperationRecord[]) {
  const byId = new Map(records.map((record) => [record.id, record]));
  const kept = new Set<OperationRecord>();
  const keepWithCallers = (record: OperationRecord) => {
    const path: OperationRecord[] = [];
    let current: OperationRecord | undefined = record;
    while (current && !kept.has(current) && path.length < MAX_SAVED_OPERATIONS) {
      path.push(current);
      current = current.parent === undefined ? undefined : byId.get(current.parent);
    }
    if (kept.size + path.length <= MAX_SAVED_OPERATIONS) for (const entry of path) kept.add(entry);
  };
  for (const record of focus) keepWithCallers(record);
  const duration = ({ start, end }: OperationRecord) => (end ?? Number.POSITIVE_INFINITY) - start;
  const inside = (record: OperationRecord) => {
    let current: OperationRecord | undefined = record;
    for (let depth = 0; current && depth < 100; depth++) {
      if (current === focus[0]) return true;
      current = current.parent === undefined ? undefined : byId.get(current.parent);
    }
    return false;
  };
  const rest = records
    .map((record) => ({
      record,
      rank: (inside(record) ? 2 : 0) + (record.outcome === "failed" ? 1 : 0),
    }))
    .sort((a, b) => b.rank - a.rank || duration(b.record) - duration(a.record));
  for (const { record } of rest) keepWithCallers(record);
  return {
    kept: [...kept].sort((a, b) => a.start - b.start || a.id - b.id),
    omitted: records.length - kept.size,
  };
}

/** The first error among a log call's cause and arguments. */
export function loggedFailure(
  cause: Cause.Cause<unknown>,
  message: unknown,
): SafeError | undefined {
  const found = cause.reasons.length ? failure(cause)?.error : undefined;
  if (found) return found;
  const values = Array.isArray(message) ? message : [message];
  for (const value of values) {
    if (Cause.isCause(value)) return failure(value)?.error;
    if (value instanceof Error || (Predicate.isObject(value) && "_tag" in value))
      return safeError(value);
    // Pi's log lines hold `{ error: safeError(cause) }`, because a message can quote anything.
    if (Predicate.hasProperty(value, "error") && Predicate.isObject(value.error)) {
      const projected = Schema.decodeUnknownOption(SafeError)(value.error);
      if (Option.isSome(projected)) return projected.value;
    }
  }
  return undefined;
}
