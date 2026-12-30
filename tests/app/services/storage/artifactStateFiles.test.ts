import assert from "node:assert/strict";
import { join, relative } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Effect, Exit, FileSystem, Layer, PlatformError, Schema } from "effect";
import { describe } from "vitest";
import type { CakeArtifactV1 } from "../../../../src/contracts/artifacts/artifact-contract";
import {
  ArtifactLineageId,
  type ArtifactLink,
} from "../../../../src/contracts/artifacts/artifact-lineage";
import { ArtifactStorage } from "../../../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../../../src/services/storage/ArtifactStorageLive";
import { catalogWithInlineStates } from "../../../fixtures/artifact-catalog-with-states";

const id = Schema.decodeUnknownSync(ArtifactLineageId);
const date = "2026-01-01T00:00:00.000Z";
const widget = (lineageId: string, revision = 1): CakeArtifactV1 => ({
  protocol: "cake.artifact/v1",
  id: lineageId,
  sessionId: "owner",
  revision,
  kind: "widget",
  payload: {
    language: "html",
    source: `<p>${revision}</p>`,
    brief: "Editable",
    generationSessionId: "private",
    browser: { digest: "b".repeat(64) },
  },
  fallback: { markdown: "Editable" },
});
const link = (lineageId: string): ArtifactLink => ({
  lineageId: id(lineageId),
  target: { type: "session", sessionId: "owner" },
  selection: { mode: "follow-latest" },
  createdAt: date,
});
const lineage = (lineageId: string, kind: "widget" | "markdown") => ({
  id: lineageId,
  global: false,
  createdAt: date,
  latestRevision: 1,
  revisions: [
    {
      revision: 1,
      digest: "a".repeat(64),
      kind,
      publishedAt: date,
      publishedBySessionId: "owner",
      workingDirectory: "/project",
    },
  ],
});
/** Written before states had their own files. "unsaved" is a widget without saved state. */
const savedStates = [
  { lineageId: "drawing", version: 106, value: { elements: [{ id: "stroke" }], title: "Zürich" } },
  { lineageId: "cleared", version: 3, value: null },
  // Published as Markdown later. Its state counts again if a revision restores the widget.
  { lineageId: "former", version: 9, value: ["kept"] },
];
const inlineCatalog = {
  version: 5,
  data: {
    lineages: [
      lineage("drawing", "widget"),
      lineage("cleared", "widget"),
      lineage("unsaved", "widget"),
      lineage("former", "markdown"),
    ],
    links: [link("drawing")],
    states: savedStates,
  },
};

