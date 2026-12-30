import type * as nodeFs from "node:fs";
import { statSync } from "node:fs";
import type * as fsPromises from "node:fs/promises";
import { mkdir, opendir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, Stream } from "effect";
import { afterEach, expect, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { archiveLocation } from "../../../src/domain/project-sessions/projectSessionMetadata";
import { locations as allLocations } from "../../../src/domain/project-sessions/projectSessionLocations";
import { discover, resolve } from "../../../src/domain/project-sessions/sessionReferences";
import { join as joinTodos } from "../../../src/domain/projects/projectTodoResolution";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { makeIntegrationHistory } from "../../../src/services/integrations/history";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLive } from "../../../src/services/pi/CakeSessionRuntimes";
import { makePiHistory } from "../../../src/services/pi/integration-history";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionArchiveStorage } from "../../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../../src/services/storage/SessionArchiveStorageLive";
import {
  SessionBindingStorage,
  type SessionBindingError,
} from "../../../src/services/storage/SessionBindingStorage";
import { sessionDirectoryPath } from "../../../src/services/storage/session-files";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { makeIntegrationStorageLive } from "../helpers/integrationStorage";
import { makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>();
  return { ...fs, opendir: vi.fn(fs.opendir), readdir: vi.fn(fs.readdir), stat: vi.fn(fs.stat) };
});
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof nodeFs>();
  return { ...fs, statSync: vi.fn(fs.statSync) };
});
afterEach(() => void vi.unstubAllEnvs());

const timestamp = "2026-01-01T00:00:00.000Z";
const id = (prefix: string, suffix: string) => `${prefix}-0000-7000-8000-0000${suffix}`;
const inProject = id("01957936", "11111111");
const inWorktree = id("01957936", "22222222");
const inInactive = id("01957936", "33333333");
const archived = id("01957936", "44444444");
const bound = id("01957936", "55555555");
const deleted = id("01957936", "66666666");
/** The same last eight characters as `inProject`. */
const twin = id("01957937", "11111111");

