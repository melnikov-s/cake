import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Effect,
  FileSystem,
  Logger,
  Path,
  Predicate,
  Tracer,
} from "effect";
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { countDiskWrite } from "./disk-write-ledger";
import { diskDay, LOG_LIMIT_REACHED, logAdmission, logFileDay, logLimits } from "./log-budget";
import { loggedFailure, type OperationRecorder } from "./operation-recorder";
import { safeFields } from "./safe-fields";
import type { ShutdownRecord } from "./shutdown-diagnostics";

const sdkTimingWarnings = new Set<unknown>(["Slow Cake operation", "Slow Cake tool execution"]);

/** Separate synchronous receipts survive a process kill during shutdown, not power loss. */
export const makeShutdownLogWriter = (
  directory: string,
  host: "desktop" | "server",
  options?: { readonly maxFileBytes?: number; readonly console?: Pick<Console, "info" | "warn"> },
): ((record: ShutdownRecord) => void) => {
  const target = options?.console ?? console;
  const file = join(directory, `${host}-shutdown.log`);
  const maxBytes = options?.maxFileBytes ?? logLimits.shutdown;
  let warned = false;
  let day: number | undefined;
  let spent = 0;
  return (record) => {
    const line = `${JSON.stringify(record)}\n`;
    try {
      target.info("Cake shutdown", record);
    } catch {
      // A closed terminal must not prevent disk diagnostics.
    }
    try {
      const size = Buffer.byteLength(line);
      if (size > Math.min(logLimits.record, maxBytes))
        throw new Error("Shutdown diagnostic record exceeds size limit");
      const today = diskDay();
      if (day === today && spent + size > logLimits.shutdown) return;
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const current = existsSync(file) ? statSync(file) : undefined;
      const yesterday = current && day !== today && logFileDay(file) !== today;
      if (day !== today) {
        day = today;
        spent = yesterday ? 0 : (current?.size ?? 0);
      }
      if (spent + size > logLimits.shutdown) return;
      if (current && (yesterday || current.size + size > maxBytes)) {
        for (let index = logLimits.backups; index >= 1; index--) {
          const source = index === 1 ? file : `${file}.${index - 1}`;
          const destination = `${file}.${index}`;
          if (!existsSync(source)) continue;
          rmSync(destination, { force: true });
          renameSync(source, destination);
        }
      }
      spent += size;
      appendFileSync(file, line, { mode: 0o600 });
      countDiskWrite(file, line);
    } catch {
      if (!warned) {
        warned = true;
        target.warn("Cake shutdown file logging unavailable; continuing with console diagnostics");
      }
    }
  };
};

interface LogRecord {
  readonly line: string;
  readonly day: number;
}

