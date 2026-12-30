import { it } from "@effect/vitest";
import { Context, Effect } from "effect";
import { expect } from "vitest";
import { OperationRecorder } from "../../../src/services/diagnostics/operation-recorder";
import { recordOperations } from "../../../src/services/diagnostics/OperationTraces";
import { carryOperation, runInOperationWith } from "../../../src/utils/promise-operation";

class Setting extends Context.Service<Setting, string>()("test/Setting") {}

it.effect("what promise code starts belongs to the operation that called it", () => {
  const recorder = new OperationRecorder();
  return Effect.gen(function* () {
    // An agent's tools keep the context from when its session opened.
    const tool = yield* Effect.context<Setting>().pipe(
      Effect.map(runInOperationWith),
      Effect.withSpan("openSession"),
    );
    const agent = (name: string) => async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      return tool(Effect.withSpan(Setting, name));
    };
    const turn = (name: string) =>
      Effect.flatMap(carryOperation, (carry) =>
        Effect.tryPromise(() => carry(agent(`${name}.tool`))),
      ).pipe(Effect.withSpan(name));
    expect(yield* Effect.all([turn("a"), turn("b")], { concurrency: 2 })).toEqual(["kept", "kept"]);
    yield* Effect.promise(agent("outside.tool"));

    const records = recorder.recentRecords(0);
    const traceOf = (name: string) => records.find((record) => record.name === name)!.trace;
    expect(traceOf("a.tool")).toBe(traceOf("a"));
    expect(traceOf("b.tool")).toBe(traceOf("b"));
    expect(new Set(["a", "b", "openSession", "outside.tool"].map(traceOf)).size).toBe(4);
  }).pipe(Effect.provideService(Setting, "kept"), Effect.provide(recordOperations(recorder)));
});