/** Real session files, bindings and archive metadata. Only application records are fake. */
const withProfile = <A, E>(
  worktrees: number,
  use: (profile: {
    readonly project: string;
    readonly worktree: (index: number) => string;
    readonly add: (workingDirectory: string, sessionId: string) => Promise<string>;
    readonly bind: (
      workingDirectory: string,
      sessionId: string,
    ) => Effect.Effect<void, SessionBindingError, SessionBindingStorage>;
    readonly archiveFile: string;
    readonly archiveReads: () => number;
  }) => Effect.Effect<
    A,
    E,
    | Layer.Success<ReturnType<typeof fakeApplicationState>>
    | Layer.Success<ReturnType<typeof fakeManagedWorktrees>>
    | Layer.Success<ReturnType<typeof fakeSessionFamilyStorage>>
    | CakeSessionRuntimes
    | ProjectSessionConfiguration
    | SessionArchiveStorage
    | SessionBindingStorage
  >,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const agentDirectory = join(root, "agent");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDirectory);
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
    const sessionDirectory = join(agentDirectory, "sessions");
    const resolvedSessionDirectory = join(root, "resolved");
    const metadataRoot = join(root, "metadata");
    const project = join(root, "project");
    const worktree = (index: number) => join(root, "worktrees", `task-${index}`);
    const add = async (workingDirectory: string, sessionId: string) => {
      const directory = sessionDirectoryPath({ workingDirectory, root: sessionDirectory });
      const file = join(directory, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`);
      await mkdir(directory, { recursive: true });
      await writeFile(file, "{}\n");
      return file;
    };
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const archiveFile = join(metadataRoot, "projects", hash(project), `${hash(archived)}.json`);
    yield* Effect.promise(async () => {
      await mkdir(sessionDirectory, { recursive: true });
      await add(project, inProject);
      await add(worktree(0), inWorktree);
      await add(worktree(1), inInactive);
      await add(worktree(1), archived);
      await mkdir(dirname(archiveFile), { recursive: true });
      await writeFile(
        archiveFile,
        JSON.stringify({
          version: 2,
          sessionId: archived,
          projectPath: project,
          projectName: "Project",
          workingDirectory: worktree(1),
          activeRoot: sessionDirectory,
          resolvedRoot: resolvedSessionDirectory,
          createdAt: timestamp,
          modifiedAt: timestamp,
          title: "Archived",
        }),
      );
      await writeFile(
        join(metadataRoot, "resolution.json"),
        JSON.stringify({
          version: 1,
          directories: {
            [sessionDirectoryPath({ workingDirectory: worktree(1), root: sessionDirectory })]: [
              archived,
            ],
          },
        }),
      );
    });
    let archiveReads = 0;
    const platform = Layer.merge(
      Layer.succeed(
        FileSystem.FileSystem,
        FileSystem.FileSystem.of({
          ...fs,
          readFileString: (path, ...options) => {
            if (path === archiveFile) archiveReads++;
            return fs.readFileString(path, ...options);
          },
        }),
      ),
      NodePath.layer,
    );
    const native = makeCakeSessionRuntimesLive(() =>
      Promise.reject(new Error("Identities never open a runtime")),
    ).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));
    const registry = Layer.effect(
      IntegrationRegistry,
      Effect.map(CakeSessionRuntimes, (service) =>
        makeIntegrationRegistry({
          id: "pi",
          name: "Pi",
          open: () => Promise.reject(new Error("Identities never open a session")),
          history: makePiHistory(Context.empty(), service, sessionDirectory),
        }),
      ),
    ).pipe(Layer.provide(native));
    const storage = makeIntegrationStorageLive(root).pipe(Layer.provide(platform));
    const runtimes = Layer.effect(
      CakeSessionRuntimes,
      Effect.gen(function* () {
        const service = yield* CakeSessionRuntimes;
        return CakeSessionRuntimes.of({ ...service, ...(yield* makeIntegrationHistory(service)) });
      }),
    ).pipe(Layer.provide(Layer.mergeAll(native, registry, storage)));
    const layer = Layer.mergeAll(
      runtimes,
      storage,
      makeSessionArchiveStorageLive(metadataRoot, {
        activeRoot: sessionDirectory,
        resolvedRoot: resolvedSessionDirectory,
      }).pipe(Layer.provide(Layer.merge(storage, platform))),
      fakeApplicationState({
        snapshot: () => ({
          ...defaultApplicationState(),
          projects: [
            { path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
        }),
      }),
      fakeSessionFamilyStorage(),
      fakeManagedWorktrees({
        records: () =>
          Effect.succeed(
            Array.from({ length: worktrees }, (_, index) => ({
              worktreePath: worktree(index),
              projectPath: project,
              branch: `agent/task-${index}`,
              baseBranch: "main",
              createdAt: timestamp,
              state: index === 0 ? ("active" as const) : ("discarded" as const),
            })),
          ),
      }),
      Layer.succeed(ProjectSessionConfiguration, {
        agentDirectory,
        sessionDirectory,
        resolvedSessionDirectory,
      }),
    );
    const bind = (workingDirectory: string, sessionId: string) =>
      Effect.flatMap(SessionBindingStorage, (bindings) =>
        bindings.bind({
          sessionId,
          integration: "other",
          nativeRef: `native-${sessionId}`,
          workingDirectory,
          sessionDirectory,
          createdAt: 1,
        }),
      );
    return yield* use({
      project,
      worktree,
      add,
      bind,
      archiveFile,
      archiveReads: () => archiveReads,
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));

/** What one lookup per location answers, which the batched lookup must equal. */
const oneAtATime = Effect.gen(function* () {
  const runtimes = yield* CakeSessionRuntimes;
  return yield* Effect.forEach(yield* allLocations({ includeInactive: true }), (location) =>
    Stream.runCollect(runtimes.sessionIds(location)).pipe(Effect.map((ids) => ids.toSorted())),
  );
});
const batched = Effect.gen(function* () {
  const runtimes = yield* CakeSessionRuntimes;
  const found = yield* runtimes.sessionIdsAt(yield* allLocations({ includeInactive: true }));
  return found.map((ids) => ids.toSorted());
});
const todo = (sessionId: string) =>
  [
    {
      id: "todo",
      associations: [{ kind: "session", sessionId, title: "Work" }],
    },
  ] as unknown as readonly ProjectTodo[];
const linked = (project: string, reference: string) =>
  joinTodos(project, todo(reference)).pipe(Effect.map(([item]) => item?.sessions[0]));

it.live("finds the same sessions as one lookup per location, whoever owns them", () =>
  withProfile(6, ({ project, worktree, add, bind }) =>
    Effect.gen(function* () {
      const bindings = yield* SessionBindingStorage;
      yield* bind(worktree(2), bound);
      yield* bind(worktree(3), deleted);
      yield* bindings.markDeleted(deleted);
      // A deleted or foreign session keeps its ID, even where a Pi file has the same one.
      yield* Effect.promise(() => add(worktree(3), deleted));
      yield* Effect.promise(() => add(project, bound));
      const found = yield* batched;
      expect(found).toEqual(yield* oneAtATime);
      expect(found).toEqual([
        [inProject],
        [inWorktree],
        [inInactive, archived],
        [bound],
        [],
        [],
        [],
      ]);
      const { roster, routes, archives } = yield* discover();
      expect(roster.map((entry) => entry.sessionId).filter((item) => /^0195/.test(item))).toEqual(
        expect.arrayContaining([inProject, inWorktree, inInactive, archived, bound]),
      );
      expect(routes.get(inInactive)).toMatchObject([{ workingDirectory: worktree(1) }]);
      expect(archives.get(archived)).toMatchObject({ title: "Archived" });
    }),
  ),
);

it.live("keeps suffixes unambiguous across inactive worktrees, as sessions come and go", () =>
  withProfile(6, ({ project, worktree, add, bind }) =>
    Effect.gen(function* () {
      expect(yield* resolve("11111111")).toBe(inProject);
      expect(yield* resolve("33333333")).toBe(inInactive);
      expect(yield* linked(project, "11111111")).toEqual({ sessionId: inProject, resolved: false });

      // Created in a worktree that had no sessions, and no directory for them.
      const file = yield* Effect.promise(() => add(worktree(4), twin));
      expect((yield* Effect.flip(resolve("11111111"))).message).toContain("Ambiguous");
      expect(yield* linked(project, "11111111")).toMatchObject({ resolved: null });

      yield* Effect.promise(() => rm(file));
      expect(yield* resolve("11111111")).toBe(inProject);
      expect(yield* linked(project, "11111111")).toMatchObject({ sessionId: inProject });

      // The same, for a session that an integration owns.
      yield* bind(worktree(5), twin);
      expect((yield* Effect.flip(resolve("11111111"))).message).toContain("Ambiguous");
      yield* (yield* SessionBindingStorage).markDeleted(twin);
      expect(yield* resolve("11111111")).toBe(inProject);

      yield* Effect.promise(() => rm(dirname(file), { recursive: true }));
      expect(yield* resolve("22222222")).toBe(inWorktree);
    }),
  ),
);

it.live("rereads archived metadata after a replacement, an edit in place or a removal", () =>
  withProfile(2, ({ archiveFile, archiveReads }) =>
    Effect.gen(function* () {
      const title = Effect.map(discover(), ({ archives }) => archives.get(archived)?.title);
      const content = yield* Effect.promise(async () => {
        const { readFile } = await vi.importActual<typeof fsPromises>("node:fs/promises");
        return readFile(archiveFile, "utf8");
      });
      expect(yield* title).toBe("Archived");
      expect(yield* title).toBe("Archived");
      expect(archiveReads()).toBe(1);

      yield* Effect.promise(async () => {
        await writeFile(`${archiveFile}.new`, content.replace("Archived", "Replaced"));
        await rename(`${archiveFile}.new`, archiveFile);
      });
      expect(yield* title).toBe("Replaced");
      // The same length, so only the times differ.
      yield* Effect.promise(() => writeFile(archiveFile, content.replace("Archived", "InPlace!")));
      expect(yield* title).toBe("InPlace!");
      yield* Effect.promise(() => rm(archiveFile));
      expect(yield* title).toBeUndefined();
    }),
  ),
);

it.live("does not look into every old worktree", () => {
  const lookups = (worktrees: number) =>
    withProfile(worktrees, ({ project, bind, worktree }) =>
      Effect.gen(function* () {
        yield* bind(worktree(2), bound);
        const archive = yield* SessionArchiveStorage;
        const work = Effect.gen(function* () {
          yield* discover();
          yield* linked(project, "11111111");
          yield* archive.resolvedIdsAt(
            (yield* allLocations({ includeInactive: true })).map(archiveLocation),
          );
        });
        // The first pass also looks once per location for archives of old Cake versions.
        yield* work;
        const listBindings = vi.spyOn(yield* SessionBindingStorage, "list");
        for (const spy of [opendir, readdir, stat, statSync]) vi.mocked(spy).mockClear();
        yield* work;
        return {
          directories: vi.mocked(opendir).mock.calls.length + vi.mocked(readdir).mock.calls.length,
          fileVersions: vi.mocked(stat).mock.calls.length,
          settings: vi.mocked(statSync).mock.calls.length,
          bindingLists: listBindings.mock.calls.length,
        };
      }),
    );
  return Effect.gen(function* () {
    const few = yield* lookups(10);
    const many = yield* lookups(400);
    // Two discoveries, each of the session root and the three directories that exist.
    expect(few.directories).toBe(8);
    expect({ ...many, settings: 0 }).toEqual({ ...few, settings: 0 });
    // Any checkout can choose its own session directory, so each needs one settings check per
    // pass: two discoveries and one resolution pass.
    expect(many.settings - few.settings).toBeLessThanOrEqual(3 * 390);
  });
});