/** Host-owned operational logs, separate from Pi's transcript authority. */
export const makeBackendLoggingLive = (
  directory: string,
  host: "desktop" | "server",
  options?: {
    readonly console?: Pick<Console, "warn">;
    readonly maxFileBytes?: number;
    readonly dailyBytes?: number;
    readonly recorder?: OperationRecorder;
  },
) => {
  const target = options?.console ?? console;
  const consoleLogger = Logger.withConsoleLog(Logger.formatLogFmt);
  const fileLogger = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fiber = yield* Effect.fiber;
    const clock = yield* Clock.Clock;
    const file = path.join(directory, `${host}.log`);
    const maxBytes = options?.maxFileBytes ?? logLimits.operational;
    const dailyBytes = options?.dailyBytes ?? logLimits.operational;
    const warn = target.warn.bind(target);
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const current = (yield* fs.exists(file)) ? yield* fs.stat(file) : undefined;
    let bytes = Number(current?.size ?? 0);
    let day = current ? logFileDay(file) : undefined;
    // Counted when a line is accepted, so that waiting lines are included.
    let spent = bytes;
    let spentDay = day;
    let pending = 0;
    const admit = logAdmission();
    const noticeDays = new Map<"routine" | "all", number>();

    const rotate = Effect.fn("BackendLogging.rotate")(function* () {
      for (let index = logLimits.backups; index >= 1; index--) {
        const source = index === 1 ? file : `${file}.${index - 1}`;
        const destination = `${file}.${index}`;
        if (!(yield* fs.exists(source))) continue;
        if (yield* fs.exists(destination)) yield* fs.remove(destination);
        yield* fs.rename(source, destination);
      }
      bytes = 0;
    });
    const write = Effect.fn("BackendLogging.write")(
      function* (records: LogRecord[]) {
        pending = 0;
        let chunk = "";
        const append = Effect.fnUntraced(function* () {
          if (!chunk) return;
          yield* fs.writeFileString(file, chunk, { flag: "a", mode: 0o600 });
          countDiskWrite(file, chunk);
          chunk = "";
        });
        for (const { line, day: today } of records) {
          const size = Buffer.byteLength(line);
          // By the time in the line, not of this write: a file holds exactly one day.
          if (day !== today) {
            yield* append();
            if (bytes) yield* rotate();
            day = today;
          }
          if (bytes + size > maxBytes) {
            yield* append();
            yield* rotate();
          }
          chunk += line;
          bytes += size;
        }
        yield* append();
      },
      Effect.uninterruptible,
      Effect.catch((error) => Effect.sync(() => warn("Cake diagnostic log write failed", error))),
    );
    // Logger.batched serializes flushes and drains on scope close. Bound its input, not
    // just its output. A slow disk can hold one more in-flight chunk of the same size.
    const batched = yield* Logger.batched(
      Logger.make<LogRecord, LogRecord>(({ message }) => message),
      {
        window: "250 millis",
        flush: write,
      },
    );
    const record = Logger.make<unknown, void>((event) => {
      try {
        const span = Context.getOrUndefined(event.fiber.context, Tracer.ParentSpan);
        const [first, data] = Arr.ensure(event.message);
        const error = loggedFailure(event.cause, event.message);
        if (
          (event.logLevel === "Error" || event.logLevel === "Fatal") &&
          !Cause.hasInterruptsOnly(event.cause)
        )
          options?.recorder?.loggedError(span, error);
        const level = event.logLevel.toUpperCase();
        const title =
          Predicate.isString(first) && first.length <= 200 && !/[\n\r/\\]/.test(first)
            ? first
            : undefined;
        const fields = Predicate.isObject(data) ? (safeFields(data) ?? {}) : {};
        if (!admit(title, fields, level, event.date.getTime())) return;
        const metadata =
          // Resource monitors already build their own nested metadata (including
          // counts per redacted file label). Do not flatten it into chat-facing fields.
          title === "Excessive resource use"
            ? data
            : sdkTimingWarnings.has(title) &&
                Predicate.hasProperty(data, "call") &&
                Predicate.isString(data.call) &&
                /^[\w-]{1,64}$/.test(data.call)
              ? { ...fields, call: data.call }
              : fields;
        const timestamp = event.date.toISOString();
        let line =
          JSON.stringify({
            timestamp,
            level,
            message: [title, metadata],
            event: title,
            trace: span?.traceId,
            operation: span?._tag === "Span" ? span.name : undefined,
            error,
          }) + "\n";
        const limit = Math.min(logLimits.record, maxBytes);
        if (Buffer.byteLength(line) > limit || (Predicate.isString(first) && first.length > 200))
          line =
            JSON.stringify({
              timestamp,
              level: "WARN",
              message: "Diagnostic record omitted: size limit exceeded",
            }) + "\n";
        const size = Buffer.byteLength(line);
        // Leave room for exits, state transitions and failures after routine traffic.
        const important = level !== "INFO" || /^(Agent process |Session |Merge )/.test(title ?? "");
        const today = diskDay(event.date.getTime());
        if (spentDay !== today) {
          spentDay = today;
          spent = 0;
        }
        const add = (text: string) => {
          const added = Buffer.byteLength(text);
          pending += added;
          spent += added;
          batched.log({ ...event, message: { line: text, day: today } });
        };
        const fits = (added: number, share: number) => spent + added <= dailyBytes * share;
        if (!fits(size + logLimits.notice, important ? 1 : 0.75)) {
          // Without this line, the silence that follows reads as "nothing went wrong".
          const missing = important ? "all" : "routine";
          if (noticeDays.get(missing) === today) return;
          noticeDays.set(missing, today);
          const notice =
            JSON.stringify({
              timestamp,
              level: "WARN",
              message: [LOG_LIMIT_REACHED, { routineOnly: !important }],
              event: LOG_LIMIT_REACHED,
            }) + "\n";
          // The routine notice must leave room for the other one.
          if (fits(Buffer.byteLength(notice) + (important ? 0 : logLimits.notice), 1)) add(notice);
          return;
        }
        if (size > limit || pending + size > logLimits.pending) return;
        add(line);
      } catch {
        // Bad getters and cyclic data must not turn logging into a backend failure.
      }
    });
    const previousWarn = target.warn;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        target.warn = (...args: unknown[]) => {
          warn(...args);
          if (sdkTimingWarnings.has(args[0]))
            record.log({
              message: args,
              logLevel: "Warn",
              cause: Cause.empty,
              fiber,
              date: new Date(clock.currentTimeMillisUnsafe()),
            });
        };
      }),
      () =>
        Effect.sync(() => {
          target.warn = previousWarn;
        }),
    );
    return Logger.make((event) => {
      consoleLogger.log(event);
      record.log(event);
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        target.warn("Cake file logging unavailable; continuing with console logging", error);
        return consoleLogger;
      }),
    ),
  );
  return Logger.layer([fileLogger]);
};
