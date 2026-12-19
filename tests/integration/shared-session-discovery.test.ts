import { SessionManager } from "@earendil-works/pi-coding-agent";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, ManagedRuntime, Queue, Stream } from "effect";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data";
import type { ProjectSessionSignalsUpdate } from "../../src/contracts/project-sessions/project-session-signals";
import { observeSignals } from "../../src/domain/project-sessions/projectSessionSignals";
import { makeTurnLifecycle } from "../../src/domain/project-sessions/projectSessionTurnLifecycle";
import { SessionCatalog } from "../../src/renderer/models/SessionCatalog";
import { applySessionSignalsUpdate } from "../../src/renderer/reducers/SessionSignalsReducer";
import { SessionRuntimeError } from "../../src/services/integrations/CakeSessionRuntimes";
import { ProjectSessionConfiguration } from "../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionCatalogChanges } from "../../src/services/session-catalogs/SessionCatalogChanges";
import { SessionCoordination } from "../../src/services/session-catalogs/SessionCoordination";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import { fakeApplicationState } from "../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findSessionFileById,
  findSessionFilesByIds,
  streamSessionFileIds,
  streamSessionFiles,
  workingDirectorySessionPath,
} from "../../src/services/storage/session-files";
import { SessionArchiveStorage } from "../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../src/services/storage/SessionArchiveStorageLive";

const roots: string[] = [];
const timestamp = "2026-01-01T00:00:00.000Z";
const filename = (id: string) => `2026-01-01T00-00-00-000Z_${id}.jsonl`;
const collect = <A>(stream: Stream.Stream<A, unknown>) =>
  Effect.runPromise(Stream.runCollect(stream));

async function fixture() {
  const root = await fsp.mkdtemp(join(tmpdir(), "cake-session-discovery-"));
  roots.push(root);
  const agent = join(root, "agent");
  const cwd = join(root, "project");
  const shared = join(root, "shared");
  await fsp.mkdir(agent);
  await fsp.mkdir(join(cwd, ".pi"), { recursive: true });
  await fsp.mkdir(shared);
  vi.stubEnv("PI_CODING_AGENT_DIR", agent);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", shared);
  return {
    root,
    agent,
    cwd,
    shared,
    input: { workingDirectory: cwd, root: join(agent, "sessions") },
  };
}

async function session(directory: string, id: string, cwd: string) {
  const path = join(directory, filename(id));
  await fsp.writeFile(
    path,
    `${JSON.stringify({ type: "session", version: 3, id, cwd, timestamp })}\n`,
  );
  return path;
}

// Update Node's named builtin exports too: the installed SDK is native ESM,
// not a Vitest-transformed mock. All spies call through to real fixture I/O.
function observeIO(directory: string) {
  const scans = vi.spyOn(fs, "readdirSync");
  const headers = vi.spyOn(fs, "openSync");
  const asyncHeaders = vi.spyOn(fsp, "open");
  const transcriptPaths = (calls: ReadonlyArray<readonly [unknown, ...unknown[]]>) =>
    calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith(`${directory}/`) && path.endsWith(".jsonl"));
  const asyncScans = vi.spyOn(fsp, "readdir");
  const filenameScans = vi.spyOn(fsp, "opendir");
  const stats = vi.spyOn(fsp, "stat");
  const readStream = fs.createReadStream;
  let active = 0;
  let peak = 0;
  const bodies = vi.spyOn(fs, "createReadStream").mockImplementation((path, options) => {
    const stream = readStream(path, options);
    if (String(path).startsWith(`${directory}/`)) {
      active++;
      peak = Math.max(peak, active);
      stream.once("end", () => active--);
    }
    return stream;
  });
  const list = vi.spyOn(SessionManager, "list");
  const lookup = vi.spyOn(SessionManager, "findById");
  syncBuiltinESMExports();
  return {
    list,
    lookup,
    stats,
    listingWork: async () => {
      const listings = await Promise.all(
        asyncScans.mock.results.flatMap((result, index) =>
          result.type === "return" && String(asyncScans.mock.calls[index]?.[0]) === directory
            ? [result.value]
            : [],
        ),
      );
      return {
        listings: listings.length,
        names: listings.reduce((total, entries) => total + entries.length, 0),
      };
    },
    headerPaths: () => [
      ...transcriptPaths(headers.mock.calls),
      ...transcriptPaths(asyncHeaders.mock.calls),
    ],
    counts: () => ({
      syncScans: scans.mock.calls.filter(([path]) => String(path) === directory).length,
      headerOpens: transcriptPaths(headers.mock.calls).length,
      asyncHeaderOpens: transcriptPaths(asyncHeaders.mock.calls).length,
      asyncScans: asyncScans.mock.calls.filter(([path]) => String(path) === directory).length,
      filenameScans: filenameScans.mock.calls.filter(([path]) => String(path) === directory).length,
      bodyStreams: bodies.mock.calls.filter(([path]) => String(path).startsWith(`${directory}/`))
        .length,
      peak,
    }),
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => fsp.rm(root, { recursive: true, force: true })));
});

