import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, PlatformError } from "effect";
import { defaultApplicationState } from "../../../../src/contracts/application/application-data";
import { alternateReference } from "../../../../src/contracts/project-sessions/session-reference";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  type ProjectTodo,
} from "../../../../src/contracts/projects/project-todos";
import {
  APPLICATION_DOCUMENT_NAME,
  ApplicationStorage,
  makeApplicationStorageLive,
} from "../../../../src/services/storage/ApplicationStorage";
import { TODO_ARCHIVE_NAME } from "../../../../src/services/storage/TodoArchive";

const scope = "/project";
const session = "00000000-0000-4000-8000-0000abcdef12";
const ref = `cake://session/${session}?message=1234`;
const first: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000001001",
  state: "done",
  title: "ÉTÉ %_",
  description: "Progress",
  status: "Finished",
  revision: 5,
  attentionReason: "Decision",
  associations: [
    { kind: "session", sessionId: session, title: "Worker" },
    { kind: "source", ref, title: "Report" },
  ],
};
const second: ProjectTodo = {
  ...first,
  id: "00000000-0000-4000-8000-000000001002",
  title: "Also été",
  associations: [{ kind: "session", sessionId: "another", title: "Independent" }],
};
const project = {
  path: scope,
  name: "Project",
  addedAt: "2026-01-01T00:00:00Z",
  lastOpenedAt: "2026-01-01T00:00:00Z",
};
const globalItem: ProjectTodo = {
  ...first,
  title: "Global",
  associations: [
    { kind: "session", sessionId: "0000ABCDEF12", title: "Old suffix" },
    { kind: "session", sessionId: alternateReference(session), title: "Alternate" },
  ],
};
const legacy = {
  ...defaultApplicationState(),
  projects: [{ ...project, todos: { ...emptyProjectTodos(), items: [first, second] } }],
  cakeChatTodos: { ...emptyProjectTodos(), items: [globalItem] },
};

const setup = Effect.fn("TodoArchiveTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-todo-archive-" });
  const document = join(directory, APPLICATION_DOCUMENT_NAME);
  const database = join(directory, TODO_ARCHIVE_NAME);
  yield* fs.writeFileString(document, JSON.stringify({ version: 11, data: legacy }));
  const faults = { rename: false, failSyncAfterRename: false, directory: false };
  const events: string[] = [];
  const failure = (method: string) =>
    PlatformError.systemError({ _tag: "PermissionDenied", module: "TodoArchiveTest", method });
  // Real files and SQLite in a disposable directory; inject only boundary failures.
  const controlled: FileSystem.FileSystem = {
    ...fs,
    rename: Effect.fn("TodoArchiveTest.rename")(function* (from, to) {
      if (faults.rename) return yield* failure("rename");
      yield* fs.rename(from, to);
      events.push("rename");
      if (faults.failSyncAfterRename) faults.directory = true;
    }),
    open: Effect.fn("TodoArchiveTest.open")(function* (path, options) {
      const handle = yield* fs.open(path, options);
      const kind = path === directory ? "directory" : path === document ? "document" : "temporary";
      return {
        ...handle,
        sync: Effect.suspend(() => {
          events.push(kind);
          if (kind === "directory" && faults.directory) return Effect.fail(failure("fsync"));
          return handle.sync;
        }),
      };
    }),
  };
  const restart = Effect.fn("TodoArchiveTest.restart")(function* () {
    const services = yield* Layer.build(
      makeApplicationStorageLive(directory, join(directory, "prompts")).pipe(
        Layer.provide(Layer.succeed(FileSystem.FileSystem, controlled)),
      ),
    );
    const storage = Context.get(services, ApplicationStorage);
    const archive = storage.todoArchive;
    assert.ok(archive);
    return { storage, archive };
  });
  return { fs, document, database, restart, faults, events };
});
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);

function physicalRows(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return ["items", "links", "revisions"].map(
      (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n,
    );
  } finally {
    db.close();
  }
}

