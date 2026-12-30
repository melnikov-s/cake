import assert from "node:assert/strict";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, PlatformError } from "effect";
import { describe } from "vitest";
import { defaultApplicationState } from "../../../../src/contracts/application/application-data";
import type { FamilyTurn } from "../../../../src/contracts/session-families/session-family-document";
import {
  emptyProjectTodos,
  type ProjectTodo,
} from "../../../../src/contracts/projects/project-todos";
import * as todos from "../../../../src/domain/projects/projectTodos";
import { setSessionUnread } from "../../../../src/domain/application/application";
import { diskWriteLedger } from "../../../../src/services/diagnostics/disk-write-ledger";
import { ApplicationState } from "../../../../src/services/storage/ApplicationState";
import { makeApplicationStorageLive } from "../../../../src/services/storage/ApplicationStorage";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../../../src/services/storage/SessionFamilyStorage";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const text = "Checked the change and recorded what remains open. ".repeat(20).trim();
const turn = (turnId: string, change: Partial<FamilyTurn> = {}): FamilyTurn => ({
  sessionId: `session-${turnId}`,
  senderSessionId: "root",
  turnId,
  requestMessageId: `request-${turnId}`,
  threadId: `thread-${turnId}`,
  reported: false,
  resultDelivery: "notification",
  ...change,
});
const savedTurns = Array.from({ length: 200 }, (_, index) =>
  turn(`saved-${index}`, {
    reported: true,
    outcome: "complete",
    report: { outcome: "result", text },
  }),
);

/** Every write that `use` makes, by file name. A reading for people lists only the largest files. */
const written = Effect.fnUntraced(function* <A, E, R>(use: Effect.Effect<A, E, R>) {
  const totals = () => {
    const files = new Map<string, { bytes: number; writes: number }>();
    for (const [label, bytes, writes] of diskWriteLedger.save().flatMap(({ files }) => files)) {
      const total = files.get(label) ?? { bytes: 0, writes: 0 };
      files.set(label, { bytes: total.bytes + bytes, writes: total.writes + writes });
    }
    return files;
  };
  const before = totals();
  yield* use;
  return [...totals()].flatMap(([label, { bytes, writes }]) => {
    const earlier = before.get(label) ?? { bytes: 0, writes: 0 };
    return writes > earlier.writes
      ? [
          {
            file: label.split("/").at(-1),
            bytes: bytes - earlier.bytes,
            writes: writes - earlier.writes,
          },
        ]
      : [];
  });
});

