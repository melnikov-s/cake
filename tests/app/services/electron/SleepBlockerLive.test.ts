import { it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import { beforeEach, expect, vi } from "vitest";
import { SleepBlocker } from "../../../../src/services/electron/SleepBlocker";
import { makeSleepBlockerLive } from "../../../../src/services/electron/SleepBlockerLive";

const native = vi.hoisted(() => ({
  start: vi.fn<(type: string) => number>(() => 7),
  stop: vi.fn<(id: number) => void>(),
}));
vi.mock("electron", () => ({ powerSaveBlocker: native }));

beforeEach(() => vi.clearAllMocks());

it.effect("holds one system blocker for the scope, and lets the display turn off", () =>
  Effect.gen(function* () {
    const blocker = yield* SleepBlocker;
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* blocker.hold();
        expect(native.start.mock.calls).toEqual([["prevent-app-suspension"]]);
        expect(native.stop).not.toHaveBeenCalled();
      }),
    );
    expect(native.stop.mock.calls).toEqual([[7]]);
  }).pipe(Effect.provide(makeSleepBlockerLive({ whenReady: () => Promise.resolve() }))),
);

it.effect("waits until Electron is ready", () =>
  Effect.gen(function* () {
    const ready = Promise.withResolvers<void>();
    const held = yield* Deferred.make<void>();
    yield* Effect.flatMap(SleepBlocker, (blocker) => blocker.hold()).pipe(
      Effect.andThen(Deferred.succeed(held, undefined)),
      Effect.provide(makeSleepBlockerLive({ whenReady: () => ready.promise })),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    expect(native.start).not.toHaveBeenCalled();
    ready.resolve();
    yield* Deferred.await(held);
    expect(native.start).toHaveBeenCalledOnce();
  }),
);
