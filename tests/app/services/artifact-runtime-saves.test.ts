import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { describe, expect } from "vitest";
import {
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
} from "../../../src/contracts/artifacts/artifact-lineage";
import { ArtifactRuntimeError } from "../../../src/contracts/artifacts/artifact-runtime";
import { ArtifactRuntime } from "../../../src/services/artifact-runtime/ArtifactRuntime";
import { ArtifactRuntimeLive } from "../../../src/services/artifact-runtime/ArtifactRuntimeLive";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { widgetRunGateFake } from "../helpers/widgetRunGate";

const lineageId = decodeArtifactLineageId("board");
const seed = { title: "Plan", count: 0 };

/**
 * Real storage, runtime and sandbox. `cake("user.saves", edits)` stands for the time that a handler
 * waits, for example for the network: the user saves these edits before the handler goes on.
 */
const setup = Effect.fn("artifactRuntimeSavesTest.setup")(function* (
  handlers: string,
  initial: Schema.Json = seed,
) {
  const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
    prefix: "cake-runtime-saves-",
  });
  let invalidations = 0;
  const dependencies = Layer.mergeAll(
    makeArtifactStorageLive(root),
    fakeClientEvents({
      sendTo: () => false,
      broadcast: (event) => {
        if (event.type === "artifact-state-invalidated") invalidations += 1;
      },
    }),
    widgetRunGateFake([[lineageId, 1]]).layer,
  );
  const services = yield* Layer.build(ArtifactRuntimeLive.pipe(Layer.provideMerge(dependencies)));
  return yield* Effect.gen(function* () {
    const storage = yield* ArtifactStorage;
    const runtime = yield* ArtifactRuntime;
    yield* storage.publish({
      lineageId,
      expectedLatestRevision: 0,
      workingDirectory: "/project",
      snapshot: {
        protocol: "cake.artifact/v1",
        id: lineageId,
        sessionId: "owner",
        revision: 1,
        kind: "widget",
        payload: {
          language: "html",
          source: "<p>Board</p>",
          brief: "Board",
          browser: { digest: "b".repeat(64) },
        },
        fallback: { markdown: "Board" },
      },
      ...(initial === null ? null : { stagedState: { expectedVersion: 0, value: initial } }),
    });
    const userSaves = Effect.fn("artifactRuntimeSavesTest.userSaves")(function* (
      changes: Record<string, Schema.Json>,
    ) {
      const { version } = yield* storage.readState(lineageId);
      yield* storage.updateState({
        lineageId,
        expectedVersion: version,
        edits: Object.entries(changes).map(([key, value]) => ({
          op: "set" as const,
          path: `/${key}`,
          value,
        })),
      });
    });
    const Changes = Schema.Record(Schema.String, Schema.Json);
    yield* runtime.setHost({
      invokeCommand: ({ command, input }) =>
        command === "network.wait"
          ? Effect.yieldNow.pipe(Effect.as(null))
          : Schema.decodeUnknownEffect(Changes)(input).pipe(
              Effect.flatMap(userSaves),
              Effect.as(null),
              Effect.mapError(
                (cause) => new ArtifactRuntimeError({ operation: "test", message: cause.message }),
              ),
            ),
    });
    const names = [...handlers.matchAll(/^ *(\w+): async/gm)].map(([, name]) => name!);
    const target = {
      lineageId,
      revision: decodeArtifactRevisionNumber(1),
      runtime: {
        source: handlers,
        tools: names.map((name) => ({
          name,
          description: name,
          inputSchema: true,
          outputSchema: true,
        })),
      },
    };
    return {
      call: (name: string, input: Schema.Json = {}) => runtime.call({ target, name, input }),
      userSaves,
      saved: () => storage.readState(lineageId),
      invalidations: () => invalidations,
    };
  }).pipe(Effect.provide(services));
});
const files = Layer.merge(NodeFileSystem.layer, NodePath.layer);

/** As widgets were published before handlers could save single paths. */
const oldStyle = `return { tools: {
  add: async ({ meanwhile }) => {
    const state = await data.read();
    if (meanwhile) await cake("user.saves", meanwhile);
    await data.write({ ...state, count: state.count + 1 });
    return state.count + 1;
  },
} };`;