/** Real files. Only a failing drive is simulated. */
const setup = Effect.fn("journaledStorageTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-journaled-storage-" });
  const families = join(directory, "session-families.json");
  const application = join(directory, "application.json");
  const faults = {
    rename: false,
    append: false,
    truncate: false,
    /** The journal cannot be synced after its last bytes were removed. */
    repair: false,
    directory: false,
    directoryAfterRename: false,
  };
  const failure = (method: string) =>
    PlatformError.systemError({ _tag: "Unknown", module: "journaledStorageTest", method });
  const controlled: FileSystem.FileSystem = {
    ...fs,
    rename: (from, to) =>
      faults.rename
        ? Effect.fail(failure("rename"))
        : fs.rename(from, to).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                faults.directory = faults.directoryAfterRename;
              }),
            ),
          ),
    truncate: (path, length) =>
      faults.truncate ? Effect.fail(failure("truncate")) : fs.truncate(path, length),
    open: (path, options) =>
      fs.open(path, options).pipe(
        Effect.map((handle) =>
          (faults.append && options?.flag === "a") ||
          (faults.repair && options?.flag === "r+" && path.endsWith(".journal")) ||
          (faults.directory && path === directory)
            ? // The drive takes the bytes, then fails to confirm them.
              Object.create(handle, { sync: { value: Effect.fail(failure("sync")) } })
            : handle,
        ),
      ),
  };
  const files = Layer.merge(Layer.succeed(FileSystem.FileSystem, controlled), NodePath.layer);
  /** Each start reads the files again, like a restarted backend. */
  const startFamilies = (mayStartJournal?: () => boolean) =>
    Layer.build(
      Layer.fresh(
        makeSessionFamilyStorageLive(families, mayStartJournal).pipe(Layer.provide(files)),
      ),
    ).pipe(Effect.map((context) => Context.get(context, SessionFamilyStorage)));
  const startApplication = (from = directory, mayStartJournal?: () => boolean) =>
    Layer.build(
      // Fresh, also when a test starts it while another one runs.
      Layer.fresh(
        ApplicationState.layer.pipe(
          Layer.provide(
            makeApplicationStorageLive(from, join(from, "prompts"), {
              ...(mayStartJournal ? { mayStartJournal } : null),
            }),
          ),
          Layer.provide(files),
        ),
      ),
    );
  const journals = (name: string) =>
    fs
      .readDirectory(directory)
      .pipe(
        Effect.map((entries) =>
          entries.filter((file) => file.startsWith(`${name}.`) && file.endsWith(".journal")),
        ),
      );
  /** The one journal that the snapshot names. */
  const journal = Effect.fnUntraced(function* (name: string) {
    const found = yield* journals(name);
    assert.equal(found.length, 1);
    return join(directory, found[0]!);
  });
  const seedFamilies = (version = 13) =>
    fs.writeFileString(
      families,
      `${JSON.stringify({ version, data: { families: [], turns: savedTurns, spawnedSessions: [] } }, null, 2)}\n`,
    );
  return {
    fs,
    directory,
    families,
    application,
    faults,
    startFamilies,
    startApplication,
    journals,
    journal,
    seedFamilies,
  };
});

const turnIds = (storage: SessionFamilyStorage["Service"]) =>
  storage.state().pipe(Effect.map((document) => document.turns.map((item) => item.turnId)));
const savedIds = savedTurns.map((item) => item.turnId);

/** More changes than one journal holds. */
const outgrow = Effect.fnUntraced(function* (
  storage: SessionFamilyStorage["Service"],
  prefix = "large",
) {
  const ids = Array.from({ length: 14 }, (_, index) => `${prefix}-${index}`);
  for (const id of ids)
    yield* storage.recordTurn(
      turn(id, { report: { outcome: "result", text: `${text} `.repeat(90).trim() } }),
    );
  return ids;
});

