import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { CakeEvent } from "../../../src/contracts/application/cake-rpc-contract";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import * as artifactState from "../../../src/domain/artifacts/artifactState";
import * as workflows from "../../../src/domain/artifacts/artifactWorkflows";
import * as widgetCommands from "../../../src/domain/artifacts/widgetCommands";
import { prepareWidgetCommands } from "../../../src/services/pi/live/WidgetCommandSandbox";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";

const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("board");
const source = `
const at = (state, id) => state.notes.findIndex((note) => note.id === id);
const input = { type: "object", required: ["id"], properties: { id: { type: "string" }, x: { type: "number" }, text: { type: "string" } } };
return {
  read: { description: "Read a note", inputSchema: input, run: (state, { id }) => ({ result: state.notes[at(state, id)] ?? null }) },
  move: {
    description: "Move a note",
    inputSchema: { ...input, required: ["id", "x"] },
    run: (state, { id, x }) => ({ edits: [{ op: "set", path: "/notes/" + at(state, id) + "/x", value: x }], result: { was: state.notes[at(state, id)].x } }),
  },
  add: { description: "Add a note", inputSchema: input, run: (_state, { id }) => ({ edits: [{ op: "set", path: "/notes/-", value: { id } }] }) },
  half: {
    description: "Two edits, one of them wrong",
    inputSchema: {},
    run: () => ({ edits: [{ op: "set", path: "/notes/0/x", value: 9 }, { op: "set", path: "/missing/x", value: 1 }] }),
  },
};`;
const initial = {
  notes: [
    { id: "a", x: 1, text: "A" },
    { id: "b", x: 2, text: "B" },
  ],
};

type State = { notes: { id: string; x?: number; text?: string }[] };
const save = (change: (state: State) => State) =>
  Effect.gen(function* () {
    const { version, value } = yield* (yield* ArtifactStorage).readState(lineageId);
    yield* (yield* ArtifactStorage).replaceState({
      lineageId,
      expectedVersion: version,
      value: change(value as unknown as State),
    });
  });