/** Real files. Every change to them is one step, at which the process or the drive can fail. */
const setup = Effect.fn("artifactStateFilesTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = join(
    yield* fs.makeTempDirectoryScoped({ prefix: "cake-state-files-" }),
    "artifacts",
  );
  yield* fs.makeDirectory(root);
  const steps: string[] = [];
  const written = new Map<string, number>();
  let failure: { readonly at: number; readonly kind: "crash" | "error" } | undefined;
  const step = <A>(
    name: string,
    path: string,
    run: Effect.Effect<A, PlatformError.PlatformError>,
    /** What a crash leaves of it. */
    partly: Effect.Effect<unknown, PlatformError.PlatformError> = Effect.void,
  ) =>
    Effect.suspend((): Effect.Effect<A, PlatformError.PlatformError> => {
      steps.push(`${name} ${relative(root, path).replace(/[0-9a-f-]{36}/g, "*")}`);
      if (failure?.kind === "crash" && steps.length >= failure.at)
        return (steps.length === failure.at ? Effect.ignore(partly) : Effect.void).pipe(
          Effect.andThen(Effect.die("The process ended")),
        );
      if (failure?.kind === "error" && steps.length === failure.at)
        return Effect.fail(
          PlatformError.systemError({ _tag: "Unknown", module: "test", method: name }),
        );
      return run;
    });
  const controlled: FileSystem.FileSystem = {
    ...fs,
    writeFileString: (path, content, options) =>
      step(
        "write",
        path,
        Effect.suspend(() => {
          const file = relative(root, path).replace(/\.[0-9a-f-]{36}\.tmp$/, "");
          written.set(file, (written.get(file) ?? 0) + Buffer.byteLength(content));
          return fs.writeFileString(path, content, options);
        }),
        fs.writeFileString(path, content.slice(0, content.length / 2), options),
      ),
    rename: (from, to) => step("rename", to, fs.rename(from, to)),
    remove: (path, options) =>
      // The temporary file of a finished write is already gone.
      path.endsWith(".tmp")
        ? fs.remove(path, options)
        : step("remove", path, fs.remove(path, options)),
    open: (path, options) =>
      fs
        .open(path, options)
        .pipe(
          Effect.map((handle) =>
            Object.create(handle, { sync: { value: step("sync", path, handle.sync) } }),
          ),
        ),
  };
  const start = (files = controlled, maySeparateStates?: () => boolean) =>
    Layer.build(
      Layer.fresh(
        makeArtifactStorageLive(root, maySeparateStates).pipe(
          Layer.provide(Layer.merge(Layer.succeed(FileSystem.FileSystem, files), NodePath.layer)),
        ),
      ),
    ).pipe(Effect.map((context) => Context.get(context, ArtifactStorage)));
  return {
    root,
    steps,
    written,
    failAt: (at: number, kind: "crash" | "error") => {
      steps.length = 0;
      failure = { at, kind };
    },
    works: () => {
      steps.length = 0;
      written.clear();
      failure = undefined;
    },
    /** A Cake that reads the files for the first time. */
    start: (maySeparateStates?: () => boolean) => start(controlled, maySeparateStates),
    restart: () => start(fs),
    write: Effect.fnUntraced(function* (catalog: unknown) {
      yield* fs.writeFileString(join(root, "catalog.json"), JSON.stringify(catalog));
      // Garbage collection looks into the source of each revision.
      yield* fs.makeDirectory(join(root, "blobs"), { recursive: true });
      yield* fs.writeFileString(join(root, "blobs", `${"a".repeat(64)}.json`), "{}");
    }),
    catalog: () =>
      fs.readFileString(join(root, "catalog.json")).pipe(Effect.map((text) => JSON.parse(text))),
    states: () =>
      fs.readDirectory(join(root, "states")).pipe(
        Effect.catch(() => Effect.succeed<string[]>([])),
        Effect.map((names) => names.sort()),
      ),
    stateFile: (lineageId: string) =>
      fs.readFileString(join(root, "catalog.json")).pipe(
        Effect.map((text) => {
          const { file } = JSON.parse(text).data.states.find(
            (state: { lineageId: string }) => state.lineageId === lineageId,
          );
          return join(root, "states", `${file}.json`);
        }),
      ),
  };
});
type Fixture = Effect.Success<ReturnType<typeof setup>>;
type Storage = ArtifactStorage["Service"];

const publish = (
  storage: Storage,
  revision: number,
  stagedState?: { version: number; value: string },
) =>
  storage.publish({
    lineageId: id("drawing"),
    expectedLatestRevision: revision - 1,
    snapshot: widget("drawing", revision),
    workingDirectory: "/project",
    ...(stagedState
      ? { stagedState: { expectedVersion: stagedState.version, value: stagedState.value } }
      : null),
  });
const save = (storage: Storage, lineageId: string, expectedVersion: number, value: string) =>
  storage.replaceState({ lineageId: id(lineageId), expectedVersion, value });
const collect = Effect.fnUntraced(function* (storage: Storage) {
  const { token, catalog } = yield* storage.collectionSnapshot();
  yield* storage.collectUnreachable({
    expectedCatalogToken: token,
    survivingSessionIds: ["owner"],
    survivingFamilyIds: [],
    transcriptLineageIds: catalog.lineages.map((item) => item.id),
  });
});

/** Repeats an operation with a failure at its first step, then at its second, until none is left. */
const atEachStep = Effect.fnUntraced(function* <E>(
  kind: "crash" | "error",
  prepare: (fixture: Fixture) => Effect.Effect<unknown, { readonly _tag: string }>,
  run: (storage: Storage) => Effect.Effect<unknown, E>,
  check: (
    storage: Storage,
    fixture: Fixture,
    completed: boolean,
  ) => Effect.Effect<unknown, { readonly _tag: string }>,
) {
  for (let at = 1; ; at++) {
    const fixture = yield* setup();
    yield* prepare(fixture);
    fixture.failAt(at, kind);
    const storage = yield* fixture.start();
    const exit = yield* Effect.exit(run(storage));
    const failed = fixture.steps.length >= at;
    const where = `${kind} at step ${at}: ${fixture.steps[at - 1]}`;
    fixture.works();
    yield* Effect.gen(function* () {
      const next = kind === "crash" ? yield* fixture.restart() : storage;
      yield* check(next, fixture, Exit.isSuccess(exit));
      yield* collect(next);
      const { data } = yield* fixture.catalog();
      assert.deepEqual(
        yield* fixture.states(),
        data.states.map(({ file }: { file: string }) => `${file}.json`).sort(),
        "Only the files that the catalog names are left",
      );
    }).pipe(
      Effect.orDie,
      Effect.catchDefect((cause) => Effect.die(new Error(where, { cause }))),
    );
    if (!failed) return at - 1;
  }
});

