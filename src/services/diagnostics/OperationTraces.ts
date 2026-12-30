import { createHash, randomBytes } from "node:crypto";
import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Queue,
  Schedule,
  Schema,
  Semaphore,
  Tracer,
} from "effect";
import { SavedTrace, type OwnTime } from "../../contracts/diagnostics/saved-trace";
import { countDiskWrite } from "./disk-write-ledger";
import { OperationRecorder, type TraceRequest } from "./operation-recorder";

const HOUR = 60 * 60_000;
/** One problem, however often it repeats, is saved once an hour. */
const SAME_PROBLEM_MS = HOUR;
const MAX_PER_HOUR = 12;
const MAX_PER_DAY = 48;
const MAX_FILES = 60;
const MAX_FILE_BYTES = 64 * 1_024;
const MAX_REPEAT_COUNTS = 500;
/** `20261226T102030123-1a2b3c4d-9f3e`: when, which problem, and a random part. */
const fileName = /^(\d{8}T\d{9}Z)-([0-9a-f]{8})-[0-9a-f]{4}\.json$/;
const Stored = Schema.fromJsonString(SavedTrace);

interface StoredFile {
  readonly id: string;
  readonly at: number;
  readonly problem: string;
}

const compactTime = (at: number) => new Date(at).toISOString().replace(/[-:.]/g, "");
const parseTime = (text: string) =>
  Date.parse(
    text.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/, "$1-$2-$3T$4:$5:$6.$7Z"),
  );
const problemOf = ({ reason, record, fault }: TraceRequest) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        reason === "stuck" ? "slow" : reason === "logged-error" ? "failed" : reason,
        record.name,
        fault?.origin.name,
        fault?.error.type,
        fault?.error.code,
        fault?.error.at?.[0],
      ]),
    )
    .digest("hex")
    .slice(0, 8);

interface ResourceSnapshot {
  readonly savedTrace?: string;
  readonly running: readonly { readonly name: string; readonly ms: number }[];
  readonly busiest: readonly OwnTime[];
}

interface OperationTracesService {
  readonly recorder: OperationRecorder;
  /** Newest first. */
  readonly saved: (since: number) => Effect.Effect<readonly SavedTrace[]>;
  readonly read: (id: string) => Effect.Effect<SavedTrace | undefined>;
  /** Saves the longest operations of the last minutes when Cake used too much of something. */
  readonly saveForResource: (resource: string) => Effect.Effect<ResourceSnapshot>;
}

/**
 * What Cake did in the last minutes, and the saved traces of what went wrong. Like Effect's own
 * tracer, it is always there and records nothing until a host turns it on.
 */
export const OperationTraces = Context.Reference<OperationTracesService>(
  "cake/services/diagnostics/OperationTraces",
  {
    defaultValue: () => ({
      recorder: new OperationRecorder(),
      saved: () => Effect.succeed([]),
      read: () => Effect.undefined,
      saveForResource: () => Effect.succeed({ running: [], busiest: [] }),
    }),
  },
);

/**
 * Saves traces to one small file each, so that a save never rewrites another. The files' names
 * are the only memory of what was saved: the limits hold across restarts and crash loops.
 */