const signalRuntime = (
  f: Awaited<ReturnType<typeof fixture>>,
  projects: string[],
  childRunning?: () => boolean,
) => {
  const roots = { activeRoot: f.input.root, resolvedRoot: join(f.root, "resolved") };
  return ManagedRuntime.make(
    Layer.mergeAll(
      makeSessionArchiveStorageLive(join(f.root, "metadata"), roots).pipe(
        Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      ),
      familyStorageHarness().layer,
      fakeApplicationState(
        {},
        {
          ...defaultApplicationState(),
          projects: projects.map((path) => ({
            path,
            name: path,
            addedAt: timestamp,
            lastOpenedAt: timestamp,
            settings: defaultProjectSettings(),
          })),
        },
      ),
      fakeCakeSessionRuntimes({
        currentStatus: ({ sessionId }) =>
          Effect.sync(() =>
            sessionId === "child" && childRunning
              ? { streaming: childRunning(), pending: false, persisted: true }
              : undefined,
          ),
        sessionIds: (location) =>
          streamSessionFileIds({
            workingDirectory: location.workingDirectory,
            root: location.sessionDirectory,
          }).pipe(
            Stream.mapError(
              (cause) =>
                new SessionRuntimeError({ operation: "sessionIds", message: String(cause) }),
            ),
          ),
      }),
      Layer.mock(ManagedWorktrees, { records: () => Effect.succeed([]) }),
      Layer.succeed(ProjectSessionConfiguration, {
        agentDirectory: f.agent,
        sessionDirectory: roots.activeRoot,
        resolvedSessionDirectory: roots.resolvedRoot,
      }),
      Layer.mock(SessionCoordination, { settleTurn: () => Effect.void }),
      SessionCatalogChanges.layer,
    ),
  );
};

const startSignalObserver = Effect.fn("SharedDiscoveryTest.startSignalObserver")(function* () {
  const stream = yield* observeSignals();
  const queue = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
  yield* stream.pipe(
    Stream.runForEach((update) => Queue.offer(queue, update)),
    Effect.forkScoped,
  );
  const model = SessionCatalog.create();
  const next = Queue.take(queue).pipe(
    Effect.tap((update) => Effect.sync(() => applySessionSignalsUpdate(model, update))),
  );
  yield* next;
  return { model, next, stream };
});

const signalLocation = (f: Awaited<ReturnType<typeof fixture>>, cwd = f.cwd) => ({
  projectPath: f.cwd,
  projectName: "Project",
  workingDirectory: cwd,
  sessionDirectory: f.input.root,
  resolvedSessionDirectory: join(f.root, "resolved"),
});

