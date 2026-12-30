import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, PlatformError, Schema, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";
import { CakeRpc } from "../../../../src/ipc/protocol/CakeRpc";
import { NativePreviewTunnelRpc } from "../../../../src/ipc/protocol/NativePreviewTunnelRpc";
import {
  isLongOperation,
  longOperations,
} from "../../../../src/services/diagnostics/long-operations";
import {
  OperationRecorder,
  type TraceRequest,
} from "../../../../src/services/diagnostics/operation-recorder";
import { piSdkError } from "../../../../src/services/pi/PiSdkError";
import { internalError } from "../../../../src/services/worktrees/WorktreeRefused";

class RefusedError extends Schema.TaggedError<RefusedError>()("RefusedError", {
  operation: Schema.String,
  message: Schema.String,
}) {}
class ThingStorageError extends Schema.TaggedError<ThingStorageError>()("ThingStorageError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

const recording = (isLong?: (name: string) => boolean) => {
  const requests: TraceRequest[] = [];
  const recorder = new OperationRecorder({
    ...(isLong ? { isLong } : null),
    onTrace: (request) => requests.push(request),
  });
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.provideService(Tracer.Tracer, recorder.tracer), Effect.exit);
  return { requests, recorder, run };
};

it.effect("keeps a fixed number of operations, however many run", () =>
  Effect.gen(function* () {
    const { recorder, run } = recording();
    yield* run(Effect.void.pipe(Effect.withSpan("busy"), Effect.repeat({ times: 30_000 })));
    expect(recorder.recentRecords(0)).toHaveLength(16_384);
  }),
);

it.effect("evicts metadata-heavy records by charge before the count limit", () =>
  Effect.gen(function* () {
    const { recorder, run } = recording();
    const step = Effect.annotateCurrentSpan({
      sessionId: "a".repeat(160),
      started: "b".repeat(700),
      attempt: 1,
    }).pipe(Effect.withSpan("Busy.session"));
    yield* run(step.pipe(Effect.repeat({ times: 20_000 })));
    const recent = recorder.recentRecords(0);
    expect(recent.length).toBeLessThan(4000);
    expect(recent[0]?.fields?.sessionId).toBe("a".repeat(160));
    expect(recorder.retainedBytes).toBeLessThanOrEqual(5_632 * 1024);
    expect(recent.reduce((size, record) => size + record.bytes, 0)).toBe(recorder.retainedBytes);
  }),
);

it.effect("forgets operations after five minutes, but not one that still runs", () =>
  Effect.gen(function* () {
    const { recorder, run } = recording();
    yield* run(Effect.void.pipe(Effect.withSpan("finished")));
    const running = yield* run(Effect.never.pipe(Effect.withSpan("running"))).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("6 minutes");
    expect(recorder.recentRecords(6 * 60_000).map(({ name }) => name)).toEqual(["running"]);
    yield* Fiber.interrupt(running);
  }),
);

describe("which failures ask for a trace", () => {
  const permission = PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "writeFile",
  });
  const missing = PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method: "readFile",
  });
  const refused = new RefusedError({ operation: "open", message: "Pick a project first" });

  it.effect.each<
    readonly [
      string,
      Effect.Effect<
        void,
        RefusedError | ReturnType<typeof internalError> | PlatformError.PlatformError
      >,
    ]
  >([
    ["success", Effect.void],
    ["cancellation", Effect.interrupt],
    ["a refused request", Effect.fail(refused)],
    ["a refusal by the merge queue", Effect.fail(internalError("Commit your changes first"))],
    ["a missing file", Effect.fail(missing)],
    [
      "a storage failure that the caller handled",
      Effect.fail(permission).pipe(Effect.withSpan("inner"), Effect.ignore),
    ],
    [
      "a defect that the caller handled before refusing",
      Effect.die("x").pipe(
        Effect.withSpan("inner"),
        Effect.catchDefect(() => Effect.void),
        Effect.withSpan("handler"),
        Effect.andThen(Effect.fail(refused)),
      ),
    ],
  ])("not %s", ([, effect]) =>
    Effect.gen(function* () {
      const { requests, run } = recording();
      yield* run(Effect.asVoid(effect).pipe(Effect.withSpan("entry")));
      expect(requests).toEqual([]);
    }),
  );

  it.effect.each<
    readonly [
      string,
      Effect.Effect<
        void,
        | RefusedError
        | ThingStorageError
        | PlatformError.PlatformError
        | ReturnType<ReturnType<typeof piSdkError>>
      >,
      string,
      string,
    ]
  >([
    ["a defect", Effect.die(new TypeError("boom")), "TypeError", "entry"],
    ["a system error", Effect.fail(permission), "PlatformError", "entry"],
    [
      "a storage error",
      Effect.fail(new ThingStorageError({ operation: "save", message: "disk" })),
      "ThingStorageError",
      "entry",
    ],
    [
      "a plain exception that a typed error says it came from",
      Effect.fail(piSdkError("inspect")(new TypeError("boom"))),
      "PiSdkError",
      "entry",
    ],
    [
      "a system error that callers turned into a refusal",
      Effect.fail(permission).pipe(
        Effect.withSpan("inner"),
        Effect.mapError(() => refused),
      ),
      "PlatformError",
      "inner",
    ],
  ])("%s", ([, effect, type, origin]) =>
    Effect.gen(function* () {
      const { requests, run } = recording();
      yield* run(Effect.asVoid(effect).pipe(Effect.withSpan("entry")));
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        reason: "failed",
        record: { name: "entry", outcome: "failed" },
        fault: { error: { type }, origin: { name: origin } },
      });
    }),
  );

  it.effect("work that outlives the request that started it", () =>
    Effect.gen(function* () {
      const { requests, run } = recording();
      const gate = yield* Deferred.make<void>();
      let background: Fiber.Fiber<unknown, unknown> | undefined;
      yield* run(
        Effect.gen(function* () {
          background = yield* Deferred.await(gate).pipe(
            Effect.andThen(Effect.die("late")),
            Effect.withSpan("background"),
            Effect.forkDetach({ startImmediately: true }),
          );
        }).pipe(Effect.withSpan("request")),
      );
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.await(background!);
      expect(requests.map(({ record }) => record.name)).toEqual(["background"]);
      expect(requests[0]!.record.trace).toMatch(/^[0-9a-f]{32}$/);
    }),
  );
});