export const makeOperationTracesLive = (directory: string, recorder: OperationRecorder) =>
  Layer.effect(
    OperationTraces,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const requests = yield* Queue.sliding<TraceRequest>(16);
      const repeats = new Map<string, number>();
      let files: readonly StoredFile[] = yield* fs.readDirectory(directory).pipe(
        Effect.orElseSucceed((): string[] => []),
        Effect.map((names) =>
          names
            .flatMap((name): StoredFile[] => {
              const [, at, problem] = fileName.exec(name) ?? [];
              return at && problem
                ? [{ id: name.slice(0, -".json".length), at: parseTime(at), problem }]
                : [];
            })
            .sort((a, b) => b.at - a.at),
        ),
      );
      const file = (id: string) => path.join(directory, `${id}.json`);

      const allowed = (problem: string, now: number) => {
        const recent = files.filter(({ at }) => at > now - 24 * HOUR);
        return (
          recent.length < MAX_PER_DAY &&
          recent.filter(({ at }) => at > now - HOUR).length < MAX_PER_HOUR &&
          !recent.some((entry) => entry.problem === problem && entry.at > now - SAME_PROBLEM_MS)
        );
      };

      const lock = yield* Semaphore.make(1);
      const write = Effect.fn("OperationTraces.write")(function* (
        assemble: (now: number) => Omit<SavedTrace, "id" | "at" | "version" | "repeats">,
        problem: string,
      ) {
        const now = yield* Clock.currentTimeMillis;
        if (!allowed(problem, now)) {
          if (repeats.has(problem) || repeats.size < MAX_REPEAT_COUNTS)
            repeats.set(problem, (repeats.get(problem) ?? 0) + 1);
          return undefined;
        }
        const trace = assemble(now);
        const id = `${compactTime(now)}-${problem}-${randomBytes(2).toString("hex")}`;
        const repeated = repeats.get(problem);
        let saved: SavedTrace = {
          version: 1,
          id,
          at: new Date(now).toISOString(),
          ...trace,
          ...(repeated ? { repeats: repeated } : null),
        };
        let content = JSON.stringify(saved);
        while (Buffer.byteLength(content) > MAX_FILE_BYTES && saved.operations.length) {
          const kept = saved.operations.slice(0, Math.floor(saved.operations.length / 2));
          saved = {
            ...saved,
            omitted: (saved.omitted ?? 0) + saved.operations.length - kept.length,
            operations: kept,
          };
          content = JSON.stringify(saved);
        }
        if (Buffer.byteLength(content) > MAX_FILE_BYTES) return undefined;
        // Counted before writing: a full disk must not lead to one attempt per failure.
        files = [{ id, at: now, problem }, ...files];
        repeats.delete(problem);
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
        yield* fs.writeFileString(file(id), content, { mode: 0o600 });
        countDiskWrite(file(id), content);
        for (const old of files.slice(MAX_FILES))
          yield* fs.remove(file(old.id), { force: true }).pipe(Effect.ignore);
        files = files.slice(0, MAX_FILES);
        yield* Effect.logInfo("Saved an operation trace", {
          savedTrace: id,
          trace: saved.trace,
          reason: saved.reason,
          operation: saved.operation,
          durationMs: saved.ms,
        });
        return id;
      }, lock.withPermit);

      const save = Effect.fn("OperationTraces.save")(
        function* (request: TraceRequest) {
          const problem = problemOf(request);
          yield* write((now) => recorder.assemble(request, now), problem);
        },
        Effect.catchCause((cause) => Effect.logWarning("Could not save an operation trace", cause)),
      );

      // Saving happens in its own fiber, and is not itself recorded.
      yield* Queue.take(requests).pipe(
        // Operations that ran alongside may finish first and complete the picture.
        Effect.tap(() => Effect.sleep("250 millis")),
        Effect.flatMap(save),
        Effect.forever,
        Effect.withTracerEnabled(false),
        Effect.forkScoped,
      );
      yield* Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => Effect.sync(() => recorder.checkStuck(now))),
        Effect.repeat(Schedule.spaced("30 seconds")),
        Effect.withTracerEnabled(false),
        Effect.forkScoped,
      );
      recorder.onTrace = (request) => {
        Queue.offerUnsafe(requests, request);
      };
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          recorder.onTrace = () => undefined;
          for (const request of yield* Queue.clear(requests)) yield* save(request);
        }).pipe(Effect.withTracerEnabled(false)),
      );

      const read = Effect.fn("OperationTraces.read")(function* (id: string) {
        if (!files.some((entry) => entry.id === id)) return undefined;
        return yield* fs.readFileString(file(id)).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Stored)),
          Effect.catch((error) =>
            Effect.logWarning("Could not read a saved trace", { savedTrace: id }, error).pipe(
              Effect.as(undefined),
            ),
          ),
        );
      });

      return {
        recorder,
        read,
        saved: Effect.fn("OperationTraces.saved")(function* (since) {
          const traces = yield* Effect.forEach(
            files.filter(({ at }) => at >= since),
            ({ id }) => read(id),
            { concurrency: 8 },
          );
          return traces.filter((trace) => trace !== undefined);
        }),
        saveForResource: Effect.fn("OperationTraces.saveForResource")(function* (resource) {
          const now = yield* Clock.currentTimeMillis;
          const { trace, running, busiest } = recorder.snapshot(resource, now);
          const problem = createHash("sha256").update(resource).digest("hex").slice(0, 8);
          const savedTrace = yield* write(() => trace, problem).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not save an operation trace", cause).pipe(
                Effect.as(undefined),
              ),
            ),
          );
          return { ...(savedTrace ? { savedTrace } : null), running, busiest };
        }),
      };
    }),
  );

/** Records every named operation below it. */
export const recordOperations = (recorder: OperationRecorder) =>
  Layer.succeed(Tracer.Tracer, recorder.tracer);
