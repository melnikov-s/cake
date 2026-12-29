import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { createHash } from "node:crypto";
import { stat, utimes } from "node:fs/promises";
import { afterEach, vi } from "vitest";
import {
  Cache,
  Clock,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  PlatformError,
  Stream,
} from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  cakeWorkspaceSessionDirectory,
  streamWorkspaceSessions,
} from "../../../../src/services/pi/runtime/session-discovery";
import { SessionArchiveStorage } from "../../../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../../../src/services/storage/SessionArchiveStorageLive";
import * as sessionFiles from "../../../../src/services/storage/session-files";
import * as routingIndexes from "../../../../src/services/storage/session-routing-index-cache";

const PlatformLive = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

const runArchive = <A, E>(
  metadataRoot: string,
  use: (storage: SessionArchiveStorage["Service"]) => Effect.Effect<A, E>,
  roots = { activeRoot: `${metadataRoot}/active`, resolvedRoot: `${metadataRoot}/resolved` },
) =>
  Effect.flatMap(SessionArchiveStorage, use).pipe(
    Effect.provide(
      makeSessionArchiveStorageLive(metadataRoot, roots).pipe(Layer.provide(PlatformLive)),
    ),
  );

const makeFixture = Effect.fn("SessionArchiveStorage.test.makeFixture")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cake-session-archive-" });
  const activeRoot = path.join(cwd, "active");
  const resolvedRoot = path.join(cwd, "resolved");
  const activeDirectory = cakeWorkspaceSessionDirectory(cwd, activeRoot);
  const now = yield* Clock.currentTimeMillis;
  const timestamp = new Date(now).toISOString();
  yield* fileSystem.makeDirectory(activeDirectory, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(activeDirectory, "2026-01-01T00-00-00-000Z_session-1.jsonl"),
    `${[
      { type: "session", version: 3, id: "session-1", timestamp, cwd },
      {
        type: "message",
        id: "user-1",
        parentId: null,
        timestamp,
        message: { role: "user", content: "Archived work", timestamp: now },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  return {
    cwd,
    activeRoot,
    resolvedRoot,
    sessionFile: path.join(activeDirectory, "2026-01-01T00-00-00-000Z_session-1.jsonl"),
  };
});

const makeMetadataRoot = Effect.fn("SessionArchiveStorage.test.makeMetadataRoot")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "cake-session-archive-metadata-",
  });
  return path.join(directory, "archive");
});

const withPlatform = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(PlatformLive));

const runInstrumentedArchive = <A, E>(
  metadataRoot: string,
  roots: { activeRoot: string; resolvedRoot: string },
  fs: FileSystem.FileSystem,
  use: (storage: SessionArchiveStorage["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.flatMap(SessionArchiveStorage, use).pipe(
    Effect.provide(
      makeSessionArchiveStorageLive(metadataRoot, roots).pipe(
        Layer.provide(Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, fs), NodePath.layer)),
      ),
    ),
  );

const testIoError = (method: string) =>
  PlatformError.systemError({ _tag: "Unknown", module: "ArchiveCacheTest", method });

describe("SessionArchiveStorage", () => {
  afterEach(() => vi.restoreAllMocks());

  it.effect(
    "publishes a linked archive or restore in one index write even after a failed commit and restart",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const root = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const context = { projectPath: location.cwd, projectName: "Project" };
          const second = location.sessionFile.replace("session-1.jsonl", "session-2.jsonl");
          yield* fs.writeFileString(
            second,
            (yield* fs.readFileString(location.sessionFile)).replaceAll("session-1", "session-2"),
          );
          const linked = ["session-1"];
          const broken = {
            ...fs,
            rename: (source: string, destination: string) =>
              destination === `${root}/resolution.json`
                ? Effect.fail(testIoError("indexCommit"))
                : fs.rename(source, destination),
          };
          const archive = (storage: SessionArchiveStorage["Service"]) =>
            storage.resolveProject("session-2", location, context, linked);
          const restore = (storage: SessionArchiveStorage["Service"]) =>
            storage.restoreProject("session-2", linked);
          const check = (resolved: boolean) =>
            runArchive(
              root,
              (storage) =>
                Effect.gen(function* () {
                  expect(yield* storage.resolvedIds(location)).toEqual(
                    new Set(resolved ? ["session-1", "session-2"] : []),
                  );
                  const rows = yield* Stream.runCollect(storage.resolvedProjects(location.cwd));
                  expect(rows.length).toBe(resolved ? 2 : 0);
                  for (const id of ["session-1", "session-2"])
                    expect(Boolean(yield* storage.resolvedProjectEntry(id))).toBe(resolved);
                }),
              location,
            );
          yield* runInstrumentedArchive(root, location, broken, (storage) =>
            Effect.flip(archive(storage)),
          );
          yield* check(false);
          yield* runArchive(root, archive, location);
          yield* check(true);
          yield* runInstrumentedArchive(root, location, broken, (storage) =>
            Effect.flip(restore(storage)),
          );
          yield* check(true);
          yield* runArchive(root, restore, location);
          yield* check(false);
        }),
      ),
  );

  it.effect("revalidates warm routes for external collisions, moves and missing files", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const first = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const cwd = `${first.cwd}/other-checkout`;
        const directory = cakeWorkspaceSessionDirectory(cwd, first.activeRoot);
        const sessionFile = `${directory}/2026-01-01T00-00-00-000Z_session-1.jsonl`;
        const second = { ...first, cwd, sessionFile };
        yield* fs.makeDirectory(directory, { recursive: true });
        const listings = vi.spyOn(sessionFiles, "readSessionDirectoryIndex");
        yield* runArchive(
          metadataRoot,
          (storage) =>
            Effect.gen(function* () {
              const locate = () =>
                storage.locateAcross("session-1", [first, second], (item) => item);
              expect(yield* locate()).toEqual([first]);
              expect(listings).toHaveBeenCalledTimes(2);
              expect(yield* locate()).toEqual([first]);
              expect(listings).toHaveBeenCalledTimes(2);

              yield* fs.copyFile(first.sessionFile, second.sessionFile);
              expect(yield* locate()).toEqual([first, second]);
              expect(listings).toHaveBeenCalledTimes(3);
              yield* fs.remove(first.sessionFile);
              expect(yield* locate()).toEqual([second]);

              const duplicate = `${directory}/2026-01-02T00-00-00-000Z_session-1.jsonl`;
              yield* fs.copyFile(second.sessionFile, duplicate);
              const duplicateError = yield* locate().pipe(Effect.flip);
              expect(duplicateError.message).toContain("Session ID collision detected");
              const directDuplicate = yield* storage.locate("session-1", second).pipe(Effect.flip);
              expect(directDuplicate.message).toContain("Session ID collision detected");
              yield* fs.remove(duplicate);
              expect(yield* storage.locate("session-1", second)).toBe("active");

              const legacy = cakeWorkspaceSessionDirectory(cwd, second.resolvedRoot);
              const legacyFile = `${legacy}/2026-01-01T00-00-00-000Z_session-1.jsonl`;
              yield* fs.makeDirectory(legacy, { recursive: true });
              yield* fs.copyFile(second.sessionFile, legacyFile);
              const namespaceError = yield* locate().pipe(Effect.flip);
              expect(namespaceError.message).toContain("exists in both namespaces");
              yield* fs.remove(second.sessionFile);
              expect(yield* locate()).toEqual([second]);
              expect(yield* storage.locate("session-1", second)).toBe("resolved");
              expect(yield* fs.exists(legacyFile)).toBe(false);

              yield* fs.remove(second.sessionFile);
              expect(yield* locate()).toEqual([]);
              expect(yield* storage.locate("session-1", second)).toBeUndefined();
              // A former negative entry must not hide a newly created namespace.
              yield* fs.remove(directory, { recursive: true });
              yield* fs.writeFileString(directory, "not a directory");
              const badDirectory = yield* locate().pipe(Effect.flip);
              expect(badDirectory.message).toContain("Not a Pi session directory");
            }),
          first,
        );
      }),
    ),
  );

  it.live("retains only one filename index across repeated changes to a large directory", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const directory = cakeWorkspaceSessionDirectory(location.cwd, location.activeRoot);
        yield* Effect.forEach(
          Array.from(
            { length: 1_000 },
            (_, i) => `${directory}/2026-01-01T00-00-00-000Z_extra-${i}.jsonl`,
          ),
          (file) => fs.writeFileString(file, ""),
          { concurrency: 16, discard: true },
        );
        const makeCache = routingIndexes.makeSessionDirectoryIndexCache;
        const cache = yield* makeCache();
        vi.spyOn(routingIndexes, "makeSessionDirectoryIndexCache").mockImplementation(() =>
          Effect.succeed(cache),
        );
        const listings = vi.spyOn(sessionFiles, "readSessionDirectoryIndex");
        yield* runArchive(
          metadataRoot,
          (storage) =>
            Effect.gen(function* () {
              const miss = () => storage.locateAcross("missing-id", [location], (item) => item);
              const churn = `${directory}/not-a-session`;
              for (let generation = 0; generation < 40; generation++) {
                if (generation % 2 === 0) yield* fs.writeFileString(churn, "");
                else yield* fs.remove(churn);
                expect(yield* miss()).toEqual([]);
                expect(yield* miss()).toEqual([]);
                expect(listings).toHaveBeenCalledTimes(generation + 1);
                const retained = [...(yield* Cache.entries(cache))];
                expect(retained.map(([key, item]) => [key, item?.index.size])).toEqual([
                  [directory, 1_001],
                ]);
              }
              yield* fs.remove(directory, { recursive: true });
              expect(yield* miss()).toEqual([]);
              expect(yield* Cache.size(cache)).toBe(0);
            }),
          location,
        );
      }),
    ),
  );

  it.effect("batches recovery presence after legacy migration and observes later deletions", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const legacy = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
        yield* fs.makeDirectory(legacy, { recursive: true });
        yield* fs.writeFileString(`${legacy}/2026-01-01T00-00-00-000Z_legacy.jsonl`, "");
        const batches = vi.spyOn(sessionFiles, "findSessionFilesByIds");
        yield* runArchive(
          metadataRoot,
          (storage) =>
            Effect.gen(function* () {
              expect(
                yield* storage.locateMany(["session-1", "legacy", "missing"], location),
              ).toEqual(new Set(["session-1", "legacy"]));
              expect(batches).toHaveBeenCalledTimes(1);
              expect(yield* storage.locate("legacy", location)).toBe("resolved");
              yield* fs.remove(location.sessionFile);
              expect(yield* storage.locateMany(["session-1", "legacy"], location)).toEqual(
                new Set(["legacy"]),
              );
              expect(batches).toHaveBeenCalledTimes(2);
            }),
          location,
        );
      }),
    ),
  );

  it.effect(
    "batch presence preserves corrupt resolution metadata instead of treating it as absent",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory(metadataRoot, { recursive: true });
          const index = `${metadataRoot}/resolution.json`;
          yield* fs.writeFileString(index, "{bad json");
          const result = yield* runArchive(
            metadataRoot,
            (storage) => storage.locateMany(["session-1"], location).pipe(Effect.result),
            location,
          );
          expect(result._tag).toBe("Failure");
          expect(yield* fs.readFileString(index)).toBe("{bad json");
        }),
      ),
  );

  it.effect("retains only unchanged decoded metadata and skips repeated legacy scans", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const indexPath = `${metadataRoot}/resolution.json`;
        const scans = vi.spyOn(sessionFiles, "streamSessionFiles");
        let reads = 0;
        const counting = FileSystem.makeNoop({
          ...fs,
          readFileString: (file, encoding) => {
            if (file === indexPath) reads++;
            return fs.readFileString(file, encoding);
          },
        });
        yield* runInstrumentedArchive(metadataRoot, location, counting, (storage) =>
          Effect.gen(function* () {
            yield* storage.resolveProject("session-1", location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
            });
            const snapshot = yield* storage.resolutionSnapshot();
            for (let i = 0; i < 100; i++) {
              expect([...(yield* storage.resolvedIds({ ...location }))]).toEqual(["session-1"]);
              expect(yield* storage.locate("session-1", { ...location })).toBe("resolved");
              expect(yield* storage.resolvedEntry("session-1", { ...location })).toMatchObject({
                id: "session-1",
              });
              expect(yield* storage.resolvedProjectEntry("session-1")).toMatchObject({
                sessionId: "session-1",
              });
              // Identity proves that decoding, not just disk IO, is retained.
              expect(yield* storage.resolutionSnapshot()).toBe(snapshot);
            }
            expect(Object.isFrozen(snapshot)).toBe(true);
            expect(Object.isFrozen(snapshot.directories)).toBe(true);
            expect(Object.values(snapshot.directories).every(Object.isFrozen)).toBe(true);
            expect(reads).toBe(1);
            expect(scans).toHaveBeenCalledTimes(1);
          }),
        );
      }),
    ),
  );

  it.effect("uses stored titles and batches honest legacy fallback once per location", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const transcript = yield* fs.readFileString(location.sessionFile);
        yield* fs.writeFileString(
          path.join(path.dirname(location.sessionFile), "2026-01-01T00-00-00-000Z_session-2.jsonl"),
          transcript.replaceAll("session-1", "session-2").replace("Archived work", "Second title"),
        );
        yield* runArchive(
          metadataRoot,
          (storage) =>
            Effect.gen(function* () {
              for (const id of ["session-1", "session-2"])
                yield* storage.resolveProject(id, location, {
                  projectPath: "/projects/cake",
                  projectName: "Cake",
                });
              const entries = yield* storage
                .resolvedProjects("/projects/cake")
                .pipe(Stream.runCollect);
              const discovery = vi.spyOn(sessionFiles, "findSessionFilesByIds");
              expect([...(yield* storage.projectTitles(entries))].sort()).toEqual([
                ["session-1", "Archived work"],
                ["session-2", "Second title"],
              ]);
              expect(discovery).not.toHaveBeenCalled();
              // Renaming an archived session refreshes the same idempotent projection.
              yield* fs.writeFileString(
                location.sessionFile,
                transcript +
                  JSON.stringify({
                    type: "session_info",
                    id: "name",
                    parentId: "user-1",
                    timestamp: "2026-01-02T00:00:00.000Z",
                    name: "Renamed archive",
                  }) +
                  "\n",
              );
              expect(
                yield* storage.resolveProject("session-1", location, {
                  projectPath: "/projects/cake",
                  projectName: "Cake",
                }),
              ).toBe(false);
              const renamed = yield* storage
                .resolvedProjects("/projects/cake")
                .pipe(Stream.runCollect);
              expect((yield* storage.projectTitles(renamed)).get("session-1")).toBe(
                "Renamed archive",
              );
              const legacy = entries.map(({ title: _title, ...entry }) => entry);
              expect([...(yield* storage.projectTitles(legacy))].sort()).toEqual([
                ["session-1", "Renamed archive"],
                ["session-2", "Second title"],
              ]);
              expect(discovery).toHaveBeenCalledTimes(1);
              yield* fs.remove(location.sessionFile);
              const titles = yield* storage.projectTitles(legacy);
              expect(titles.has("session-1")).toBe(false);
              expect(titles.get("session-2")).toBe("Second title");
              yield* fs.writeFileString(
                path.join(
                  path.dirname(location.sessionFile),
                  "2026-01-01T00-00-00-000Z_session-2.jsonl",
                ),
                "",
              );
              const failure = yield* storage.projectTitles(legacy).pipe(Effect.flip);
              expect(failure.operation).toBe("projectTitles");
              expect(failure.sessionId).toBe("session-2");
            }),
          location,
        );
      }),
    ),
  );

  it.effect("keys migration by effective directory routing as well as configured roots", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const originalRouter = sessionFiles.makeSessionRouter;
        let routingVersion = "";
        vi.spyOn(sessionFiles, "makeSessionRouter").mockImplementation(() => {
          const route = originalRouter();
          return (input) => ({
            ...route(input),
            directory: `${route(input).directory}${routingVersion}`,
          });
        });
        const scans = vi.spyOn(sessionFiles, "streamSessionFiles");
        yield* runArchive(metadataRoot, (storage) =>
          Effect.gen(function* () {
            yield* storage.resolvedIds(location);
            yield* storage.resolvedIds({ ...location });
            expect(scans).toHaveBeenCalledTimes(1);
            routingVersion = "-changed-routing";
            yield* storage.resolvedIds(location);
            yield* storage.resolvedIds({ ...location });
            expect(scans).toHaveBeenCalledTimes(2);
          }),
        );
      }),
    ),
  );

  it.effect(
    "shares concurrent legacy initialization and rereads persisted resolution on restart",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
          const archivedFile = path.join(directory, path.basename(location.sessionFile));
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.rename(location.sessionFile, archivedFile);
          const scans = vi.spyOn(sessionFiles, "streamSessionFiles");
          let moves = 0;
          const counting = FileSystem.makeNoop({
            ...fs,
            rename: (source, destination) => {
              if (source === archivedFile) moves++;
              return fs.rename(source, destination);
            },
          });
          yield* runInstrumentedArchive(metadataRoot, location, counting, (storage) =>
            Effect.gen(function* () {
              const results = yield* Effect.all(
                Array.from({ length: 20 }, () => storage.resolvedIds({ ...location })),
                { concurrency: "unbounded" },
              );
              expect(results.every((ids) => ids.has("session-1"))).toBe(true);
              expect(moves).toBe(1);
              expect(scans).toHaveBeenCalledTimes(1);
            }),
          );
          expect(yield* fs.exists(archivedFile)).toBe(false);
          expect(yield* fs.exists(location.sessionFile)).toBe(true);
          expect([
            ...(yield* runArchive(metadataRoot, (storage) => storage.resolvedIds(location))),
          ]).toEqual(["session-1"]);
          expect(scans).toHaveBeenCalledTimes(2);
        }),
      ),
  );

  it.effect(
    "retries a failed migration in the same service after the resolution write commits",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
          const archivedFile = path.join(directory, path.basename(location.sessionFile));
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.rename(location.sessionFile, archivedFile);
          const scans = vi.spyOn(sessionFiles, "streamSessionFiles");
          let failMove = true;
          const controlled = FileSystem.makeNoop({
            ...fs,
            rename: (source, destination) => {
              if (source === archivedFile && failMove) {
                failMove = false;
                return Effect.fail(testIoError("rename"));
              }
              return fs.rename(source, destination);
            },
          });
          yield* runInstrumentedArchive(metadataRoot, location, controlled, (storage) =>
            Effect.gen(function* () {
              expect((yield* storage.resolvedIds(location).pipe(Effect.flip)).operation).toBe(
                "migrateLocation",
              );
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-1"]);
              expect(yield* fs.exists(archivedFile)).toBe(true);
              expect([...(yield* storage.resolvedIds({ ...location }))]).toEqual(["session-1"]);
              expect(yield* storage.locate("session-1", location)).toBe("resolved");
              expect(scans).toHaveBeenCalledTimes(2);
            }),
          );
          expect(yield* fs.exists(archivedFile)).toBe(false);
        }),
      ),
  );

  it.effect("retries interrupted and failed legacy scans without retaining false success", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const scans = vi.spyOn(sessionFiles, "streamSessionFiles");
        scans.mockImplementationOnce(() =>
          Stream.fromEffect(
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
          ).pipe(Stream.drain),
        );
        scans.mockImplementationOnce(() =>
          Stream.fail(sessionFiles.sessionFilesError()("transient scan error")),
        );
        yield* runArchive(metadataRoot, (storage) =>
          Effect.gen(function* () {
            const interrupted = yield* storage.resolvedIds(location).pipe(Effect.forkChild);
            yield* Deferred.await(entered);
            yield* Fiber.interrupt(interrupted);
            expect((yield* storage.resolvedIds(location).pipe(Effect.flip)).operation).toBe(
              "migrateLocation",
            );
            expect([...(yield* storage.resolvedIds(location))]).toEqual([]);
            expect([...(yield* storage.resolvedIds({ ...location }))]).toEqual([]);
            expect(scans).toHaveBeenCalledTimes(3);
          }),
        );
      }),
    ),
  );

  it.effect("serializes cold index initialization with concurrent resolution writes", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const first = yield* makeFixture();
        const second = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const indexPath = `${metadataRoot}/resolution.json`;
        yield* fs.makeDirectory(metadataRoot, { recursive: true });
        yield* fs.writeFileString(indexPath, JSON.stringify({ version: 1, directories: {} }));
        const reading = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        const controlled = FileSystem.makeNoop({
          ...fs,
          readFileString: (file, encoding) =>
            file === indexPath && reads++ === 0
              ? fs.readFileString(file, encoding).pipe(
                  Effect.tap(() => Deferred.succeed(reading, undefined)),
                  Effect.tap(() => Deferred.await(release)),
                )
              : fs.readFileString(file, encoding),
        });
        yield* runInstrumentedArchive(metadataRoot, first, controlled, (storage) =>
          Effect.gen(function* () {
            const coldRead = yield* storage.resolutionSnapshot().pipe(Effect.forkChild);
            yield* Deferred.await(reading);
            const writes = yield* Effect.all(
              [storage.resolve("session-1", first), storage.resolve("session-1", second)],
              { concurrency: "unbounded" },
            ).pipe(Effect.forkChild);
            yield* Deferred.succeed(release, undefined);
            expect((yield* Fiber.join(coldRead)).directories).toEqual({});
            expect(yield* Fiber.join(writes)).toEqual([true, true]);
            expect(Object.values((yield* storage.resolutionSnapshot()).directories)).toEqual([
              ["session-1"],
              ["session-1"],
            ]);
            yield* storage.restore("session-1", first);
            expect([...(yield* storage.resolvedIds(first))]).toEqual([]);
            expect([...(yield* storage.resolvedIds(second))]).toEqual(["session-1"]);
          }),
        );
        expect(
          Object.values(
            (yield* runArchive(metadataRoot, (storage) => storage.resolutionSnapshot()))
              .directories,
          ),
        ).toEqual([["session-1"]]);
      }),
    ),
  );

  it.effect("invalidates warm metadata after relocation and preserves other directories", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const from = yield* makeFixture();
        const to = yield* makeFixture();
        const other = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove(to.sessionFile);
        yield* runArchive(metadataRoot, (storage) =>
          Effect.gen(function* () {
            yield* storage.resolve("session-1", from);
            yield* storage.resolve("session-1", other);
            yield* storage.resolutionSnapshot();
            yield* fs.rename(from.sessionFile, to.sessionFile);
            yield* storage.relocate("session-1", from, to, true);
            expect([...(yield* storage.recordedResolvedIds(from))]).toEqual([]);
            expect([...(yield* storage.recordedResolvedIds(to))]).toEqual(["session-1"]);
            expect([...(yield* storage.recordedResolvedIds(other))]).toEqual(["session-1"]);
          }),
        );
        expect(yield* runArchive(metadataRoot, (storage) => storage.locate("session-1", to))).toBe(
          "resolved",
        );
      }),
    ),
  );

  it.effect(
    "observes other service writers, external corruption, deletion and in-place edits",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const indexPath = `${metadataRoot}/resolution.json`;
          yield* runArchive(metadataRoot, (storage) =>
            Effect.gen(function* () {
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual([]);
              yield* runArchive(metadataRoot, (other) => other.resolve("session-1", location));
              expect(yield* storage.locate("session-1", location)).toBe("resolved");
              yield* runArchive(metadataRoot, (other) => other.restore("session-1", location));
              expect(yield* storage.locate("session-1", location)).toBe("active");
              yield* storage.resolve("session-1", location);
              const persisted = yield* fs.readFileString(indexPath);
              const before = yield* Effect.promise(() => stat(indexPath));
              // Same byte length and restored mtime must still invalidate via ctime.
              yield* fs.writeFileString(indexPath, persisted.replace("session-1", "session-2"));
              yield* Effect.promise(() => utimes(indexPath, before.atime, before.mtime));
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-2"]);
              yield* fs.writeFileString(`${indexPath}.external`, "{ broken");
              yield* fs.rename(`${indexPath}.external`, indexPath);
              for (let attempt = 0; attempt < 2; attempt++)
                expect((yield* storage.resolutionSnapshot().pipe(Effect.flip)).operation).toBe(
                  "resolution",
                );
              yield* fs.writeFileString(indexPath, persisted);
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-1"]);
              yield* fs.remove(indexPath);
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual([]);
              yield* storage.resolve("session-1", location);
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-1"]);
            }),
          );
        }),
      ),
  );

  it.effect(
    "retries transient index reads without retaining a failed decode or false empty state",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const indexPath = `${metadataRoot}/resolution.json`;
          yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location));
          let reads = 0;
          const controlled = FileSystem.makeNoop({
            ...fs,
            readFileString: (file, encoding) => {
              if (file === indexPath && reads++ === 0) return Effect.fail(testIoError("read"));
              return fs.readFileString(file, encoding);
            },
          });
          yield* runInstrumentedArchive(metadataRoot, location, controlled, (storage) =>
            Effect.gen(function* () {
              expect((yield* storage.resolutionSnapshot().pipe(Effect.flip)).operation).toBe(
                "resolution",
              );
              expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-1"]);
              yield* storage.resolutionSnapshot();
              expect(reads).toBe(2);
            }),
          );
        }),
      ),
  );

  it.effect("retries interrupted index initialization in the same service", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const indexPath = `${metadataRoot}/resolution.json`;
        yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location));
        const reading = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        const controlled = FileSystem.makeNoop({
          ...fs,
          readFileString: (file, encoding) =>
            file === indexPath && reads++ === 0
              ? Deferred.succeed(reading, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(fs.readFileString(file, encoding)),
                )
              : fs.readFileString(file, encoding),
        });
        yield* runInstrumentedArchive(metadataRoot, location, controlled, (storage) =>
          Effect.gen(function* () {
            const interrupted = yield* storage.resolutionSnapshot().pipe(Effect.forkChild);
            yield* Deferred.await(reading);
            yield* Fiber.interrupt(interrupted);
            expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-1"]);
            expect(reads).toBe(2);
          }),
        );
      }),
    ),
  );

  it.effect("does not publish failed resolution writes and retries them in the same service", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const indexPath = `${metadataRoot}/resolution.json`;
        let failCommit = true;
        const controlled = FileSystem.makeNoop({
          ...fs,
          rename: (source, destination) => {
            if (destination === indexPath && failCommit) {
              failCommit = false;
              return Effect.fail(testIoError("rename"));
            }
            return fs.rename(source, destination);
          },
        });
        yield* runInstrumentedArchive(metadataRoot, location, controlled, (storage) =>
          Effect.gen(function* () {
            expect([...(yield* storage.recordedResolvedIds(location))]).toEqual([]);
            expect(
              (yield* storage.resolve("session-1", location).pipe(Effect.flip)).operation,
            ).toBe("resolve");
            expect(yield* fs.exists(indexPath)).toBe(false);
            expect([...(yield* storage.recordedResolvedIds(location))]).toEqual([]);
            expect(yield* storage.resolve("session-1", location)).toBe(true);
            expect([...(yield* storage.recordedResolvedIds(location))]).toEqual(["session-1"]);
          }),
        );
        expect([
          ...(yield* runArchive(metadataRoot, (storage) => storage.recordedResolvedIds(location))),
        ]).toEqual(["session-1"]);
      }),
    ),
  );

  it.effect(
    "resolves and restores one in-place namespace without treating its transcript as a legacy duplicate",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const fixture = yield* makeFixture();
          const location = { ...fixture, resolvedRoot: fixture.activeRoot };
          const metadataRoot = yield* makeMetadataRoot();
          const original = yield* fs.readFileString(fixture.sessionFile);
          const before = yield* Effect.promise(() => stat(fixture.sessionFile));
          yield* runArchive(
            metadataRoot,
            (archive) =>
              Effect.gen(function* () {
                expect(yield* archive.resolve("session-1", location)).toBe(true);
                expect(yield* archive.resolve("session-1", location)).toBe(false);
                expect((yield* archive.resolvedIds(location)).has("session-1")).toBe(true);
                expect(yield* archive.locate("session-1", location)).toBe("resolved");
                expect(yield* archive.restore("session-1", location)).toBe(true);
                expect(yield* archive.restore("session-1", location)).toBe(false);
                expect((yield* archive.recordedResolvedIds(location)).has("session-1")).toBe(false);
                expect(yield* archive.locate("session-1", location)).toBe("active");
              }),
            location,
          );
          expect(yield* fs.readFileString(fixture.sessionFile)).toBe(original);
          expect((yield* Effect.promise(() => stat(fixture.sessionFile))).ino).toBe(before.ino);
        }),
      ),
  );

  it.effect(
    "resolution snapshot reads the existing metadata index exactly once, without archives, migrations or transcripts",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const metadataRoot = yield* fs.makeTempDirectoryScoped({
            prefix: "cake-resolution-snapshot-",
          });
          const indexPath = `${metadataRoot}/resolution.json`;
          const document = {
            version: 1,
            directories: { "/sessions/project": ["resolved-session"] },
          };
          yield* fs.writeFileString(indexPath, JSON.stringify(document));
          const reads: string[] = [];
          const scans: string[] = [];
          const instrumented = Layer.succeed(FileSystem.FileSystem, {
            ...fs,
            readFileString: (...args) => {
              reads.push(args[0]);
              return fs.readFileString(...args);
            },
            readDirectory: (...args) => {
              scans.push(args[0]);
              return fs.readDirectory(...args);
            },
          });
          const snapshot = yield* Effect.flatMap(SessionArchiveStorage, (storage) =>
            storage.resolutionSnapshot(),
          ).pipe(
            Effect.provide(
              makeSessionArchiveStorageLive(metadataRoot, {
                activeRoot: "/sessions",
                resolvedRoot: "/resolved",
              }).pipe(Layer.provide(Layer.mergeAll(instrumented, NodePath.layer))),
            ),
          );
          expect(snapshot).toEqual(document);
          expect(reads).toEqual([indexPath]);
          expect(scans).toEqual([]);
        }),
      ),
  );
  it.effect("migrates stale v1 Pi roots without modifying either transcript copy", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const hash = (value: string) => createHash("sha256").update(value).digest("hex");
        const entryPath = path.join(
          metadataRoot,
          "projects",
          hash("/projects/cake"),
          `${hash("session-1")}.json`,
        );
        const original = yield* fs.readFileString(location.sessionFile);
        yield* runArchive(
          metadataRoot,
          (storage) =>
            storage.resolveProject("session-1", location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
              worktreeName: "archive-index",
            }),
          location,
        );
        const oldRoots = {
          activeRoot: path.join(location.cwd, "old-pi", "sessions"),
          resolvedRoot: path.join(location.cwd, "old-pi", "resolved"),
        };
        const oldDirectory = cakeWorkspaceSessionDirectory(location.cwd, oldRoots.activeRoot);
        const oldCopy = path.join(oldDirectory, path.basename(location.sessionFile));
        yield* fs.makeDirectory(oldDirectory, { recursive: true });
        yield* fs.writeFileString(oldCopy, original);
        const stored = JSON.parse(yield* fs.readFileString(entryPath));
        yield* fs.writeFileString(
          entryPath,
          JSON.stringify({ ...stored, ...oldRoots, version: 1 }),
        );
        const migrated = yield* runArchive(
          metadataRoot,
          (storage) => storage.resolvedProjects("/projects/cake").pipe(Stream.runCollect),
          location,
        );
        expect(migrated).toEqual([
          expect.objectContaining({
            version: 2,
            activeRoot: location.activeRoot,
            resolvedRoot: location.resolvedRoot,
            worktreeName: "archive-index",
          }),
        ]);
        expect(JSON.parse(yield* fs.readFileString(entryPath))).toEqual(migrated[0]);
        expect(yield* fs.readFileString(location.sessionFile)).toBe(original);
        expect(yield* fs.readFileString(oldCopy)).toBe(original);
        yield* runArchive(metadataRoot, (storage) => storage.restoreProject("session-1"), location);
        expect(yield* fs.readFileString(location.sessionFile)).toBe(original);
        expect(yield* fs.readFileString(oldCopy)).toBe(original);
        expect(
          yield* runArchive(
            metadataRoot,
            (storage) => storage.locate("session-1", location),
            location,
          ),
        ).toBe("active");
      }),
    ),
  );

  it.effect("relocates a legacy-only archived transcript when migrating its index", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const hash = (value: string) => createHash("sha256").update(value).digest("hex");
        const entryPath = path.join(
          metadataRoot,
          "projects",
          hash("/projects/cake"),
          `${hash("session-1")}.json`,
        );
        yield* runArchive(
          metadataRoot,
          (storage) =>
            storage.resolveProject("session-1", location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
            }),
          location,
        );
        const archivedDirectory = cakeWorkspaceSessionDirectory(
          location.cwd,
          location.resolvedRoot,
        );
        yield* fs.makeDirectory(archivedDirectory, { recursive: true });
        yield* fs.rename(
          location.sessionFile,
          path.join(archivedDirectory, path.basename(location.sessionFile)),
        );
        const stored = JSON.parse(yield* fs.readFileString(entryPath));
        yield* fs.writeFileString(entryPath, JSON.stringify({ ...stored, version: 1 }));
        const roots = {
          activeRoot: path.join(location.cwd, "cake", "active"),
          resolvedRoot: path.join(location.cwd, "cake", "resolved"),
        };
        const migrated = yield* runArchive(
          metadataRoot,
          (storage) =>
            Effect.gen(function* () {
              // A successful empty scan must be invalidated when V1 root rebinding
              // subsequently brings an archive into this namespace.
              expect([...(yield* storage.resolvedIds({ ...location, ...roots }))]).toEqual([]);
              // Relocation's V1 read may consult the index too; it must not hold
              // the index semaphore recursively while rebinding the entry.
              yield* storage.relocate("session-1", location, { ...location, ...roots }, true);
              const entry = yield* storage.resolvedProjectEntry("session-1");
              expect(yield* storage.locate("session-1", { ...location, ...roots })).toBe(
                "resolved",
              );
              return entry;
            }),
          roots,
        );
        expect(migrated).toMatchObject({ ...roots, version: 2 });
        expect(
          yield* runArchive(
            metadataRoot,
            (storage) => storage.locate("session-1", { ...location, ...roots }),
            roots,
          ),
        ).toBe("resolved");
        expect(
          yield* runArchive(
            metadataRoot,
            (storage) => storage.locate("session-1", location),
            roots,
          ),
        ).toBeUndefined();
        expect(JSON.parse(yield* fs.readFileString(entryPath))).toEqual(migrated);
      }),
    ),
  );

  it.effect("does not rewrite a legacy index when the archived transcript is missing", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const hash = (value: string) => createHash("sha256").update(value).digest("hex");
        const entryPath = path.join(
          metadataRoot,
          "projects",
          hash("/projects/cake"),
          `${hash("session-1")}.json`,
        );
        yield* runArchive(
          metadataRoot,
          (storage) =>
            storage.resolveProject("session-1", location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
            }),
          location,
        );
        yield* runArchive(
          metadataRoot,
          (storage) => storage.restore("session-1", location),
          location,
        );
        const stored = { ...JSON.parse(yield* fs.readFileString(entryPath)), version: 1 };
        yield* fs.writeFileString(entryPath, JSON.stringify(stored));
        const roots = {
          activeRoot: path.join(location.cwd, "cake", "active"),
          resolvedRoot: path.join(location.cwd, "cake", "resolved"),
        };
        const error = yield* runArchive(
          metadataRoot,
          (storage) => storage.resolvedProjectEntry("session-1"),
          roots,
        ).pipe(Effect.flip);
        expect(error.message).toContain("the archived transcript is missing");
        expect(JSON.parse(yield* fs.readFileString(entryPath))).toEqual(stored);
        expect(
          yield* runArchive(
            metadataRoot,
            (storage) => storage.locate("session-1", location),
            roots,
          ),
        ).toBe("active");
      }),
    ),
  );
  it.effect(
    "preserves transcript bytes, path and modification time across resolution and restoration",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const before = yield* fs.readFileString(location.sessionFile);
          const modified = (yield* fs.stat(location.sessionFile)).mtime;
          yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location));
          expect(yield* fs.readFileString(location.sessionFile)).toBe(before);
          expect((yield* fs.stat(location.sessionFile)).mtime).toEqual(modified);
          expect(
            yield* runArchive(metadataRoot, (storage) => storage.locate("session-1", location)),
          ).toBe("resolved");
          yield* runArchive(metadataRoot, (storage) => storage.restore("session-1", location));
          expect(yield* fs.readFileString(location.sessionFile)).toBe(before);
          expect((yield* fs.stat(location.sessionFile)).mtime).toEqual(modified);
        }),
      ),
  );

  it.effect(
    "does not lose concurrent metadata updates for separate directories and supports direct Cake Chat roots",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const project = yield* makeFixture();
          const chatFixture = yield* makeFixture();
          const path = yield* Path.Path;
          const chat = {
            ...chatFixture,
            activeRoot: path.dirname(chatFixture.sessionFile),
            direct: true,
          };
          yield* runArchive(metadataRoot, (storage) =>
            Effect.gen(function* () {
              yield* Effect.all(
                [storage.resolve("session-1", project), storage.resolve("session-1", chat)],
                { concurrency: "unbounded" },
              );
              expect(Object.values((yield* storage.resolutionSnapshot()).directories)).toEqual([
                ["session-1"],
                ["session-1"],
              ]);
              expect([...(yield* storage.resolvedIds(project))]).toEqual(["session-1"]);
              expect([...(yield* storage.resolvedIds(chat))]).toEqual(["session-1"]);
              yield* storage.restore("session-1", project);
              expect(
                Object.values((yield* storage.resolutionSnapshot()).directories).flat(),
              ).toEqual(["session-1"]);
              expect([...(yield* storage.resolvedIds(project))]).toEqual([]);
              expect([...(yield* storage.resolvedIds(chat))]).toEqual(["session-1"]);
            }),
          );
        }),
      ),
  );

  it.effect(
    "rejects malformed resolution metadata instead of treating resolved sessions as active",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fs.makeDirectory(metadataRoot, { recursive: true });
          yield* fs.writeFileString(
            path.join(metadataRoot, "resolution.json"),
            JSON.stringify({ version: 1, directories: { bad: true } }),
          );
          const error = yield* runArchive(metadataRoot, (storage) =>
            storage.resolvedIds(location),
          ).pipe(Effect.flip);
          expect(error._tag).toBe("SessionArchiveStorageError");
        }),
      ),
  );

  it.effect("reads recorded resolution without migrating or reading legacy transcripts", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
        const archivedFile = path.join(directory, path.basename(location.sessionFile));
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.rename(location.sessionFile, archivedFile);
        const before = yield* fs.readFileString(archivedFile);
        const ids = yield* runArchive(metadataRoot, (storage) =>
          storage.recordedResolvedIds(location),
        );
        expect([...ids]).toEqual([]);
        expect(yield* fs.exists(path.join(metadataRoot, "resolution.json"))).toBe(false);
        expect(yield* fs.exists(location.sessionFile)).toBe(false);
        expect(yield* fs.readFileString(archivedFile)).toBe(before);
        // Migration remains an explicit responsibility of the normal storage path.
        yield* runArchive(metadataRoot, (storage) => storage.resolvedIds(location));
        expect([
          ...(yield* runArchive(metadataRoot, (storage) => storage.recordedResolvedIds(location))),
        ]).toEqual(["session-1"]);
      }),
    ),
  );

  it.effect(
    "retries legacy migration after resolution metadata commits but the file move fails",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
          const archivedFile = path.join(directory, path.basename(location.sessionFile));
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.rename(location.sessionFile, archivedFile);
          const controlled = FileSystem.makeNoop({
            ...fs,
            rename: (source, destination) =>
              source === archivedFile
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "MigrationTest",
                      method: "rename",
                    }),
                  )
                : fs.rename(source, destination),
          });
          const failed = yield* Effect.flatMap(SessionArchiveStorage, (storage) =>
            storage.resolvedIds(location),
          ).pipe(
            Effect.provide(
              makeSessionArchiveStorageLive(metadataRoot, location).pipe(
                Layer.provide(
                  Layer.mergeAll(Layer.succeed(FileSystem.FileSystem)(controlled), NodePath.layer),
                ),
              ),
            ),
            Effect.flip,
          );
          expect(failed._tag).toBe("SessionArchiveStorageError");
          expect(yield* fs.exists(archivedFile)).toBe(true);
          expect(yield* fs.exists(location.sessionFile)).toBe(false);
          expect(
            yield* runArchive(metadataRoot, (storage) => storage.locate("session-1", location)),
          ).toBe("resolved");
          expect(yield* fs.exists(location.sessionFile)).toBe(true);
          expect(yield* fs.exists(archivedFile)).toBe(false);
        }),
      ),
  );

  it.effect(
    "migrates indexed archives for retired worktrees even without registered location sources",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.rename(
            location.sessionFile,
            path.join(directory, path.basename(location.sessionFile)),
          );
          const projectPath = "/projects/cake";
          const projectHash = createHash("sha256").update(projectPath).digest("hex");
          const sessionHash = createHash("sha256").update("session-1").digest("hex");
          const projectDirectory = path.join(metadataRoot, "projects", projectHash);
          const locatorDirectory = path.join(metadataRoot, "sessions", sessionHash.slice(0, 2));
          yield* fs.makeDirectory(projectDirectory, { recursive: true });
          yield* fs.makeDirectory(locatorDirectory, { recursive: true });
          yield* fs.writeFileString(
            path.join(projectDirectory, `${sessionHash}.json`),
            JSON.stringify({
              version: 1,
              sessionId: "session-1",
              projectPath,
              projectName: "Cake",
              workingDirectory: location.cwd,
              activeRoot: location.activeRoot,
              resolvedRoot: location.resolvedRoot,
              worktreeName: "retired",
              createdAt: "2026-01-01T00:00:00.000Z",
              modifiedAt: "2026-01-01T00:00:00.000Z",
            }),
          );
          yield* fs.writeFileString(
            path.join(locatorDirectory, `${sessionHash}.json`),
            JSON.stringify({ version: 1, projectPath }),
          );
          expect(
            yield* runArchive(
              metadataRoot,
              (storage) => storage.migrateProject(projectPath, "Cake", []).pipe(Stream.runCollect),
              location,
            ),
          ).toEqual([expect.objectContaining({ sessionId: "session-1", worktreeName: "retired" })]);
          expect(yield* fs.exists(location.sessionFile)).toBe(true);
          expect(
            yield* runArchive(metadataRoot, (storage) => storage.locate("session-1", location)),
          ).toBe("resolved");
        }),
      ),
  );

  it.effect("lazily indexes legacy project archives from Pi transcripts", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const legacyDirectory = cakeWorkspaceSessionDirectory(location.cwd, location.resolvedRoot);
        yield* fileSystem.makeDirectory(legacyDirectory, { recursive: true });
        yield* fileSystem.rename(
          location.sessionFile,
          path.join(legacyDirectory, path.basename(location.sessionFile)),
        );

        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.projectMigrationComplete("/projects/cake"),
          ),
        ).toBe(false);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage
              .migrateProject("/projects/cake", "Cake", [
                { location, worktreeName: "legacy-worktree" },
              ])
              .pipe(Stream.runCollect),
          ),
        ).toEqual([
          expect.objectContaining({
            sessionId: "session-1",
            worktreeName: "legacy-worktree",
          }),
        ]);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.projectMigrationComplete("/projects/cake"),
          ),
        ).toBe(true);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage
              .migrateProject("/projects/cake", "Cake", [{ location }])
              .pipe(Stream.runCollect),
          ),
        ).toEqual([
          expect.objectContaining({
            sessionId: "session-1",
            worktreeName: "legacy-worktree",
          }),
        ]);
      }),
    ),
  );

  it.effect("lists project resolution metadata and restores without changing the Pi file", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();

        yield* runArchive(metadataRoot, (storage) =>
          storage.resolveProject("session-1", location, {
            projectPath: "/projects/cake",
            projectName: "Cake",
            worktreeName: "archive-index",
          }),
        );
        const projectDirectory = yield* Effect.promise(() =>
          stat(
            `${metadataRoot}/projects/${createHash("sha256").update("/projects/cake").digest("hex")}`,
          ),
        );
        expect(projectDirectory.mode & 0o777).toBe(0o700);
        const projectEntry = yield* Effect.promise(() =>
          stat(
            `${metadataRoot}/projects/${createHash("sha256").update("/projects/cake").digest("hex")}/${createHash("sha256").update("session-1").digest("hex")}.json`,
          ),
        );
        expect(projectEntry.mode & 0o777).toBe(0o600);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolvedProjects("/projects/cake").pipe(Stream.runCollect),
          ),
        ).toEqual([
          expect.objectContaining({
            sessionId: "session-1",
            worktreeName: "archive-index",
          }),
        ]);

        expect(
          yield* runArchive(metadataRoot, (storage) => storage.restoreProject("session-1")),
        ).toEqual(expect.objectContaining({ sessionId: "session-1" }));
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolvedProjects("/projects/cake").pipe(Stream.runCollect),
          ),
        ).toEqual([]);
        expect(
          yield* streamWorkspaceSessions(location.cwd, location.activeRoot).pipe(Stream.runCollect),
        ).toEqual([expect.objectContaining({ id: "session-1" })]);
      }),
    ),
  );

  it.effect("lists a project's resolved sessions with one resolution-index read", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const transcript = yield* fs.readFileString(location.sessionFile);
        for (const id of ["session-2", "session-3"])
          yield* fs.writeFileString(
            path.join(path.dirname(location.sessionFile), `2026-01-01T00-00-00-000Z_${id}.jsonl`),
            transcript.replace('"id":"session-1"', `"id":"${id}"`),
          );
        for (const id of ["session-1", "session-2", "session-3"])
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolveProject(id, location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
            }),
          );
        const indexPath = path.join(metadataRoot, "resolution.json");
        let indexReads = 0;
        let archiveReads = 0;
        let locatorReads = 0;
        const counting = FileSystem.makeNoop({
          ...fs,
          readFileString: (file, encoding) => {
            if (file.includes("/projects/") && file.endsWith(".json")) archiveReads++;
            if (file.includes("/sessions/") && file.endsWith(".json")) locatorReads++;
            if (file === indexPath) indexReads++;
            return fs.readFileString(file, encoding);
          },
        });
        const listed = yield* Effect.flatMap(SessionArchiveStorage, (storage) =>
          storage.resolvedProjects("/projects/cake").pipe(Stream.runCollect),
        ).pipe(
          Effect.provide(
            makeSessionArchiveStorageLive(metadataRoot, location).pipe(
              Layer.provide(
                Layer.mergeAll(Layer.succeed(FileSystem.FileSystem)(counting), NodePath.layer),
              ),
            ),
          ),
        );
        console.log("resolved fixture IO (3 sessions, off/on)", {
          off: { archiveReads: 0, locatorReads: 0, indexReads: 0 },
          on: { archiveReads, locatorReads, indexReads },
        });
        expect(archiveReads).toBe(3);
        expect(locatorReads).toBe(0);
        expect(listed.map((entry) => entry.sessionId).sort()).toEqual([
          "session-1",
          "session-2",
          "session-3",
        ]);
        expect(indexReads).toBe(1);
      }),
    ),
  );

  it.effect("rolls resolution metadata back when project metadata persistence is interrupted", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fileSystem = yield* FileSystem.FileSystem;
        const locatorWriteStarted = yield* Deferred.make<void>();
        const releaseLocatorWrite = yield* Deferred.make<void>();
        const controlledFileSystem = FileSystem.makeNoop({
          ...fileSystem,
          writeFileString: (target, content, options) =>
            fileSystem
              .writeFileString(target, content, options)
              .pipe(
                Effect.andThen(
                  target.startsWith(`${metadataRoot}/sessions/`)
                    ? Deferred.succeed(locatorWriteStarted, undefined).pipe(
                        Effect.andThen(Deferred.await(releaseLocatorWrite)),
                      )
                    : Effect.void,
                ),
              ),
        });
        const controlledPlatform = Layer.mergeAll(
          Layer.succeed(FileSystem.FileSystem)(controlledFileSystem),
          NodePath.layer,
        );
        yield* Effect.gen(function* () {
          const storage = yield* SessionArchiveStorage;
          const resolving = yield* storage
            .resolveProject("session-1", location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
            })
            .pipe(Effect.forkChild);
          yield* Deferred.await(locatorWriteStarted);
          yield* Fiber.interrupt(resolving);
          expect(yield* storage.locate("session-1", location)).toBe("active");
          expect(yield* storage.resolvedProjectEntry("session-1")).toBeUndefined();
        }).pipe(
          Effect.provide(
            makeSessionArchiveStorageLive(metadataRoot, location).pipe(
              Layer.provide(controlledPlatform),
            ),
          ),
        );
      }),
    ),
  );

  it.effect(
    "rolls resolve back when interrupted immediately after committing the resolution index",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fileSystem = yield* FileSystem.FileSystem;
          const transcriptMoved = yield* Deferred.make<void>();
          const releaseMove = yield* Deferred.make<void>();
          let pauseNextRename = true;
          const controlledFileSystem = FileSystem.makeNoop({
            ...fileSystem,
            rename: (source, destination) => {
              const pause = pauseNextRename;
              pauseNextRename = false;
              return fileSystem
                .rename(source, destination)
                .pipe(
                  Effect.andThen(
                    pause
                      ? Deferred.succeed(transcriptMoved, undefined).pipe(
                          Effect.andThen(Deferred.await(releaseMove)),
                        )
                      : Effect.void,
                  ),
                );
            },
          });
          const controlledPlatform = Layer.mergeAll(
            Layer.succeed(FileSystem.FileSystem)(controlledFileSystem),
            NodePath.layer,
          );
          yield* Effect.gen(function* () {
            const storage = yield* SessionArchiveStorage;
            const resolving = yield* storage
              .resolveProject("session-1", location, {
                projectPath: "/projects/cake",
                projectName: "Cake",
              })
              .pipe(Effect.forkChild);
            yield* Deferred.await(transcriptMoved);
            const interruption = yield* Fiber.interrupt(resolving).pipe(Effect.forkChild);
            yield* Deferred.succeed(releaseMove, undefined);
            yield* Fiber.join(interruption);

            expect(yield* storage.locate("session-1", location)).toBe("active");
            expect(yield* storage.resolvedProjectEntry("session-1")).toBeUndefined();
          }).pipe(
            Effect.provide(
              makeSessionArchiveStorageLive(metadataRoot, location).pipe(
                Layer.provide(controlledPlatform),
              ),
            ),
          );
        }),
      ),
  );

  it.effect(
    "rolls restore back when interrupted immediately after committing the resolution index",
    () =>
      withPlatform(
        Effect.gen(function* () {
          const metadataRoot = yield* makeMetadataRoot();
          const location = yield* makeFixture();
          const fileSystem = yield* FileSystem.FileSystem;
          const transcriptMoved = yield* Deferred.make<void>();
          const releaseMove = yield* Deferred.make<void>();
          let pauseNextRename = false;
          const controlledFileSystem = FileSystem.makeNoop({
            ...fileSystem,
            rename: (source, destination) => {
              const pause = pauseNextRename;
              pauseNextRename = false;
              return fileSystem
                .rename(source, destination)
                .pipe(
                  Effect.andThen(
                    pause
                      ? Deferred.succeed(transcriptMoved, undefined).pipe(
                          Effect.andThen(Deferred.await(releaseMove)),
                        )
                      : Effect.void,
                  ),
                );
            },
          });
          const controlledPlatform = Layer.mergeAll(
            Layer.succeed(FileSystem.FileSystem)(controlledFileSystem),
            NodePath.layer,
          );
          yield* Effect.gen(function* () {
            const storage = yield* SessionArchiveStorage;
            yield* storage.resolveProject("session-1", location, {
              projectPath: "/projects/cake",
              projectName: "Cake",
            });
            pauseNextRename = true;
            const restoring = yield* storage.restoreProject("session-1").pipe(Effect.forkChild);
            yield* Deferred.await(transcriptMoved);
            const interruption = yield* Fiber.interrupt(restoring).pipe(Effect.forkChild);
            yield* Deferred.succeed(releaseMove, undefined);
            yield* Fiber.join(interruption);

            expect(yield* storage.locate("session-1", location)).toBe("resolved");
            expect(yield* storage.resolvedProjectEntry("session-1")).toEqual(
              expect.objectContaining({ sessionId: "session-1" }),
            );
          }).pipe(
            Effect.provide(
              makeSessionArchiveStorageLive(metadataRoot, location).pipe(
                Layer.provide(controlledPlatform),
              ),
            ),
          );
        }),
      ),
  );

  it.effect("restores resolution metadata when project metadata removal fails", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const fileSystem = yield* FileSystem.FileSystem;
        let failLocatorRemoval = false;
        const controlledFileSystem = FileSystem.makeNoop({
          ...fileSystem,
          remove: (target, options) =>
            failLocatorRemoval && target.startsWith(`${metadataRoot}/sessions/`)
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Unknown",
                    module: "SessionArchiveStorageTest",
                    method: "remove",
                  }),
                )
              : fileSystem.remove(target, options),
        });
        const controlledPlatform = Layer.mergeAll(
          Layer.succeed(FileSystem.FileSystem)(controlledFileSystem),
          NodePath.layer,
        );
        yield* Effect.gen(function* () {
          const storage = yield* SessionArchiveStorage;
          yield* storage.resolveProject("session-1", location, {
            projectPath: "/projects/cake",
            projectName: "Cake",
          });
          failLocatorRemoval = true;
          const error = yield* storage.restoreProject("session-1").pipe(Effect.flip);
          expect(error.operation).toBe("restoreProject");
          expect(yield* storage.locate("session-1", location)).toBe("resolved");
          expect(yield* storage.resolvedProjectEntry("session-1")).toEqual(
            expect.objectContaining({ sessionId: "session-1" }),
          );
        }).pipe(
          Effect.provide(
            makeSessionArchiveStorageLive(metadataRoot, location).pipe(
              Layer.provide(controlledPlatform),
            ),
          ),
        );
      }),
    ),
  );

  it.effect("preserves Pi titles across resolve and restore", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();

        yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location));
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolvedEntry("session-1", location),
          ),
        ).toEqual(expect.objectContaining({ title: "Archived work" }));
        yield* runArchive(metadataRoot, (storage) => storage.restore("session-1", location));

        expect(
          yield* streamWorkspaceSessions(location.cwd, location.activeRoot).pipe(Stream.runCollect),
        ).toEqual([expect.objectContaining({ title: "Archived work" })]);
      }),
    ),
  );

  it.effect("keeps Pi sessions in place while resolving and restoring idempotently", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        expect(
          yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location)),
        ).toBe(true);
        expect(
          yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location)),
        ).toBe(false);
        expect(
          yield* streamWorkspaceSessions(location.cwd, location.activeRoot).pipe(Stream.runCollect),
        ).toEqual([expect.objectContaining({ id: "session-1" })]);
        const ids = yield* runArchive(metadataRoot, (storage) => storage.resolvedIds(location));
        expect(
          yield* streamWorkspaceSessions(location.cwd, location.activeRoot, {
            excludedSessionIds: [...ids],
          }).pipe(Stream.runCollect),
        ).toEqual([]);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolved(location).pipe(Stream.runCollect),
          ),
        ).toEqual([expect.objectContaining({ id: "session-1", resolved: true })]);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolvedEntry("session-1", location),
          ),
        ).toEqual(expect.objectContaining({ id: "session-1", resolved: true }));

        expect(
          yield* runArchive(metadataRoot, (storage) => storage.restore("session-1", location)),
        ).toBe(true);
        expect(
          yield* runArchive(metadataRoot, (storage) => storage.restore("session-1", location)),
        ).toBe(false);
        expect(
          yield* streamWorkspaceSessions(location.cwd, location.activeRoot).pipe(Stream.runCollect),
        ).toEqual([expect.objectContaining({ id: "session-1", resolved: false })]);
      }),
    ),
  );

  it.effect("serializes concurrent resolution requests as one idempotent metadata update", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const outcomes = yield* runArchive(metadataRoot, (storage) =>
          Effect.all(
            [storage.resolve("session-1", location), storage.resolve("session-1", location)],
            { concurrency: "unbounded" },
          ),
        );

        expect([...outcomes].sort()).toEqual([false, true]);
        expect(
          yield* streamWorkspaceSessions(location.cwd, location.activeRoot).pipe(Stream.runCollect),
        ).toEqual([expect.objectContaining({ id: "session-1" })]);
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolved(location).pipe(Stream.runCollect),
          ),
        ).toEqual([expect.objectContaining({ id: "session-1", resolved: true })]);
      }),
    ),
  );

  it.effect("permanently deletes a transcript from either namespace", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const activeLocation = yield* makeFixture();
        const resolvedLocation = yield* makeFixture();
        yield* runArchive(metadataRoot, (storage) =>
          storage.resolve("session-1", resolvedLocation),
        );

        yield* runArchive(metadataRoot, (storage) => storage.delete("session-1", activeLocation));
        yield* runArchive(metadataRoot, (storage) => storage.delete("session-1", resolvedLocation));
        const error = yield* runArchive(metadataRoot, (storage) =>
          storage.delete("session-1", activeLocation),
        ).pipe(Effect.flip);
        expect(error.message).toContain("Cake could not find session session-1");
      }),
    ),
  );

  it.effect("permanently deletes only a resolved transcript", () =>
    withPlatform(
      Effect.gen(function* () {
        const metadataRoot = yield* makeMetadataRoot();
        const location = yield* makeFixture();
        const firstError = yield* runArchive(metadataRoot, (storage) =>
          storage.deleteResolved("session-1", location),
        ).pipe(Effect.flip);
        expect(firstError.message).toContain("Cake could not find resolved session session-1");
        yield* runArchive(metadataRoot, (storage) => storage.resolve("session-1", location));
        yield* runArchive(metadataRoot, (storage) => storage.deleteResolved("session-1", location));
        const secondError = yield* runArchive(metadataRoot, (storage) =>
          storage.deleteResolved("session-1", location),
        ).pipe(Effect.flip);
        expect(secondError.message).toContain("Cake could not find resolved session session-1");
        expect(
          yield* runArchive(metadataRoot, (storage) =>
            storage.resolved(location).pipe(Stream.runCollect),
          ),
        ).toEqual([]);
      }),
    ),
  );
});