describe("large session records", () => {
  it.effect("append only the change, count it, and find it after a restart", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      yield* storage.recordTurn(turn("first"));
      const snapshot = yield* test.fs.readFileString(test.families);
      const writes = yield* written(
        Effect.gen(function* () {
          for (let index = 0; index < 20; index++) yield* storage.recordTurn(turn(`next-${index}`));
          yield* storage.settleTurn("next-3", "complete", { outcome: "result", text: "Done" });
        }),
      );
      assert.deepEqual(
        writes.map(({ file, writes }) => [file, writes]),
        [["session-families.*.journal", 21]],
      );
      assert.ok(writes[0]!.bytes < 20_000);
      assert.equal(
        Number((yield* test.fs.stat(yield* test.journal("session-families"))).size),
        writes[0]!.bytes,
      );
      assert.equal(yield* test.fs.readFileString(test.families), snapshot);
      const state = yield* storage.state();
      assert.equal(state.turns.length, savedTurns.length + 21);
      assert.deepEqual(yield* (yield* test.startFamilies()).state(), state);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("write nothing when an update changes no record", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      yield* storage.recordTurn(turn("first"));
      const writes = yield* written(
        Effect.gen(function* () {
          yield* storage.recordTurn(turn("first"));
          yield* storage.discardUpdates("someone-else");
          yield* storage.recordReport("unknown-turn", { outcome: "result", text: "Report" });
        }),
      );
      assert.deepEqual(writes, []);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("keep every complete change when a crash cut the last one off anywhere", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      for (const id of ["first", "second", "third"]) yield* storage.recordTurn(turn(id));
      const journal = yield* test.journal("session-families");
      const complete = yield* test.fs.readFile(journal);
      const start = complete.lastIndexOf(10, complete.length - 2) + 1;
      const zeroed = Uint8Array.from(complete);
      zeroed.fill(0, start + 40, complete.length - 1);
      const torn = [
        ...Array.from({ length: complete.length - start }, (_, length) =>
          complete.slice(0, start + length),
        ).filter((_, index) => index % 25 === 0),
        complete.slice(0, -1),
        // Some blocks of the line never arrived.
        zeroed,
      ];
      for (const [index, bytes] of torn.entries()) {
        yield* test.fs.writeFile(journal, bytes);
        const restarted = yield* test.startFamilies();
        assert.deepEqual(yield* turnIds(restarted), [...savedIds, "first", "second"]);
        // The rest of the cut-off change must not get in the way of the next one.
        yield* restarted.recordTurn(turn(`after-${index}`));
        assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [
          ...savedIds,
          "first",
          "second",
          `after-${index}`,
        ]);
      }
    }).pipe(Effect.provide(platform)),
  );

  it.effect("refuse to load a damaged or missing journal instead of returning older records", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      for (const id of ["first", "second", "third", "fourth"]) yield* storage.recordTurn(turn(id));
      const journal = yield* test.journal("session-families");
      const complete = yield* test.fs.readFileString(journal);
      const lines = complete.split("\n");
      for (const damaged of [
        complete.replace("second", "sec0nd"),
        // A complete last line that does not fit is damage too, not an interrupted append.
        complete.replace("fourth", "f0urth"),
        [lines[1], lines[0], lines[2], ""].join("\n"),
        [lines[0], lines[2], ""].join("\n"),
      ]) {
        yield* test.fs.writeFileString(journal, damaged);
        const restarted = yield* test.startFamilies();
        for (const attempt of [restarted.state(), restarted.recordTurn(turn("later"))]) {
          const error = yield* Effect.flip(attempt);
          assert.equal(error.operation, "load");
          assert.match(error.message, /is damaged/);
        }
        assert.equal(yield* test.fs.readFileString(journal), damaged);
      }
      yield* test.fs.remove(journal);
      assert.equal((yield* Effect.flip((yield* test.startFamilies()).state())).operation, "load");
      yield* test.fs.writeFileString(journal, complete);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [
        ...savedIds,
        ...["first", "second", "third", "fourth"],
      ]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("take back a change whose save failed, also after a restart", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      yield* storage.recordTurn(turn("first"));
      yield* storage.recordTurn(turn("second"));
      const kept = [...savedIds, "first", "second"];
      test.faults.append = true;
      const error = yield* Effect.flip(storage.recordTurn(turn("failed")));
      assert.equal(error.operation, "save:write");
      assert.deepEqual(yield* turnIds(storage), kept);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), kept);
      // Even when the rest of the failed change cannot be removed at once.
      test.faults.truncate = true;
      yield* Effect.flip(storage.recordTurn(turn("failed again")));
      assert.deepEqual(yield* turnIds(storage), kept);
      test.faults.append = false;
      yield* Effect.flip(storage.recordTurn(turn("still failing")));
      test.faults.truncate = false;
      yield* storage.recordTurn(turn("third"));
      assert.deepEqual(yield* turnIds(storage), [...kept, "third"]);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [...kept, "third"]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("keep every change of concurrent updates, and of interrupted callers", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      const ids = Array.from({ length: 40 }, (_, index) => `parallel-${index}`);
      yield* Effect.forEach(
        ids,
        (id) =>
          storage
            .recordTurn(turn(id))
            .pipe(
              Effect.andThen(storage.settleTurn(id, "complete", { outcome: "result", text: id })),
            ),
        { concurrency: "unbounded", discard: true },
      );
      // An interruption either saves a whole change or nothing of it.
      yield* Effect.forEach(
        ids,
        (id, index) =>
          storage
            .recordTurn(turn(`interrupted-${id}`))
            .pipe(Effect.timeoutOption(index % 8), Effect.ignore),
        { concurrency: 4, discard: true },
      );
      const state = yield* storage.state();
      for (const id of ids)
        assert.equal(state.turns.find((item) => item.turnId === id)?.report?.text, id);
      yield* storage.recordTurn(turn("last"));
      const final = yield* storage.state();
      assert.deepEqual(yield* (yield* test.startFamilies()).state(), final);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("follow a file that something else replaced", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      yield* storage.recordTurn(turn("first"));
      yield* storage.recordTurn(turn("second"));
      const other = yield* test.startFamilies();
      yield* other.recordTurn(turn("other"));
      yield* storage.recordTurn(turn("third"));
      assert.deepEqual(yield* turnIds(other), [...savedIds, "first", "second", "other", "third"]);
      // A restored backup is a whole document without the changes saved since.
      yield* test.seedFamilies();
      yield* storage.recordTurn(turn("fourth"));
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [...savedIds, "fourth"]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("start a new snapshot and journal when the changes outgrow the old ones", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      yield* storage.recordTurn(turn("first"));
      const old = yield* test.journal("session-families");
      const added = yield* outgrow(storage);
      const current = yield* test.journal("session-families");
      assert.notEqual(current, old);
      assert.ok(Number((yield* test.fs.stat(test.families)).size) > 1_000_000);
      const ids = [...savedIds, "first", ...added];
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), ids);
      yield* storage.recordTurn(turn("small"));
      assert.equal(yield* test.journal("session-families"), current);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [...ids, "small"]);
    }).pipe(Effect.provide(platform)),
  );
});