describe("slow operations", () => {
  const lasting = (name: string, duration: `${number} millis`) =>
    // test-time: virtual — TestClock supplies span duration, including an operation that is still running.
    Effect.sleep(duration).pipe(Effect.withSpan(name));

  it.effect("are measured against what the same operation usually takes", () =>
    Effect.gen(function* () {
      const { requests, run } = recording();
      const go = (name: string, ms: number) =>
        run(lasting(name, `${ms} millis`)).pipe(
          Effect.forkChild({ startImmediately: true }),
          Effect.tap(TestClock.adjust(`${ms} millis`)),
          Effect.flatMap(Fiber.join),
        );
      yield* Effect.forEach(Array.from({ length: 25 }), () => go("quick", 20));
      yield* Effect.forEach(Array.from({ length: 25 }), () => go("heavy", 3_000));
      expect(requests).toEqual([]);
      yield* go("quick", 2_100);
      yield* go("heavy", 4_500);
      yield* go("new", 4_900);
      expect(requests).toMatchObject([{ reason: "slow", record: { name: "quick" }, usualMs: 32 }]);
      yield* go("another", 5_100);
      expect(requests.map(({ record }) => record.name)).toEqual(["quick", "another"]);
    }),
  );

  it.effect("are not reported when they are meant to be long or were cancelled", () =>
    Effect.gen(function* () {
      const { requests, recorder, run } = recording(
        isLongOperation(new Set(["application.observeState"])),
      );
      const fibers = yield* Effect.forEach(
        [
          "CakeRpcServer.application.observeState",
          "BackendRpcServer.managedWorktrees.create-worktree",
          "cancelled",
        ],
        (name) =>
          run(lasting(name, "600000 millis")).pipe(Effect.forkChild({ startImmediately: true })),
      );
      yield* TestClock.adjust("20 seconds");
      yield* Fiber.interrupt(fibers[2]!);
      yield* TestClock.adjust("5 minutes");
      recorder.checkStuck(320_000);
      yield* TestClock.adjust("10 minutes");
      expect(requests).toEqual([]);
    }),
  );

  it.effect("are reported once while they are stuck", () =>
    Effect.gen(function* () {
      const { requests, recorder, run } = recording();
      const fiber = yield* run(
        Effect.all(
          [
            Effect.never.pipe(Effect.withSpan("hanging", { kind: "server" })),
            // Runs as long as Cake does.
            Effect.never.pipe(Effect.withSpan("Worker.run")),
          ],
          { concurrency: 2 },
        ),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      recorder.checkStuck(59_000);
      expect(requests).toEqual([]);
      recorder.checkStuck(61_000);
      recorder.checkStuck(91_000);
      expect(requests).toMatchObject([{ reason: "stuck", record: { name: "hanging" } }]);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

it.effect("a loop gets traces of its own once its starter is long gone", () =>
  Effect.gen(function* () {
    const { recorder, run } = recording();
    const pass = Effect.void.pipe(Effect.withSpan("Loop.pass"));
    yield* run(
      // test-time: virtual — TestClock supplies span duration, including an operation that is still running.
      Effect.sleep("30 seconds").pipe(
        Effect.andThen(pass),
        Effect.repeat({ times: 2 }),
        Effect.forkDetach({ startImmediately: true }),
        Effect.withSpan("starter"),
      ),
    );
    yield* TestClock.adjust("2 minutes");
    const traces = recorder.recentRecords(0).map(({ name, trace }) => ({ name, trace }));
    const starter = traces.find(({ name }) => name === "starter")!.trace;
    expect(traces).toHaveLength(4);
    expect(traces.filter(({ trace }) => trace === starter)).toHaveLength(3);
  }),
);

it("lists only requests that exist as meant to be long", () => {
  const known = new Set([...CakeRpc.requests.keys(), ...NativePreviewTunnelRpc.requests.keys()]);
  expect([...longOperations].filter((name) => name.includes(".") && !known.has(name))).toEqual([
    "AgentControl.invoke",
  ]);
});

it.effect("a failure inside recording stays out of the operation", () =>
  Effect.gen(function* () {
    const recorder = new OperationRecorder({
      onTrace: () => {
        throw new Error("recording broke");
      },
    });
    const exit = yield* Effect.die("original").pipe(
      Effect.withSpan("entry"),
      Effect.provideService(Tracer.Tracer, recorder.tracer),
      Effect.exit,
    );
    expect(exit).toMatchObject({ _tag: "Failure", cause: { reasons: [{ defect: "original" }] } });
    const hostile = {
      get _tag() {
        throw new Error("no");
      },
    };
    expect(
      yield* Effect.fail(hostile).pipe(
        Effect.withSpan("entry"),
        Effect.provideService(Tracer.Tracer, recorder.tracer),
        Effect.flip,
      ),
    ).toBe(hostile);
  }),
);