describe("saves of a widget's backend logic", () => {
  it.live(
    "keep an old handler working, and tell it when the user saved between read and write",
    () =>
      Effect.gen(function* () {
        const widget = yield* setup(oldStyle);
        expect(yield* widget.call("add")).toBe(1);
        expect(yield* widget.call("add")).toBe(2);
        expect(widget.invalidations()).toBe(2);

        const error = yield* Effect.flip(widget.call("add", { meanwhile: { title: "Roadmap" } }));
        expect(error.message).toBe(
          "data.write: The saved data has changed since version 3, which this change is based on. Nothing was saved. Call data.read() for the current value, version 4, before you decide whether to repeat the change.",
        );
        expect(yield* widget.saved()).toMatchObject({
          version: 4,
          value: { title: "Roadmap", count: 2 },
        });
        expect(widget.invalidations()).toBe(2);

        // The next run reads again.
        expect(yield* widget.call("add")).toBe(3);
        expect((yield* widget.saved()).value).toEqual({ title: "Roadmap", count: 3 });
      }).pipe(Effect.provide(files)),
  );

  it.live("keep the changes of two handlers that are called at the same time", () =>
    Effect.gen(function* () {
      const widget = yield* setup(`return { tools: {
  add: async () => {
    const state = await data.read();
    await cake("network.wait");
    await data.write({ ...state, count: state.count + 1 });
  },
  rename: async () => {
    const state = await data.read();
    await cake("network.wait");
    await data.write({ ...state, title: "Roadmap" });
  },
} };`);
      yield* Effect.all([widget.call("add"), widget.call("rename"), widget.call("add")], {
        concurrency: "unbounded",
      });
      expect((yield* widget.saved()).value).toEqual({ title: "Roadmap", count: 2 });
    }).pipe(Effect.provide(files)),
  );

  it.live("refuse a second handler's value that is older than the first one's save", () =>
    Effect.gen(function* () {
      // Work that goes on after its call returned overlaps with the next call.
      const widget = yield* setup(`let finish, background;
return { tools: {
  begin: async () => {
    const { version, value } = await data.snapshot();
    background = new Promise((resolve) => { finish = resolve; })
      .then(() => data.write({ ...value, title: "Old" }, version))
      .catch((error) => error.conflict);
  },
  add: async () => {
    const state = await data.read();
    await data.write({ ...state, count: state.count + 1 });
    finish();
    return background;
  },
} };`);
      yield* widget.call("begin");
      expect(yield* widget.call("add")).toEqual({ path: null, version: 2 });
      expect((yield* widget.saved()).value).toEqual({ title: "Plan", count: 1 });
    }).pipe(Effect.provide(files)),
  );

  it.live("refuse a value that an earlier call read, until the handler reads again", () =>
    Effect.gen(function* () {
      const widget = yield* setup(`let state = await data.read();
return { tools: {
  add: async () => {
    state.count += 1;
    await data.write(state);
  },
  reload: async () => { state = await data.read(); },
} };`);
      yield* widget.call("add");
      yield* widget.call("add");
      yield* widget.userSaves({ title: "Roadmap" });
      yield* Effect.flip(widget.call("add"));
      yield* Effect.flip(widget.call("add"));
      expect((yield* widget.saved()).value).toEqual({ title: "Roadmap", count: 2 });
      yield* widget.call("reload");
      yield* widget.call("add");
      expect((yield* widget.saved()).value).toEqual({ title: "Roadmap", count: 3 });
    }).pipe(Effect.provide(files)),
  );

  it.live("save single paths beside the user's change, and refuse the same place", () =>
    Effect.gen(function* () {
      const widget = yield* setup(`return { tools: {
  add: async ({ meanwhile, thenReplace }) => {
    const state = await data.read();
    await cake("user.saves", meanwhile);
    try {
      const first = await data.update([{ op: "set", path: "/count", value: state.count + 1 }]);
      const second = await data.update([{ op: "set", path: "/count", value: state.count + 2 }]);
      if (thenReplace) await data.write({ ...state, count: 9 });
      return [first, second];
    } catch (error) {
      return { message: error.message, conflict: error.conflict };
    }
  },
} };`);
      expect(yield* widget.call("add", { meanwhile: { title: "Roadmap" } })).toEqual([
        { version: 3 },
        { version: 4 },
      ]);
      expect((yield* widget.saved()).value).toEqual({ title: "Roadmap", count: 2 });

      expect(yield* widget.call("add", { meanwhile: { count: 10 } })).toEqual({
        message: expect.stringMatching(/^data.update: \/count has changed since version 4,/),
        conflict: { path: "/count", version: 5 },
      });
      expect((yield* widget.saved()).value).toEqual({ title: "Roadmap", count: 10 });

      // The edits went through beside the new title, but the handler has not seen that title.
      expect(
        yield* widget.call("add", { meanwhile: { title: "Goals" }, thenReplace: true }),
      ).toMatchObject({ conflict: { path: null, version: 8 } });
      expect((yield* widget.saved()).value).toEqual({ title: "Goals", count: 12 });
    }).pipe(Effect.provide(files)),
  );

  it.live("start from the handler's own initial value as long as nothing is saved", () =>
    Effect.gen(function* () {
      const widget = yield* setup(
        `return { tools: {
  add: async () => data.update([{ op: "set", path: "/count", value: 1 }], 0, { title: "New", count: 0 }),
} };`,
        null,
      );
      expect(yield* widget.call("add")).toEqual({ version: 1 });
      expect((yield* widget.saved()).value).toEqual({ title: "New", count: 1 });
      // Its own earlier update is no conflict.
      expect(yield* widget.call("add")).toEqual({ version: 2 });
    }).pipe(Effect.provide(files)),
  );

  it.live("do not conflict with each other when a handler does not await them", () =>
    Effect.gen(function* () {
      const widget = yield* setup(`return { tools: {
  both: async () => {
    await Promise.all([data.write({ count: 1 }), data.write({ count: 2 })]);
  },
} };`);
      yield* widget.call("both");
      expect((yield* widget.saved()).value).toEqual({ count: 2 });
    }).pipe(Effect.provide(files)),
  );
});