describe("upgrading a large document", () => {
  it.effect("leaves the old file usable until the new one is in place", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const original = yield* test.fs.readFileString(test.families);
      test.faults.rename = true;
      const storage = yield* test.startFamilies();
      const error = yield* Effect.flip(storage.recordTurn(turn("first")));
      assert.equal(error.operation, "save:rename");
      assert.equal(yield* test.fs.readFileString(test.families), original);
      assert.deepEqual(yield* test.fs.readDirectory(test.directory), ["session-families.json"]);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), savedIds);

      // A crash between the new journal and the new snapshot leaves an unused empty journal.
      const unused = join(test.directory, `session-families.${crypto.randomUUID()}.journal`);
      yield* test.fs.writeFileString(unused, "");
      test.faults.rename = false;
      const restarted = yield* test.startFamilies();
      yield* restarted.recordTurn(turn("first"));
      assert.notEqual(yield* test.journal("session-families"), unused);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [...savedIds, "first"]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("keeps the old journal until the new snapshot is confirmed on disk", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const test = yield* setup();
      yield* test.seedFamilies();
      const storage = yield* test.startFamilies();
      yield* storage.recordTurn(turn("first"));
      yield* storage.recordTurn(turn("second"));
      const old = yield* test.fs.readFileString(test.families);
      // The new snapshot is in place, but a power loss could still undo its rename.
      test.faults.directoryAfterRename = true;
      const added = yield* outgrow(storage);
      assert.equal((yield* test.journals("session-families")).length, 2);
      const ids = [...savedIds, "first", "second", ...added];
      assert.deepEqual(yield* turnIds(storage), ids);
      const replaced = yield* test.fs.readFileString(test.families);
      yield* test.fs.writeFileString(test.families, old);
      const survived = yield* turnIds(yield* test.startFamilies());
      assert.deepEqual(survived, ids.slice(0, survived.length));
      assert.ok(survived.length > savedIds.length + 2);

      // While the directory cannot be synced, saving goes on in whole files and keeps every journal.
      yield* test.fs.writeFileString(test.families, replaced);
      const restarted = yield* test.startFamilies();
      assert.deepEqual(yield* turnIds(restarted), ids);
      const before = yield* test.journals("session-families");
      const whole = yield* outgrow(restarted, "whole");
      const kept = [...ids, ...whole];
      assert.ok(!("journal" in JSON.parse(yield* test.fs.readFileString(test.families))));
      assert.deepEqual(yield* test.journals("session-families"), before);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), kept);

      test.faults.directoryAfterRename = false;
      test.faults.directory = false;
      const more = yield* outgrow(restarted, "more");
      assert.equal((yield* test.journals("session-families")).length, 1);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [...kept, ...more]);
    }).pipe(Effect.provide(platform)),
  );
});

