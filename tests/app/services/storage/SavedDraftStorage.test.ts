import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Deferred, Effect, Layer, Queue, Stream } from "effect";
import { describe, expect, it } from "vitest";
import {
  SavedDraftStorage,
  makeSavedDraftStorageLive,
} from "../../../../src/services/storage/SavedDraftStorage";
import type { SavedDraft } from "../../../../src/contracts/project-sessions/saved-draft-data";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const record: SavedDraft = {
  sessionId: "00000000-0000-4000-8000-000000000001",
  projectPath: "/project",
  workingDirectory: "/project",
  title: "Task",
  text: "Do it",
  attachments: [],
  labelIds: [],
  resolved: false,
  createdAt: "2026-01-01T00:00:00Z",
  modifiedAt: "2026-01-01T00:00:00Z",
  revision: 1,
  status: "saved",
};
const withStorage = async (run: (directory: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "cake-saved-drafts-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
const run = <A>(directory: string, effect: Effect.Effect<A, unknown, SavedDraftStorage>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(makeSavedDraftStorageLive(directory).pipe(Layer.provide(platform)))),
  );

describe("Saved Draft authority", () => {
  it("deletes an unresolved saved draft durably and rejects resolution metadata changes", async () => {
    await withStorage(async (directory) => {
      await run(
        directory,
        Effect.gen(function* () {
          const storage = yield* SavedDraftStorage;
          yield* storage.create(record);
          const resolution = yield* Effect.result(storage.update({ ...record, resolved: true }, 1));
          expect(resolution).toMatchObject({
            _tag: "Failure",
            failure: { message: "Drafts cannot be resolved or restored; delete the Draft instead" },
          });
          expect(yield* storage.list()).toEqual([record]);
          const stale = yield* Effect.result(storage.remove(record.sessionId, 0));
          expect(stale._tag).toBe("Failure");
          yield* storage.remove(record.sessionId, 1);
          expect(yield* storage.list()).toEqual([]);
        }),
      );
      expect(
        await run(
          directory,
          Effect.flatMap(SavedDraftStorage, (storage) => storage.list()),
        ),
      ).toEqual([]);
    });
  });

  it("retains historical resolved drafts and never deletes activating or activated records", async () => {
    await withStorage(async (directory) => {
      await run(
        directory,
        Effect.gen(function* () {
          const storage = yield* SavedDraftStorage;
          const historical = { ...record, resolved: true };
          yield* storage.create(historical);
          expect(yield* storage.list()).toEqual([historical]);
          yield* storage.remove(record.sessionId, 1);
          yield* storage.create(record);
          const claimed = yield* storage.claim(record.sessionId, 1, "/worktree");
          expect(
            (yield* Effect.result(storage.remove(record.sessionId, claimed.revision)))._tag,
          ).toBe("Failure");
          const completed = yield* storage.complete(record.sessionId, claimed.revision);
          expect(completed).toMatchObject({ text: "", attachments: [], status: "activated" });
          expect(
            (yield* Effect.result(storage.remove(record.sessionId, completed.revision)))._tag,
          ).toBe("Failure");
          expect(yield* storage.list()).toEqual([completed]);
        }),
      );
    });
  });

  it("compacts older activated receipts without touching saved or claimed inputs", async () => {
    await withStorage(async (directory) => {
      const activated = {
        ...record,
        workingDirectory: "/worktree",
        status: "activated",
        revision: 3,
        attachments: [
          {
            kind: "image",
            data: "a".repeat(1024 * 1024),
            mimeType: "image/png",
            name: "legacy.png",
          },
        ],
      } satisfies SavedDraft;
      const saved = { ...record, sessionId: crypto.randomUUID(), text: "Unsent draft" };
      const claimed = {
        ...record,
        sessionId: crypto.randomUUID(),
        status: "activating",
        revision: 2,
        text: "Possibly unsent draft",
      } satisfies SavedDraft;
      const file = join(directory, "saved-drafts.json");
      await writeFile(file, JSON.stringify({ version: 1, records: [activated, saved, claimed] }));
      const expected = [{ ...activated, text: "", attachments: [] }, saved, claimed];
      const list = Effect.flatMap(SavedDraftStorage, (storage) => storage.list());
      expect(await run(directory, list)).toEqual(expected);
      const rewritten = await readFile(file, "utf8");
      expect(rewritten.length).toBeLessThan(2048);
      expect(await run(directory, list)).toEqual(expected);
      expect(await readFile(file, "utf8")).toBe(rewritten);
    });
  });

  it("persists revisions through restart, rejects a stale client and admits one activation claim", async () => {
    await withStorage(async (directory) => {
      await run(
        directory,
        Effect.gen(function* () {
          yield* (yield* SavedDraftStorage).create(record);
        }),
      );
      const results = await run(
        directory,
        Effect.gen(function* () {
          const store = yield* SavedDraftStorage;
          const twoClients = yield* store.list();
          const updated = yield* store.update({ ...twoClients[0]!, text: "Second version" }, 1);
          const stale = yield* Effect.result(
            store.update({ ...twoClients[0]!, text: "Stale version" }, 1),
          );
          const claims = yield* Effect.all(
            [
              Effect.result(store.claim(record.sessionId, updated.revision, "/project")),
              Effect.result(store.claim(record.sessionId, updated.revision, "/project")),
            ],
            { concurrency: "unbounded" },
          );
          return { updated, stale, claims };
        }),
      );
      expect(results.updated.text).toBe("Second version");
      expect(results.stale._tag).toBe("Failure");
      expect(results.claims.filter((result) => result._tag === "Success")).toHaveLength(1);
      const [saved] = await run(
        directory,
        Effect.flatMap(SavedDraftStorage, (storage) => storage.list()),
      );
      expect(saved?.status).toBe("activating");
      expect(saved?.revision).toBe(3);
      const persisted = JSON.parse(await readFile(join(directory, "saved-drafts.json"), "utf8"));
      expect(persisted.records).toHaveLength(1);
    });
  });

  it("writes never wait for an observer that stopped reading; it re-reads when resumed", async () => {
    await withStorage(async (directory) => {
      await run(
        directory,
        Effect.gen(function* () {
          const storage = yield* SavedDraftStorage;
          yield* storage.create(record);
          const subscribed = yield* Deferred.make<void>();
          const resume = yield* Deferred.make<void>();
          const observed = yield* Queue.unbounded<ReadonlyArray<SavedDraft>>();
          yield* storage.observe().pipe(
            Stream.tap(() =>
              Deferred.succeed(subscribed, undefined).pipe(Effect.andThen(Deferred.await(resume))),
            ),
            Stream.runForEach((records) => Queue.offer(observed, records)),
            Effect.forkScoped,
          );
          yield* Deferred.await(subscribed);
          let latest = record;
          // Each write publishes while holding the file lock; a full buffer used to stall here.
          for (let edit = 1; edit <= 1_100; edit++)
            latest = yield* storage.update({ ...latest, text: `Edit ${edit}` }, latest.revision);
          yield* Deferred.succeed(resume, undefined);
          expect(yield* Queue.take(observed)).toEqual([record]);
          expect(yield* Queue.take(observed)).toEqual([latest]);
          expect(latest.text).toBe("Edit 1100");
        }).pipe(Effect.scoped),
      );
    });
  });
});