const readsMigratedStates = Effect.fnUntraced(function* (storage: Storage, fixture: Fixture) {
  assert.deepEqual(yield* storage.catalog(), {
    lineages: inlineCatalog.data.lineages,
    links: inlineCatalog.data.links,
  });
  for (const state of savedStates.slice(0, 2))
    assert.deepEqual(yield* storage.readState(id(state.lineageId)), state);
  assert.deepEqual(yield* storage.readState(id("unsaved")), {
    lineageId: "unsaved",
    version: 0,
    value: null,
  });
  const { version, data } = yield* fixture.catalog();
  assert.equal(version, 6);
  assert.equal(data.states.length, 4);
  const fs = yield* FileSystem.FileSystem;
  assert.deepEqual(
    JSON.parse(yield* fs.readFileString(yield* fixture.stateFile("former"))).data,
    savedStates[2],
  );
}, Effect.provide(NodeFileSystem.layer));

const published = Effect.fnUntraced(function* (fixture: Fixture) {
  const storage = yield* fixture.start();
  yield* storage.publishWithLink(
    {
      lineageId: id("drawing"),
      expectedLatestRevision: 0,
      snapshot: widget("drawing"),
      workingDirectory: "/project",
      stagedState: { expectedVersion: 0, value: "first" },
    },
    link("drawing"),
  );
}, Effect.scoped);