describe("large application state", () => {
  const project = {
    path: "/project",
    name: "Project",
    addedAt: "2026-01-01T00:00:00.000Z",
    lastOpenedAt: "2026-01-01T00:00:00.000Z",
  };
  const items: ProjectTodo[] = Array.from({ length: 60 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `Task ${index}`,
    description: text,
    status: "",
    revision: 1,
    state: index < 5 ? "done" : "open",
    associations: [],
  }));
  const seed = {
    ...defaultApplicationState(),
    projects: [{ ...project, todos: { ...emptyProjectTodos(), items } }],
  };
  const open = items[10]!;
  const ids = items.map(({ id }) => id);
  /** Every to-do, from the open list or the archive. */
  const read = Effect.fnUntraced(function* () {
    return yield* Effect.forEach(ids, (id) => todos.read(project.path, id));
  });

  it.effect("upgrades with its completed to-dos and appends reads, edits and completions", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.fs.writeFileString(test.application, JSON.stringify({ version: 11, data: seed }));
      // As the previous build left it: version 12 refers to an archive that already exists.
      yield* Effect.gen(function* () {
        yield* (yield* ApplicationState).initialize();
      }).pipe(Effect.provide(yield* test.startApplication()));
      const migrated = JSON.parse(yield* test.fs.readFileString(test.application));
      yield* test.fs.writeFileString(
        test.application,
        JSON.stringify({ version: 12, data: migrated.data }),
      );

      const saved = yield* Effect.gen(function* () {
        const state = yield* ApplicationState;
        yield* state.initialize();
        assert.equal((yield* read()).filter(({ state }) => state === "done").length, 5);
        // Loading changes nothing. The first change starts the journal.
        assert.equal(JSON.parse(yield* test.fs.readFileString(test.application)).version, 12);
        yield* setSessionUnread("first", true);
        const snapshot = yield* test.fs.readFileString(test.application);
        assert.equal(JSON.parse(snapshot).version, 13);
        const writes = yield* written(
          Effect.gen(function* () {
            yield* setSessionUnread("session", true);
            yield* setSessionUnread("other", true);
            yield* setSessionUnread("session", false);
            // Already read: this used to rewrite the whole file.
            yield* setSessionUnread("session", false);
            yield* todos.update(project.path, { id: open.id, expectedRevision: 1, state: "done" });
          }),
        );
        assert.deepEqual(
          writes.map(({ file, writes }) => [file, writes]),
          [["application.*.journal", 4]],
        );
        assert.ok(writes[0]!.bytes < 2_000);
        assert.equal(yield* test.fs.readFileString(test.application), snapshot);
        return { state: state.snapshot(), items: yield* read() };
      }).pipe(Effect.provide(yield* test.startApplication()));

      yield* Effect.gen(function* () {
        assert.deepEqual(yield* (yield* ApplicationState).initialize(), saved.state);
        assert.deepEqual(yield* read(), saved.items);
        assert.equal(saved.items.filter(({ state }) => state === "done").length, 6);
      }).pipe(Effect.provide(yield* test.startApplication()));
    }).pipe(Effect.provide(platform)),
  );

  it.effect("keeps a to-do open when the change that completed it was cut off or failed", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.fs.writeFileString(test.application, JSON.stringify({ version: 11, data: seed }));
      const complete = todos.update(project.path, {
        id: open.id,
        expectedRevision: 1,
        state: "done",
      });
      yield* Effect.gen(function* () {
        const state = yield* ApplicationState;
        yield* state.initialize();
        test.faults.append = true;
        assert.match((yield* Effect.flip(complete)).message, /sync/);
        test.faults.append = false;
        assert.equal((yield* todos.read(project.path, open.id)).state, "open");
        yield* complete;
        assert.equal((yield* todos.read(project.path, open.id)).state, "done");
      }).pipe(Effect.provide(yield* test.startApplication()));

      // The archive already holds the completed copy; the application document decides.
      const journal = yield* test.journal("application");
      const bytes = yield* test.fs.readFile(journal);
      yield* test.fs.writeFile(journal, bytes.slice(0, -10));
      yield* Effect.gen(function* () {
        yield* (yield* ApplicationState).initialize();
        assert.equal((yield* read()).filter(({ state }) => state === "done").length, 5);
        yield* complete;
        assert.equal((yield* read()).filter(({ state }) => state === "done").length, 6);
      }).pipe(Effect.provide(yield* test.startApplication()));
    }).pipe(Effect.provide(platform)),
  );

  it.effect("keeps the archive of a failed completion until nothing can bring it back", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.fs.writeFileString(test.application, JSON.stringify({ version: 11, data: seed }));
      const complete = (index: number) =>
        todos.update(project.path, { id: ids[index]!, expectedRevision: 1, state: "done" });
      const done = Effect.fnUntraced(function* () {
        return (yield* read()).flatMap(({ state }, index) => (state === "done" ? [index] : []));
      });
      /** What a restart after a crash at this moment finds, with the files as they are now. */
      const afterCrash = Effect.fnUntraced(function* () {
        const copy = yield* test.fs.makeTempDirectoryScoped({ prefix: "cake-journaled-crash-" });
        yield* test.fs.copy(test.directory, copy, { overwrite: true });
        return yield* Effect.gen(function* () {
          yield* (yield* ApplicationState).initialize();
          return yield* done();
        }).pipe(Effect.provide(yield* test.startApplication(copy)));
      });
      const before = [0, 1, 2, 3, 4];
      yield* Effect.gen(function* () {
        yield* (yield* ApplicationState).initialize();
        yield* complete(10);
        const saved = [...before, 10];
        const journal = yield* test.journal("application");
        const savedBytes = (yield* test.fs.readFile(journal)).length;

        // The drive takes the whole change, fails to confirm it, and it cannot be removed either.
        test.faults.append = true;
        test.faults.truncate = true;
        yield* Effect.flip(complete(11));
        assert.ok((yield* test.fs.readFile(journal)).length > savedBytes);
        assert.deepEqual(yield* done(), saved);
        assert.deepEqual(yield* afterCrash(), [...saved, 11]);

        // The next completion would delete the archive that this change refers to.
        test.faults.append = false;
        assert.match((yield* Effect.flip(complete(12))).message, /truncate/);
        assert.deepEqual(yield* afterCrash(), [...saved, 11]);

        // Removed, but a power loss could still undo the removal.
        const failed = yield* test.fs.readFile(journal);
        test.faults.truncate = false;
        test.faults.repair = true;
        assert.match((yield* Effect.flip(complete(12))).message, /sync/);
        assert.deepEqual(yield* afterCrash(), saved);
        yield* test.fs.writeFile(journal, failed);
        assert.deepEqual(yield* afterCrash(), [...saved, 11]);

        test.faults.repair = false;
        yield* complete(12);
        assert.deepEqual(yield* done(), [...saved, 12]);
        assert.deepEqual(yield* afterCrash(), [...saved, 12]);
        yield* complete(11);
        assert.deepEqual(yield* afterCrash(), [...saved, 11, 12]);
      }).pipe(Effect.provide(yield* test.startApplication()));
    }).pipe(Effect.provide(platform)),
  );
});