describe("shared-directory Pi discovery", () => {
  it.each(["ids", "metadata"] as const)(
    "40 shared sessions use one bounded SDK pass for %s",
    async (kind) => {
      const f = await fixture();
      const ids = Array.from({ length: 40 }, (_, i) => `session-${String(i).padStart(2, "0")}`);
      await Promise.all(ids.map((id) => session(f.shared, id, f.cwd)));
      const io = observeIO(f.shared);
      const result =
        kind === "ids"
          ? await collect(streamSessionFileIds(f.input))
          : (await collect(streamSessionFiles(f.input))).map((item) => item.id);
      expect(result.toSorted()).toEqual(ids);
      expect(io.list).toHaveBeenCalledTimes(1);
      expect(io.list).toHaveBeenCalledWith(f.cwd, f.shared, undefined, expect.any(AbortSignal));
      expect(io.lookup).not.toHaveBeenCalled();
      expect(io.counts()).toMatchObject({
        syncScans: 0,
        headerOpens: 0,
        asyncScans: 1,
        filenameScans: 1,
        bodyStreams: 40,
      });
      expect(io.counts().peak).toBeGreaterThan(0);
      expect(io.counts().peak).toBeLessThanOrEqual(10);
    },
  );

  it("filters workspaces and malformed/unrelated sessions exactly through SDK discovery", async () => {
    const f = await fixture();
    const own = await session(f.shared, "own", join(f.cwd, "nested", ".."));
    await session(f.shared, "other", join(f.root, "other"));
    await session(f.shared, "empty-cwd", "");
    await fsp.writeFile(join(f.shared, filename("corrupt")), "not json\n{}\n");
    await fsp.writeFile(
      join(f.shared, filename("non-session")),
      '{"type":"session_info","name":"unrelated"}\n',
    );
    await fsp.writeFile(
      join(f.shared, filename("missing-cwd")),
      JSON.stringify({ type: "session", version: 3, id: "missing-cwd", timestamp }),
    );
    const prefixed = await session(f.shared, "prefixed", f.cwd);
    await fsp.writeFile(
      prefixed,
      `invalid json\n${await fsp.readFile(prefixed, "utf8")}\ninvalid tail\n`,
    );
    await fsp.writeFile(join(f.shared, "notes.txt"), "not a transcript");
    await fsp.mkdir(join(f.shared, filename("directory")));
    const modified = new Date("2026-06-01T00:00:00.000Z");
    await fsp.utimes(own, modified, modified);
    const sdk = await SessionManager.list(f.cwd, f.shared);
    expect(sdk.map((item) => item.id).toSorted()).toEqual(["own", "prefixed"]);
    expect((await collect(streamSessionFileIds(f.input))).toSorted()).toEqual(
      sdk.map((item) => item.id).toSorted(),
    );
    const files = await collect(streamSessionFiles(f.input));
    expect(files.map((item) => item.id).toSorted()).toEqual(["own", "prefixed"]);
    expect(files.find((item) => item.id === "own")).toEqual({
      id: "own",
      path: own,
      createdAt: timestamp,
      modifiedAt: modified.toISOString(),
    });
    // A new enumeration observes SDK authority again, not a retained Cake index.
    await session(f.shared, "new", f.cwd);
    expect((await collect(streamSessionFileIds(f.input))).toSorted()).toEqual([
      "new",
      "own",
      "prefixed",
    ]);
  });

  it("revalidates Pi's checkout in a shared directory even when warm filenames are unchanged", async () => {
    const f = await fixture();
    const other = join(f.root, "other");
    const sessionRoots = { activeRoot: f.input.root, resolvedRoot: join(f.root, "resolved") };
    const runtime = ManagedRuntime.make(
      makeSessionArchiveStorageLive(join(f.root, "metadata"), sessionRoots).pipe(
        Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      ),
    );
    await session(f.shared, "target", f.cwd);
    const io = observeIO(f.shared);
    const locate = Effect.flatMap(SessionArchiveStorage, (storage) =>
      storage.locateAcross("target", [f.cwd, other], (cwd) => ({ ...sessionRoots, cwd })),
    );
    try {
      expect(await runtime.runPromise(locate)).toEqual([f.cwd]);
      // Only bytes in the file change. Filename evidence must not cache its header cwd.
      await session(f.shared, "target", other);
      expect(await runtime.runPromise(locate)).toEqual([other]);
      expect(io.headerPaths()).toEqual(
        Array.from({ length: 6 }, () => join(f.shared, filename("target"))),
      );
      expect(io.counts()).toMatchObject({ bodyStreams: 0, syncScans: 0, headerOpens: 0 });
    } finally {
      await runtime.dispose();
    }
  });

  it("checks exact shared candidates by both header ID and cwd, and rejects filename collisions before reading", async () => {
    const f = await fixture();
    const wrong = join(f.shared, filename("requested"));
    await fsp.writeFile(
      wrong,
      `${JSON.stringify({ type: "session", version: 3, id: "other-id", cwd: f.cwd, timestamp })}\n`,
    );
    const io = observeIO(f.shared);
    expect(await findSessionFileById("unknown", f.input)).toBeUndefined();
    expect(io.headerPaths()).toEqual([]);
    expect(await findSessionFileById("requested", f.input)).toBeUndefined();
    expect(io.headerPaths()).toEqual([wrong]);
    const duplicate = join(f.shared, `2026-01-02T00-00-00-000Z_requested.jsonl`);
    await fsp.copyFile(wrong, duplicate);
    await expect(findSessionFileById("requested", f.input)).rejects.toThrow(/collision/);
    expect(io.headerPaths()).toEqual([wrong]);
    await fsp.unlink(duplicate);
    await session(f.shared, "requested", join(f.cwd, "nested", ".."));
    expect(await findSessionFileById("requested", f.input)).toBe(wrong);
    expect(io.headerPaths()).toEqual([wrong, wrong]);
  });

  it("after two observers attach, a settlement only opens the matched shared Pi header", async () => {
    const f = await fixture();
    const other = join(f.root, "other");
    const own = await session(f.shared, "zzz-present", f.cwd);
    await Promise.all(
      Array.from({ length: 249 }, (_, i) => session(f.shared, `other-${i}`, other)),
    );
    const runtime = signalRuntime(f, [f.cwd, other]);
    const io = observeIO(f.shared);
    try {
      await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const archive = yield* SessionArchiveStorage;
            const location = signalLocation(f);
            const first = yield* startSignalObserver();
            const second = yield* startSignalObserver();
            expect(first.model.signals.sessions).toHaveLength(250);
            expect(second.model.signals.sessions).toHaveLength(250);
            yield* archive.locate("zzz-present", {
              cwd: f.cwd,
              activeRoot: location.sessionDirectory,
              resolvedRoot: location.resolvedSessionDirectory,
            });
            const warm = io.counts();
            const warmListing = yield* Effect.promise(io.listingWork);
            const headerStart = io.headerPaths().length;
            for (const sessionId of ["absent", "zzz-present"]) {
              const hooks = yield* makeTurnLifecycle({ sessionId, location });
              yield* hooks.onTurnSettled({ sessionId, turnId: "abort", outcome: "aborted" });
              for (const observer of [first, second]) {
                yield* observer.next;
                expect(Boolean(observer.model.signals.find(sessionId))).toBe(
                  sessionId !== "absent",
                );
              }
              expect(io.headerPaths().slice(headerStart)).toEqual(
                sessionId === "absent" ? [] : [own, own],
              );
              expect(io.counts()).toMatchObject({
                asyncScans: warm.asyncScans,
                filenameScans: warm.filenameScans,
                bodyStreams: warm.bodyStreams,
                syncScans: warm.syncScans,
              });
              expect(yield* Effect.promise(io.listingWork)).toEqual(warmListing);
            }
            // Changing an unrelated filename invalidates the index once. Only
            // the matched header is opened after rebuilding the filename index.
            yield* Effect.promise(() =>
              fsp.rename(
                join(f.shared, filename("other-0")),
                join(f.shared, filename("new-other")),
              ),
            );
            const hooks = yield* makeTurnLifecycle({ sessionId: "zzz-present", location });
            yield* hooks.onTurnSettled({
              sessionId: "zzz-present",
              turnId: "after-rename",
              outcome: "aborted",
            });
            for (const observer of [first, second]) yield* observer.next;
            expect(yield* Effect.promise(io.listingWork)).toEqual({
              listings: warmListing.listings + 1,
              names: warmListing.names + 250,
            });
            expect(io.headerPaths().slice(headerStart)).toEqual([own, own, own, own]);
          }),
        ),
      );
    } finally {
      await runtime.dispose();
    }
  });

  it("warm default-layout membership never relists filenames across repeated activity and settlement", async () => {
    const f = await fixture();
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
    const directory = workingDirectorySessionPath(f.cwd, f.input.root);
    await fsp.mkdir(directory, { recursive: true });
    const ids = [
      "parent",
      "child",
      "standalone",
      ...Array.from({ length: 247 }, (_, i) => `other-${i}`),
    ];
    await Promise.all(ids.map((id) => session(directory, id, f.cwd)));
    let running = true;
    const runtime = signalRuntime(f, [f.cwd], () => running);
    const io = observeIO(directory);
    try {
      await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const families = yield* SessionFamilyStorage;
            yield* families.addChild({
              familyId: "family",
              parentSessionId: "parent",
              childSessionId: "child",
              requestId: "first",
              createdAt: timestamp,
              projectPath: f.cwd,
              parentWorkingDirectory: f.cwd,
              childWorkingDirectory: f.cwd,
            });
            const location = signalLocation(f);
            const first = yield* startSignalObserver();
            const second = yield* startSignalObserver();
            expect(first.model.signals.sessions).toHaveLength(250);
            expect(second.model.signals.sessions).toHaveLength(250);
            const scope = [first, second];
            const child = yield* makeTurnLifecycle({ sessionId: "child", location });
            const standalone = yield* makeTurnLifecycle({ sessionId: "standalone", location });
            const listingWork = Effect.promise(io.listingWork);
            const warm = yield* listingWork;
            expect(warm).toEqual({ listings: 1, names: 250 });
            const settle = (hooks: typeof child, sessionId: string) =>
              hooks.onTurnSettled({ sessionId, turnId: "aborted", outcome: "aborted" });
            const checkSignal = (sessionId: string, expected: boolean | undefined) =>
              Effect.forEach(scope, (observer) =>
                Effect.gen(function* () {
                  yield* observer.next;
                  expect(observer.model.signals.find(sessionId)?.running).toBe(expected);
                  expect(observer.model.signals.isResolved(sessionId)).toBe(false);
                }),
              );
            for (let repeat = 0; repeat < 3; repeat++) {
              running = true;
              yield* child.onTurnActivityChanged;
              yield* checkSignal("child", true);
              expect(yield* listingWork).toEqual(warm);
              running = false;
              yield* settle(child, "child");
              yield* checkSignal("child", false);
              expect(yield* listingWork).toEqual(warm);
              yield* settle(standalone, "standalone");
              yield* checkSignal("standalone", false);
              expect(yield* listingWork).toEqual(warm);
            }
            // Removal via external move is visible to both windows with one relist;
            // the next unchanged notice still performs no enumeration.
            yield* Effect.promise(() =>
              fsp.rename(join(directory, filename("child")), join(f.root, filename("child"))),
            );
            yield* settle(child, "child");
            yield* checkSignal("child", undefined);
            const moved = { listings: warm.listings + 1, names: warm.names + 249 };
            expect(yield* listingWork).toEqual(moved);
            yield* child.onTurnActivityChanged;
            yield* checkSignal("child", undefined);
            expect(yield* listingWork).toEqual(moved);
            expect(io.headerPaths()).toEqual([]);
            expect(io.counts().bodyStreams).toBe(0);
          }),
        ),
      );
    } finally {
      await runtime.dispose();
    }
  });

  it.each([false, true])(
    "settlement and late activity follow the family root (resolved=%s), not the opposite child bit",
    async (rootResolved) => {
      const f = await fixture();
      const childCwd = join(f.root, "child-checkout");
      await session(f.shared, "parent", f.cwd);
      await session(f.shared, "child", childCwd);
      const runtime = signalRuntime(f, [f.cwd]);
      try {
        await runtime.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const archive = yield* SessionArchiveStorage;
              const families = yield* SessionFamilyStorage;
              const location = signalLocation(f, childCwd);
              yield* families.addChild({
                familyId: "family",
                parentSessionId: "parent",
                childSessionId: "child",
                projectPath: f.cwd,
                parentWorkingDirectory: f.cwd,
                childWorkingDirectory: childCwd,
                requestId: "first",
                createdAt: timestamp,
              });
              const roots = {
                activeRoot: location.sessionDirectory,
                resolvedRoot: location.resolvedSessionDirectory,
              };
              yield* archive.resolve(rootResolved ? "parent" : "child", {
                ...roots,
                cwd: rootResolved ? f.cwd : childCwd,
              });
              expect(yield* archive.locate("child", { ...roots, cwd: childCwd })).toBe(
                rootResolved ? "active" : "resolved",
              );
              const observer = yield* startSignalObserver();
              const { model } = observer;
              const checkMember = () => {
                expect(model.signals.isResolved("child")).toBe(rootResolved);
                expect(Boolean(model.signals.find("child"))).toBe(!rootResolved);
              };
              checkMember();
              const hooks = yield* makeTurnLifecycle({ sessionId: "child", location });
              yield* hooks.onTurnSettled({
                sessionId: "child",
                turnId: "done",
                outcome: "aborted",
              });
              yield* observer.next;
              checkMember();
              yield* hooks.onTurnActivityChanged;
              yield* observer.next;
              checkMember();
              const [fresh] = yield* observer.stream.pipe(Stream.take(1), Stream.runCollect);
              expect(fresh?._tag).toBe("Snapshot");
              if (fresh?._tag !== "Snapshot") throw new Error("Missing reconnect snapshot");
              expect(
                [...model.signals.sessions].toSorted((a, b) =>
                  a.sessionId.localeCompare(b.sessionId),
                ),
              ).toEqual(
                [...fresh.sessions].toSorted((a, b) => a.sessionId.localeCompare(b.sessionId)),
              );
              expect([...model.signals.resolvedSessionIds].toSorted()).toEqual(
                [...(fresh.resolvedSessionIds ?? [])].toSorted(),
              );
            }),
          ),
        );
      } finally {
        await runtime.dispose();
      }
    },
  );

  it("keeps default, auxiliary and direct layouts cheap even with shared routing configured", async () => {
    const f = await fixture();
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
    const normal = workingDirectorySessionPath(f.cwd, f.input.root);
    await fsp.mkdir(normal, { recursive: true });
    // Filename-only discovery must not open even a malformed transcript here.
    await fsp.writeFile(join(normal, filename("default")), "not json");
    const io = observeIO(normal);
    expect(await collect(streamSessionFileIds(f.input))).toEqual(["default"]);
    expect(io.stats).not.toHaveBeenCalled();
    expect((await collect(streamSessionFiles(f.input))).map((item) => item.id)).toEqual([
      "default",
    ]);
    expect(io.stats).toHaveBeenCalledTimes(1);
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", f.shared);
    const auxiliaryInput = { workingDirectory: f.cwd, root: join(f.root, "auxiliary") };
    const auxiliary = workingDirectorySessionPath(f.cwd, auxiliaryInput.root);
    await fsp.mkdir(auxiliary, { recursive: true });
    await fsp.writeFile(join(auxiliary, filename("auxiliary")), "not json");
    expect(await collect(streamSessionFileIds(auxiliaryInput))).toEqual(["auxiliary"]);
    expect(await collect(streamSessionFileIds({ ...f.input, root: normal, direct: true }))).toEqual(
      ["default"],
    );
    expect(io.list).not.toHaveBeenCalled();
    expect(io.lookup).not.toHaveBeenCalled();
    expect(io.counts()).toEqual({
      syncScans: 0,
      headerOpens: 0,
      asyncHeaderOpens: 0,
      asyncScans: 0,
      filenameScans: 3,
      bodyStreams: 0,
      peak: 0,
    });
  });

  it("preserves separate global/project configured directories and environment precedence", async () => {
    const f = await fixture();
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
    const otherCwd = join(f.root, "other-project");
    const otherShared = join(otherCwd, "project-sessions");
    await fsp.mkdir(join(otherCwd, ".pi"), { recursive: true });
    await fsp.mkdir(otherShared);
    await fsp.writeFile(join(f.agent, "settings.json"), JSON.stringify({ sessionDir: f.shared }));
    await fsp.writeFile(
      join(otherCwd, ".pi", "settings.json"),
      '{"sessionDir":"./project-sessions"}',
    );
    await session(f.shared, "global-own", f.cwd);
    await session(f.shared, "global-other", otherCwd);
    await session(otherShared, "project-own", otherCwd);
    await session(otherShared, "project-other", f.cwd);
    const otherInput = { ...f.input, workingDirectory: otherCwd };
    const io = observeIO(f.shared);
    expect(await collect(streamSessionFileIds(f.input))).toEqual(["global-own"]);
    expect((await collect(streamSessionFiles(otherInput))).map((item) => item.id)).toEqual([
      "project-own",
    ]);
    expect(io.list.mock.calls.map(([cwd, directory]) => [cwd, directory])).toEqual([
      [f.cwd, f.shared],
      [otherCwd, otherShared],
    ]);
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", f.shared);
    expect(await collect(streamSessionFileIds(otherInput))).toEqual(["global-other"]);
    expect(io.list).toHaveBeenCalledTimes(3);
  });

  it("batches recovery discovery with cwd authority and collision checks before filtering", async () => {
    const f = await fixture();
    const own = await session(f.shared, "own", f.cwd);
    await session(f.shared, "other", join(f.root, "other"));
    const io = observeIO(f.shared);
    expect(
      await findSessionFilesByIds(
        new Set(["own", "other", "missing"]),
        f.input,
        new AbortController().signal,
      ),
    ).toEqual(new Map([["own", own]]));
    expect(io.list).toHaveBeenCalledTimes(1);
    expect(io.lookup).not.toHaveBeenCalled();
    expect(io.counts()).toMatchObject({
      syncScans: 0,
      headerOpens: 0,
      asyncScans: 2,
      bodyStreams: 2,
    });
    await fsp.writeFile(join(f.shared, "malformed_other.jsonl"), "");
    await expect(
      findSessionFilesByIds(new Set(["other"]), f.input, new AbortController().signal),
    ).rejects.toThrow("Session ID collision detected: other");
  });

  it("matches SDK empty results for a missing shared directory", async () => {
    const f = await fixture();
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", join(f.root, "missing"));
    expect(await collect(streamSessionFileIds(f.input))).toEqual([]);
    expect(await collect(streamSessionFiles(f.input))).toEqual([]);
  });
});