/** Real storage and sandbox. No window is connected, so the widget is open nowhere. */
const onBoard = <A, E, R>(
  use: (board: {
    /** Runs right after the command's next read of the state, as a save of somebody else. */
    readonly meanwhile: (...saves: ReadonlyArray<ReturnType<typeof save>>) => void;
    readonly events: readonly CakeEvent[];
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const events: CakeEvent[] = [];
    const waiting: ReturnType<typeof save>[] = [];
    const storage = Layer.effect(
      ArtifactStorage,
      Effect.map(ArtifactStorage, (real) =>
        ArtifactStorage.of({
          ...real,
          readState: (id) =>
            Effect.tap(real.readState(id), () =>
              (waiting.shift() ?? Effect.void).pipe(
                Effect.provideService(ArtifactStorage, real),
                Effect.orDie,
              ),
            ),
        }),
      ),
    ).pipe(Layer.provide(makeArtifactStorageLive(root)));
    const layer = Layer.mergeAll(
      storage,
      fakeApplicationState({ snapshot: defaultApplicationState }),
      fakeSessionFamilyStorage({
        withMemberLock: (_id, effect) => effect,
        familyForMember: () => Effect.succeed(undefined),
      }),
      fakeClientEvents({
        sendTo: () => true,
        broadcast: (event) => {
          events.push(event);
        },
      }),
    );
    return yield* Effect.gen(function* () {
      yield* workflows.create({
        sessionId: "owner",
        lineageId,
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
            commands: yield* prepareWidgetCommands(source),
          },
          fallback: { markdown: "Board" },
        },
        stagedState: { expectedVersion: 0, value: initial },
      });
      return yield* use({ meanwhile: (...saves) => void waiting.push(...saves), events });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));
const call = (
  name: string,
  input: Schema.Json,
  more: { readonly sessionId?: string; readonly expectedVersion?: number } = {},
) => widgetCommands.call({ sessionId: "owner", lineageId, name, input, ...more });
const saved = Effect.flatMap(ArtifactStorage, (storage) => storage.readState(lineageId));

it.live("reads and changes a widget that is open nowhere, and tells open copies about it", () =>
  onBoard(({ events }) =>
    Effect.gen(function* () {
      expect(yield* widgetCommands.list("owner", lineageId)).toHaveLength(4);
      expect(yield* call("read", { id: "b" })).toEqual({
        version: 1,
        saved: false,
        result: { id: "b", x: 2, text: "B" },
      });
      expect(events).toEqual([]);
      expect(yield* call("move", { id: "b", x: 7 }, { expectedVersion: 1 })).toEqual({
        version: 2,
        saved: true,
        result: { was: 2 },
      });
      expect(yield* saved).toMatchObject({ version: 2, value: { notes: [{ x: 1 }, { x: 7 }] } });
      expect(events).toEqual([{ type: "artifact-state-invalidated", lineageId }]);
    }),
  ),
);

it.live("saves nothing when an edit, the input or the version is wrong", () =>
  onBoard(() =>
    Effect.gen(function* () {
      const before = yield* saved;
      expect((yield* Effect.flip(call("half", {}))).message).toContain("Nothing was saved");
      expect((yield* Effect.flip(call("move", { id: "a", x: "left" }))).message).toContain(
        "must be number",
      );
      expect(
        (yield* Effect.flip(call("move", { id: "a", x: 5 }, { expectedVersion: 3 })))._tag,
      ).toBe("ArtifactStateConflict");
      expect(yield* saved).toEqual(before);
    }),
  ),
);

it.live("gives a session without access to the widget nothing", () =>
  onBoard(() =>
    Effect.gen(function* () {
      const before = yield* saved;
      for (const sessionId of ["stranger", undefined]) {
        const request = { sessionId, lineageId, name: "read", input: { id: "a" } };
        const denied = yield* Effect.flip(widgetCommands.call(request));
        expect(["ArtifactNotLinked", "ArtifactStateError"]).toContain(denied._tag);
        yield* Effect.flip(
          widgetCommands.call({ ...request, name: "move", input: { id: "a", x: 9 } }),
        );
        expect(yield* widgetCommands.list(sessionId, lineageId)).toEqual([]);
        // The name is still known, so that the caller learns the reason.
        expect(yield* widgetCommands.has(sessionId, lineageId, "read")).toBe(true);
      }
      expect(yield* saved).toEqual(before);
    }),
  ),
);

it.live("keeps edits that somebody saves while a command runs", () =>
  onBoard(({ meanwhile }) =>
    Effect.gen(function* () {
      // A note that moves the others, and another field of the same note.
      meanwhile(
        save(({ notes }) => ({
          notes: [
            { id: "new", x: 0 },
            ...notes.map((note) => (note.id === "a" ? { ...note, text: "Mine" } : note)),
          ],
        })),
      );
      expect(yield* call("move", { id: "b", x: 7 })).toMatchObject({ version: 3, saved: true });
      expect((yield* saved).value).toEqual({
        notes: [
          { id: "new", x: 0 },
          { id: "a", x: 1, text: "Mine" },
          { id: "b", x: 7, text: "B" },
        ],
      });
      // Both add one at the end.
      meanwhile(save(({ notes }) => ({ notes: [...notes, { id: "theirs" }] })));
      yield* call("add", { id: "ours" });
      const { notes } = (yield* saved).value as unknown as State;
      expect(notes.map(({ id }) => id)).toEqual(["new", "a", "b", "theirs", "ours"]);
    }),
  ),
);

it.live("refuses to replace what somebody else changed at the same moment", () =>
  onBoard(({ meanwhile }) =>
    Effect.gen(function* () {
      const dragged = (x: number) =>
        save(({ notes }) => ({
          notes: notes.map((note) => (note.id === "b" ? { ...note, x } : note)),
        }));
      meanwhile(dragged(50));
      expect((yield* Effect.flip(call("move", { id: "b", x: 7 }))).message).toContain(
        "Somebody else changed /notes/1/x at the same moment. Nothing was saved.",
      );
      expect(yield* saved).toMatchObject({ version: 2, value: { notes: [{ x: 1 }, { x: 50 }] } });

      // Somebody who saves all the time does not keep Cake busy forever.
      meanwhile(
        ...[1, 2, 3, 4, 5, 6].map((step) =>
          save(({ notes }) => ({ notes: [...notes, { id: `s${step}` }] })),
        ),
      );
      expect((yield* Effect.flip(call("move", { id: "a", x: 7 })))._tag).toBe(
        "ArtifactStateConflict",
      );
      expect((yield* saved).value).toMatchObject({
        notes: [{ x: 1 }, { x: 50 }, {}, {}, {}, {}, {}],
      });

      // A caller that names a version wants no other one, whatever changed.
      const { version } = yield* saved;
      meanwhile(save(({ notes }) => ({ notes: [...notes, { id: "late" }] })));
      expect(
        (yield* Effect.flip(call("move", { id: "a", x: 7 }, { expectedVersion: version })))._tag,
      ).toBe("ArtifactStateConflict");
      expect(yield* saved).toMatchObject({ version: version + 1 });
    }),
  ),
);