describe("artifact states in their own files", () => {
  it.effect("moves every saved state with its version", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* fixture.write(inlineCatalog);
      yield* readsMigratedStates(yield* fixture.start(), fixture);
      fixture.works();
      // Once only.
      yield* readsMigratedStates(yield* fixture.start(), fixture);
      assert.deepEqual(fixture.steps, []);
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(["crash", "error"] as const)(
    "loses no state if the move ends in a %s at any step",
    (kind) =>
      Effect.gen(function* () {
        const steps = yield* atEachStep(
          kind,
          (fixture) => fixture.write(inlineCatalog),
          (storage) => storage.readState(id("drawing")),
          readsMigratedStates,
        );
        // Four states and the catalog are each written, synced and renamed.
        assert.ok(steps >= 15, `${steps} steps`);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(["crash", "error"] as const)(
    "keeps the old or the new state if a save ends in a %s at any step",
    (kind) =>
      Effect.gen(function* () {
        const steps = yield* atEachStep(
          kind,
          published,
          (storage) => save(storage, "drawing", 1, "second"),
          Effect.fnUntraced(function* (storage, _fixture, completed) {
            const state = yield* storage.readState(id("drawing"));
            assert.deepEqual(
              [state.version, state.value],
              completed ? [2, "second"] : [1, "first"],
            );
            assert.equal((yield* save(storage, "drawing", state.version, "third")).value, "third");
          }),
        );
        assert.equal(steps, 3);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(["crash", "error"] as const)(
    "publishes a revision and its state together or not at all if it ends in a %s at any step",
    (kind) =>
      Effect.gen(function* () {
        const outcomes = new Set<string>();
        yield* atEachStep(
          kind,
          published,
          (storage) => publish(storage, 2, { version: 1, value: "second" }),
          Effect.fnUntraced(function* (storage, _fixture, completed) {
            const revisions = (yield* storage.listRevisions(id("drawing"))).length;
            const { version, value } = yield* storage.readState(id("drawing"));
            outcomes.add(`${revisions} ${version} ${value}`);
            if (completed) assert.equal(revisions, 2);
          }),
        );
        assert.deepEqual([...outcomes].sort(), ["1 1 first", "2 2 second"]);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(["crash", "error"] as const)(
    "deletes an artifact and its state, or neither, if it ends in a %s at any step",
    (kind) =>
      Effect.gen(function* () {
        const outcomes = new Set<string>();
        yield* atEachStep(
          kind,
          published,
          (storage) => storage.deleteArtifact(id("drawing")),
          Effect.fnUntraced(function* (storage, fixture) {
            const { lineages } = yield* storage.catalog();
            outcomes.add(lineages.length ? "kept" : "deleted");
            if (lineages.length)
              assert.equal((yield* storage.readState(id("drawing"))).value, "first");
            else {
              assert.deepEqual((yield* fixture.catalog()).data.states, []);
              // A new artifact with this ID does not get the old state.
              yield* publish(storage, 1);
              assert.equal((yield* storage.readState(id("drawing"))).version, 0);
            }
          }),
        );
        assert.deepEqual([...outcomes].sort(), ["deleted", "kept"]);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "confirms new files before the catalog names them, and the catalog before deleting",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* published(fixture);
        const storage = yield* fixture.start();
        fixture.works();
        yield* publish(storage, 2, { version: 1, value: "second" });
        const catalog = fixture.steps.slice(fixture.steps.indexOf("write states/*.json.*.tmp"));
        assert.deepEqual(catalog, [
          "write states/*.json.*.tmp",
          "sync states/*.json.*.tmp",
          "rename states/*.json",
          "sync states",
          "sync ",
          "write catalog.json.*.tmp",
          "sync catalog.json.*.tmp",
          "rename catalog.json",
          "sync ",
          "remove states/*.json",
        ]);
        assert.equal((yield* fixture.states()).length, 1);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("writes only the file of the state that is saved", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fixture = yield* setup();
      const old = catalogWithInlineStates();
      yield* fixture.write(old);
      const storage = yield* fixture.start();
      yield* storage.catalog();
      for (const lineageId of ["artifact-0", "artifact-1", "artifact-50"]) {
        const { version, value } = yield* storage.readState(id(lineageId));
        fixture.works();
        yield* storage.replaceState({ lineageId: id(lineageId), expectedVersion: version, value });
        const file = yield* fixture.stateFile(lineageId);
        assert.deepEqual(
          [...fixture.written],
          [[relative(fixture.root, file), Buffer.byteLength(yield* fs.readFileString(file))]],
        );
        // The envelope and the version are all that is added to the compact value.
        assert.ok(
          Buffer.byteLength(JSON.stringify(value)) > fixture.written.values().next().value! - 120,
        );
      }
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("accepts one of several saves of a version and all saves of other artifacts", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* fixture.write(inlineCatalog);
      const storage = yield* fixture.start();
      const results = yield* Effect.all(
        [
          save(storage, "drawing", 106, "a"),
          save(storage, "drawing", 106, "b"),
          save(storage, "cleared", 3, "c"),
          save(storage, "unsaved", 0, "d"),
        ].map((attempt) => Effect.result(attempt)),
        { concurrency: "unbounded" },
      );
      assert.deepEqual(
        results.map((result) => result._tag),
        ["Success", "Failure", "Success", "Success"],
      );
      const conflict = yield* save(storage, "drawing", 106, "late").pipe(Effect.flip);
      assert.equal(conflict._tag, "ArtifactStateConflict");
      const again = yield* fixture.restart();
      for (const [lineageId, version, value] of [
        ["drawing", 107, "a"],
        ["cleared", 4, "c"],
        ["unsaved", 1, "d"],
      ] as const)
        assert.deepEqual(yield* again.readState(id(lineageId)), { lineageId, version, value });
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("sees what another process saved, published and deleted", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* published(fixture);
      const here = yield* fixture.start();
      const there = yield* fixture.start();
      assert.equal((yield* here.readState(id("drawing"))).version, 1);
      yield* save(there, "drawing", 1, "second");
      assert.equal((yield* here.readState(id("drawing"))).value, "second");
      assert.equal(
        (yield* save(here, "drawing", 1, "stale").pipe(Effect.flip))._tag,
        "ArtifactStateConflict",
      );
      yield* publish(there, 2, { version: 2, value: "third" });
      assert.equal((yield* save(here, "drawing", 3, "fourth")).version, 4);
      assert.equal((yield* there.readState(id("drawing"))).value, "fourth");
      yield* there.deleteArtifact(id("drawing"));
      assert.equal((yield* Effect.result(here.readState(id("drawing"))))._tag, "Failure");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("gives a copy its own state", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* published(fixture);
      const storage = yield* fixture.start();
      const { value } = yield* storage.readState(id("drawing"));
      yield* storage.publishWithLink(
        {
          lineageId: id("copy"),
          expectedLatestRevision: 0,
          snapshot: widget("copy"),
          workingDirectory: "/project",
          stagedState: { expectedVersion: 0, value },
        },
        link("copy"),
      );
      yield* save(storage, "copy", 1, "changed copy");
      assert.equal((yield* storage.readState(id("drawing"))).value, "first");
      yield* storage.deleteArtifact(id("drawing"));
      assert.equal((yield* storage.readState(id("copy"))).value, "changed copy");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("names a damaged, exchanged or missing file and never replaces it with the seed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fixture = yield* setup();
      yield* fixture.write(inlineCatalog);
      const storage = yield* fixture.start();
      const whole = yield* storage
        .catalog()
        .pipe(Effect.andThen(fixture.stateFile("drawing")), Effect.flatMap(fs.readFileString));
      const file = yield* fixture.stateFile("drawing");
      const other = yield* fs.readFileString(yield* fixture.stateFile("cleared"));
      for (const damage of [
        fs.writeFileString(file, whole.slice(0, whole.length / 2)),
        fs.writeFileString(file, ""),
        fs.writeFileString(file, whole.replace('"version":1', '"version":2')),
        fs.writeFileString(file, other),
        fs.remove(file),
      ]) {
        yield* damage;
        const before = yield* Effect.result(fs.readFileString(file));
        const attempts: Effect.Effect<unknown, { _tag: string; message: string }>[] = [
          storage.readState(id("drawing")),
          save(storage, "drawing", 106, "new"),
          save(storage, "drawing", 0, "new"),
          publish(storage, 2, { version: 0, value: "new" }),
        ];
        for (const attempt of attempts) {
          const error = yield* Effect.flip(Effect.asVoid(attempt));
          assert.equal(error._tag, "ArtifactStorageError");
          assert.match(error.message, /saved state of artifact "drawing" is missing or damaged/);
          assert.ok(error.message.includes(file));
        }
        assert.deepEqual(yield* Effect.result(fs.readFileString(file)), before);
        assert.equal((yield* storage.readState(id("cleared"))).version, 3);
      }
      // The catalog must name a state for every widget.
      const catalog = yield* fixture.catalog();
      catalog.data.states = [];
      yield* fixture.write(catalog);
      assert.match(
        (yield* Effect.flip(save(storage, "drawing", 0, "new"))).message,
        /names no saved state/,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect("leaves the old format alone while the previous build may return", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* fixture.write(inlineCatalog);
      let accepted = false;
      const storage = yield* fixture.start(() => accepted);
      assert.equal((yield* storage.readState(id("unsaved"))).version, 0);
      assert.deepEqual(fixture.steps, []);
      yield* save(storage, "drawing", 106, "during the update");
      yield* save(storage, "unsaved", 0, "new");
      const inline = yield* fixture.catalog();
      assert.equal(inline.version, 5);
      const states = [
        { lineageId: "drawing", version: 107, value: "during the update" },
        { lineageId: "unsaved", version: 1, value: "new" },
      ];
      for (const state of states)
        assert.deepEqual(
          inline.data.states.find((item: typeof state) => item.lineageId === state.lineageId),
          state,
        );
      accepted = true;
      for (const state of states)
        assert.deepEqual(yield* storage.readState(id(state.lineageId)), state);
      assert.equal((yield* fixture.catalog()).version, 6);
      // A later update must not write the old format again.
      accepted = false;
      yield* save(storage, "drawing", 107, "after the update");
      assert.equal((yield* storage.readState(id("drawing"))).value, "after the update");
      assert.equal((yield* fixture.catalog()).version, 6);
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );

  it.effect.each(["link", "save", "publish"] as const)(
    "gives every widget its state if the update is accepted during a %s",
    (operation) =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* fixture.write(inlineCatalog);
        // Loading the catalog asks first, then saving it.
        let asked = 0;
        const storage = yield* fixture.start(() => ++asked > 1);
        if (operation === "link") yield* storage.putLink(link("cleared"));
        else if (operation === "save") yield* save(storage, "drawing", 106, "new");
        else yield* publish(storage, 2, { version: 106, value: "new" });
        assert.equal(asked, 2);
        assert.equal((yield* fixture.catalog()).version, 6);
        assert.deepEqual(yield* storage.readState(id("unsaved")), {
          lineageId: "unsaved",
          version: 0,
          value: null,
        });
        assert.equal((yield* save(storage, "unsaved", 0, "first")).version, 1);
        assert.deepEqual(yield* storage.readState(id("cleared")), savedStates[1]);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  );
});