it.effect(
  "failed initial migration retries across restarts keep just one physical copy per list",
  () =>
    Effect.gen(function* () {
      const { fs, document, database, restart, faults } = yield* setup();
      const before = yield* fs.readFileString(document);
      faults.rename = true;
      const attempt = Effect.fn("TodoArchiveTest.attempt")(function* () {
        const { storage } = yield* restart();
        assert.equal((yield* Effect.flip(storage.load()))._tag, "ApplicationWriteError");
        assert.equal(yield* fs.readFileString(document), before);
        return physicalRows(database);
      });
      const once = yield* attempt();
      assert.equal(once[0], 3);
      assert.deepEqual(yield* attempt(), once);
      faults.rename = false;
      const { storage, archive } = yield* restart();
      yield* storage.load();
      assert.deepEqual(physicalRows(database), once);
      assert.deepEqual(yield* archive.get(scope, [first.id]), [first]);
      assert.deepEqual(yield* archive.get(CAKE_CHAT_TODO_SCOPE, [first.id]), [globalItem]);
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "failed first completion retries do not duplicate staging or reclaim a removed project's valid archive",
  () =>
    Effect.gen(function* () {
      const { restart, database, faults } = yield* setup();
      const { storage } = yield* restart();
      const { state } = yield* storage.load();
      const revision = state.projects[0]?.todos?.archiveRevision;
      assert.ok(revision);
      yield* storage.save({ ...state, projects: [] });
      const readded = { ...state, projects: [project] };
      yield* storage.save(readded);
      const attempt = Effect.fn("TodoArchiveTest.attempt")(function* () {
        const { storage, archive } = yield* restart();
        assert.deepEqual((yield* storage.load()).state, readded);
        const next = {
          ...state,
          projects: [
            { ...project, todos: { ...emptyProjectTodos(), archiveRevision: crypto.randomUUID() } },
          ],
        };
        const save = storage.save(next, { scope, items: [second] });
        if (faults.rename) assert.equal((yield* Effect.flip(save))._tag, "ApplicationWriteError");
        else yield* save;
        assert.deepEqual(yield* archive.get({ scope, revision }, [first.id]), [first]);
        assert.deepEqual(yield* archive.get(scope, [first.id]), []);
        assert.deepEqual(yield* archive.get(scope, [second.id]), faults.rename ? [] : [second]);
        return physicalRows(database);
      });
      faults.rename = true;
      const once = yield* attempt();
      assert.equal(once[0], 4);
      assert.deepEqual(yield* attempt(), once);
      faults.rename = false;
      assert.deepEqual(yield* attempt(), once);
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "directory sync failure after rename publishes the selected generation but blocks later cleanup until durability is confirmed",
  () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { restart, database, events, faults } = yield* setup();
      const { storage, archive } = yield* restart();
      const { state } = yield* storage.load();
      const revision = state.projects[0]?.todos?.archiveRevision;
      assert.ok(revision);
      events.length = 0;
      // A commit without archive changes still replaces the file containing the archive selector.
      yield* storage.save({ ...state, globalCustomInstructions: "Changed" });
      assert.deepEqual(events, ["temporary", "rename", "directory"]);
      events.length = 0;
      faults.failSyncAfterRename = true;
      const next = () => ({
        ...state,
        projects: [
          { ...project, todos: { ...emptyProjectTodos(), archiveRevision: crypto.randomUUID() } },
        ],
      });
      const edited = { ...first, title: "Updated" };
      const changed = next();
      yield* storage.save(changed, { scope, items: [edited] });
      assert.deepEqual(yield* archive.get(scope, [first.id]), [edited]);
      assert.deepEqual(events, ["document", "directory", "temporary", "rename", "directory"]);
      const rows = physicalRows(database);
      for (const owner of [{ storage, archive }, yield* restart()]) {
        assert.deepEqual((yield* owner.storage.load()).state, changed);
        assert.ok(owner.storage.sync);
        assert.equal((yield* Effect.flip(owner.storage.sync()))._tag, "ApplicationWriteError");
        assert.equal(
          (yield* Effect.flip(owner.storage.save(next(), { scope, items: [first] })))._tag,
          "ApplicationWriteError",
        );
        assert.deepEqual(physicalRows(database), rows);
        assert.deepEqual(yield* owner.archive.get({ scope, revision }, [first.id]), [first]);
        assert.deepEqual(yield* owner.archive.get(scope, [first.id]), [edited]);
      }
      faults.directory = false;
      faults.failSyncAfterRename = false;
      assert.ok(storage.sync);
      yield* storage.sync();
      assert.deepEqual(events.slice(-2), ["document", "directory"]);
      yield* storage.save(next(), { scope, items: [first] });
      assert.deepEqual(yield* archive.get(scope, [first.id]), [first]);
      assert.deepEqual(physicalRows(database), rows);
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "migrates independent lists once; searches Unicode literally and looks up exact, suffix, alternate and result targets",
  () =>
    Effect.gen(function* () {
      const { restart, fs, document, database } = yield* setup();
      const migrated = yield* (yield* restart()).storage.load();
      assert.equal(migrated.source, "migrated");
      assert.deepEqual(migrated.state.cakeChatTodos?.items, []);
      assert.deepEqual(migrated.state.projects[0]?.todos?.items, []);
      assert.ok(migrated.state.cakeChatTodos?.archiveRevision);
      assert.ok(migrated.state.projects[0]?.todos?.archiveRevision);
      const bytes = yield* fs.readFileString(document);
      assert.equal(bytes.includes(first.id), false);
      const { storage, archive } = yield* restart();
      assert.deepEqual(yield* storage.load(), { state: migrated.state, source: "current" });
      assert.equal(yield* fs.readFileString(document), bytes);
      assert.deepEqual(yield* archive.get(scope, [first.id]), [first]);
      assert.deepEqual(yield* archive.get(CAKE_CHAT_TODO_SCOPE, [first.id]), [globalItem]);
      for (const key of [session, "ABCDEF12", "0000abcdef12", alternateReference(session)]) {
        assert.deepEqual(yield* archive.bySession(scope, key), [first]);
      }
      assert.deepEqual(yield* archive.bySession(CAKE_CHAT_TODO_SCOPE, session), [globalItem]);
      assert.deepEqual(
        yield* archive.byTargets(
          scope,
          [`session:${session}`, `ref:${ref}`, JSON.stringify(["message", session, "1234"])],
          10,
        ),
        [first],
      );
      assert.deepEqual(
        yield* archive.byTargets(scope, [`session:${session}`, "session:another"], 1),
        [first],
      );
      assert.deepEqual(yield* archive.page(scope, "Été", 1, 1), { items: [second], total: 2 });
      assert.deepEqual(yield* archive.page(scope, "%_", 0, 5), { items: [first], total: 1 });
      assert.deepEqual(yield* archive.page(scope, undefined, 10, 1), { items: [], total: 2 });
      assert.deepEqual(yield* archive.page(scope, "progress", 0, 1), { items: [], total: 0 });
      assert.deepEqual(yield* archive.page(scope, "progress", 0, 1, true), {
        items: [first],
        total: 2,
      });
      assert.deepEqual(yield* archive.page(scope, "decision", 0, 0, true), { items: [], total: 2 });
      // A malformed, unrelated payload must not be decoded on startup or targeted reads.
      const db = new DatabaseSync(database);
      try {
        db.prepare("UPDATE items SET body = 'invalid' WHERE id = ?").run(second.id);
      } finally {
        db.close();
      }
      assert.equal((yield* storage.load()).source, "current");
      assert.deepEqual(yield* archive.bySession(scope, session), [first]);
      assert.deepEqual(yield* archive.page(scope, undefined, 0, 1), { items: [first], total: 2 });
      assert.equal(
        (yield* Effect.flip(archive.get(scope, [second.id])))._tag,
        "ApplicationDecodeError",
      );
    }).pipe(Effect.provide(platform)),
);

it.effect("suffix collisions return candidates once while alternate handles remain distinct", () =>
  Effect.gen(function* () {
    const { restart } = yield* setup();
    const { storage, archive } = yield* restart();
    const { state } = yield* storage.load();
    const other = "00000000-0000-4000-8000-1111abcdef12";
    const collision: ProjectTodo = {
      ...second,
      associations: [{ kind: "session", sessionId: other, title: "Other" }],
    };
    const next = () => ({
      ...state,
      projects: [
        { ...project, todos: { ...emptyProjectTodos(), archiveRevision: crypto.randomUUID() } },
      ],
    });
    yield* storage.save(next(), { scope, items: [collision] });
    assert.deepEqual(yield* archive.bySession(scope, "abcdef12"), [first, collision]);
    assert.deepEqual(yield* archive.bySession(scope, alternateReference(other)), [collision]);
    assert.deepEqual(yield* archive.bySession(scope, alternateReference(session)), [first]);
    const alias: ProjectTodo = {
      ...collision,
      associations: [{ kind: "session", sessionId: alternateReference(other), title: "Legacy" }],
    };
    yield* storage.save(next(), { scope, items: [alias] });
    assert.deepEqual(yield* archive.bySession(scope, other), [first, alias]);
    assert.deepEqual(yield* archive.bySession(scope, session), [first]);
  }).pipe(Effect.provide(platform)),
);

it.effect(
  "restart uses only the JSON-selected generation, including after superseding an interrupted batch",
  () =>
    Effect.gen(function* () {
      const { restart, fs, document } = yield* setup();
      const { storage } = yield* restart();
      const { state } = yield* storage.load();
      const before = yield* fs.readFileString(document);
      const next = (items: readonly ProjectTodo[]) => ({
        ...state,
        projects: [
          {
            ...project,
            todos: { ...emptyProjectTodos(), items, archiveRevision: crypto.randomUUID() },
          },
        ],
      });
      const reopened = { ...first, state: "open" as const, revision: 6 };
      yield* storage.save(next([reopened]), { scope, items: [reopened] });
      const committed = yield* restart();
      assert.deepEqual((yield* committed.storage.load()).state.projects[0]?.todos?.items, [
        reopened,
      ]);
      assert.deepEqual(yield* committed.archive.get(scope, [first.id]), []);
      assert.deepEqual(yield* committed.archive.bySession(scope, session), []);
      // The same DB, but the crash occurred before the atomic JSON replacement.
      yield* fs.writeFileString(document, before);
      const previous = yield* restart();
      assert.deepEqual((yield* previous.storage.load()).state, state);
      assert.deepEqual(yield* previous.archive.bySession(scope, session), [first]);
      const edited = { ...first, revision: 6, title: "New title", associations: [] };
      yield* previous.storage.save(next([]), { scope, items: [edited] });
      const updated = yield* restart();
      yield* updated.storage.load();
      assert.deepEqual(yield* updated.archive.page(scope, undefined, 0, 10), {
        items: [edited, second],
        total: 2,
      });
      assert.deepEqual(yield* updated.archive.byTargets(scope, [`ref:${ref}`], 10), []);
      assert.deepEqual(yield* updated.archive.bySession(scope, session), []);
      const later = { ...second, title: "Last", revision: 6 };
      yield* updated.storage.save(next([]), { scope, items: [later] });
      assert.deepEqual(yield* updated.archive.page(scope, undefined, 0, 10), {
        items: [edited, later],
        total: 2,
      });
      yield* updated.storage.save({ ...state, projects: [] });
      yield* updated.storage.save({ ...state, projects: [project] });
      assert.deepEqual(yield* updated.archive.get(scope, [first.id]), []);
      yield* updated.storage.save(next([]), { scope, items: [second] });
      const readded = yield* restart();
      yield* readded.storage.load();
      assert.deepEqual(yield* readded.archive.page(scope, undefined, 0, 10), {
        items: [second],
        total: 1,
      });
      assert.deepEqual(yield* readded.archive.get(CAKE_CHAT_TODO_SCOPE, [first.id]), [globalItem]);
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "missing or mismatched SQLite archive fails closed without replacing the application or creating an empty DB",
  () =>
    Effect.gen(function* () {
      const { restart, fs, document, database } = yield* setup();
      const { storage, archive } = yield* restart();
      const { state } = yield* storage.load();
      const bytes = yield* fs.readFileString(document);
      yield* fs.rename(database, `${database}.backup`);
      assert.equal(
        (yield* Effect.flip(archive.get(scope, [first.id])))._tag,
        "ApplicationDecodeError",
      );
      assert.equal(
        (yield* Effect.flip((yield* restart()).storage.load()))._tag,
        "ApplicationDecodeError",
      );
      const changed = {
        ...state,
        cakeChatTodos: { ...emptyProjectTodos(), archiveRevision: crypto.randomUUID() },
      };
      assert.equal(
        (yield* Effect.flip(
          storage.save(changed, { scope: CAKE_CHAT_TODO_SCOPE, items: [globalItem] }),
        ))._tag,
        "ApplicationWriteError",
      );
      assert.equal(yield* fs.exists(database), false);
      assert.equal(yield* fs.readFileString(document), bytes);
      yield* fs.rename(`${database}.backup`, database);
      // A failure at the final SQL statement must roll back already-staged items and links.
      const db = new DatabaseSync(database);
      try {
        db.exec(
          "CREATE TRIGGER reject_batch BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT,'failed'); END",
        );
        assert.equal(
          (yield* Effect.flip(
            storage.save(changed, {
              scope: CAKE_CHAT_TODO_SCOPE,
              items: [{ ...globalItem, title: "Not committed" }],
            }),
          ))._tag,
          "ApplicationWriteError",
        );
        assert.equal(
          db.prepare("SELECT 1 FROM items WHERE title = 'not committed'").get(),
          undefined,
        );
        assert.equal(yield* fs.readFileString(document), bytes);
        assert.deepEqual(yield* archive.get(CAKE_CHAT_TODO_SCOPE, [first.id]), [globalItem]);
      } finally {
        db.close();
      }
      yield* fs.writeFileString(document, JSON.stringify({ version: 12, data: changed }));
      assert.equal(
        (yield* Effect.flip((yield* restart()).storage.load()))._tag,
        "ApplicationDecodeError",
      );
    }).pipe(Effect.provide(platform)),
);