describe("while the previous build may return", () => {
  it.effect("keeps documents that it can read, and starts journals once it cannot return", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      let accepted = false;
      const storage = yield* test.startFamilies(() => accepted);
      yield* storage.recordTurn(turn("first"));
      const saved = JSON.parse(yield* test.fs.readFileString(test.families));
      assert.deepEqual(Object.keys(saved), ["version", "data"]);
      assert.equal(saved.version, 13);
      assert.equal(saved.data.turns.at(-1).turnId, "first");
      assert.deepEqual(yield* test.journals("session-families"), []);

      accepted = true;
      yield* storage.recordTurn(turn("second"));
      assert.equal(JSON.parse(yield* test.fs.readFileString(test.families)).version, 14);
      yield* storage.recordTurn(turn("third"));
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [
        ...savedIds,
        "first",
        "second",
        "third",
      ]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("keeps reports of done to-dos until that build cannot return", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      let mayChangeFormat = false;
      const storage = yield* test.startFamilies(() => mayChangeFormat);
      const id = "held-report";
      const recipientSessionId = "chat";
      yield* storage.deferReferenceNotice({
        id,
        recipientSessionId,
        text: "Done.",
        attentionTodoId: "to-do",
      });
      yield* storage.closeAttentionReports(recipientSessionId, [id]);
      assert.equal((yield* storage.state()).deferredReferences?.length, 1);

      mayChangeFormat = true;
      yield* storage.closeAttentionReports(recipientSessionId, [id]);
      const saved = yield* (yield* test.startFamilies()).state();
      assert.deepEqual(saved.deferredReferences, []);
      assert.deepEqual(saved.handledReports, [
        { id, recipientSessionId, disposition: "to-do-closed" },
      ]);
    }).pipe(Effect.provide(platform)),
  );

  it.effect("goes on with a journal which that build already used", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const previous = yield* test.startFamilies();
      yield* previous.recordTurn(turn("first"));
      const old = yield* test.journal("session-families");
      const storage = yield* test.startFamilies(() => false);
      const writes = yield* written(storage.recordTurn(turn("second")));
      assert.deepEqual(
        writes.map(({ file }) => file),
        ["session-families.*.journal"],
      );
      const added = yield* outgrow(storage);
      assert.notEqual(yield* test.journal("session-families"), old);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [
        ...savedIds,
        "first",
        "second",
        ...added,
      ]);
    }).pipe(Effect.provide(platform)),
  );
});

describe("where directories cannot be synced", () => {
  it.effect("Windows saves whole files, and keeps a journal it was given", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.seedFamilies();
      const elsewhere = yield* test.startFamilies();
      yield* elsewhere.recordTurn(turn("first"));
      yield* elsewhere.recordTurn(turn("second"));
      const old = yield* test.journal("session-families");
      const platformName = Object.getOwnPropertyDescriptor(process, "platform")!;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          Object.defineProperty(process, "platform", { ...platformName, value: "win32" }),
        ),
        () => Effect.sync(() => Object.defineProperty(process, "platform", platformName)),
      );
      const storage = yield* test.startFamilies();
      const added = yield* outgrow(storage);
      assert.equal(JSON.parse(yield* test.fs.readFileString(test.families)).version, 13);
      assert.equal(yield* test.journal("session-families"), old);
      yield* storage.recordTurn(turn("last"));
      assert.equal(yield* test.journal("session-families"), old);
      assert.deepEqual(yield* turnIds(yield* test.startFamilies()), [
        ...savedIds,
        "first",
        "second",
        ...added,
        "last",
      ]);
    }).pipe(Effect.provide(platform)),
  );
});
