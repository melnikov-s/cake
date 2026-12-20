import { SessionManager } from "@earendil-works/pi-coding-agent";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Deferred, Effect, Layer, Stream } from "effect";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, vi } from "vitest";
import {
  reconcileInterrupted,
  recoverUncertain,
} from "../../../src/domain/project-sessions/savedDrafts";
import type { SavedDraft } from "../../../src/contracts/project-sessions/saved-draft-data";
import {
  SavedDraftStorage,
  makeSavedDraftStorageLive,
} from "../../../src/services/storage/SavedDraftStorage";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { loadWorkspacePiSessionSummary } from "../../../src/services/pi/runtime/session-discovery";
import { imageContent, promptText } from "../../../src/services/pi/runtime/user-message-transport";
import { workingDirectorySessionPath } from "../../../src/services/storage/session-files";
import { makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import * as todos from "../../../src/domain/projects/projectTodos";

const data = "a".repeat(1024 * 1024);
const saved: SavedDraft = {
  sessionId: "00000000-0000-4000-8000-000000000001",
  projectPath: "/project",
  workingDirectory: "/project",
  title: "Task",
  text: "Start work",
  attachments: [{ kind: "image", data, mimeType: "image/png", name: "fixture.png" }],
  labelIds: [],
  configuration: { provider: "test", modelId: "test", fastMode: false, thinkingLevel: "off" },
  resolved: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  modifiedAt: "2026-01-01T00:00:00.000Z",
  revision: 1,
  status: "saved",
};

const fixture = Effect.fn("SavedDrafts.testFixture")(function* (
  withPending = false,
  draft: SavedDraft = saved,
) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-draft-reconcile-"))),
    (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
  );
  const sessionDirectory = join(directory, "sessions");
  const savedDraftFile = join(directory, "saved-drafts.json");
  // Reconciliation must use the working directory on the claim, not the project's root.
  const cwd = join(directory, "worktree");
  const manager = SessionManager.create(cwd, workingDirectorySessionPath(cwd, sessionDirectory), {
    id: saved.sessionId,
  });
  manager.appendSessionInfo(saved.title);
  const sessionFile = manager.getSessionFile();
  if (!sessionFile) throw new Error("Fixture needs a persistent Pi session");
  const catalogEntry = vi.fn(() =>
    Effect.promise(() => loadWorkspacePiSessionSummary(cwd, saved.sessionId, sessionDirectory)),
  );
  const createRuntime = vi.fn(() => Effect.die("Draft recovery must not open a Pi runtime"));
  const context = yield* Layer.build(
    Layer.mergeAll(
      projectTodoLayer(),
      makeSavedDraftStorageLive(directory).pipe(
        Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
      ),
      Layer.succeed(ProjectSessionConfiguration, {
        agentDirectory: join(directory, "agent"),
        sessionDirectory,
        resolvedSessionDirectory: join(directory, "resolved"),
      }),
      makeCakeSessionRuntimesLayer({
        sessionIds: () => Stream.empty,
        catalog: () => Stream.die("Draft recovery must not stream the catalog"),
        catalogEntry,
        inspect: () => Effect.die("Draft recovery must not project a transcript"),
        createRuntime,
        changelog: () => Effect.succeed(""),
      }).pipe(
        Layer.provide(
          makeRuntimeRecoveryStorageTestLayer(
            withPending
              ? [
                  {
                    sessionId: saved.sessionId,
                    workingDirectory: cwd,
                    sessionDirectory,
                    profile: "ProjectSession",
                    transcriptPersisted: false,
                    state: "active",
                    inputs: [
                      {
                        turnId: "pending",
                        text: saved.text,
                        delivery: "prompt",
                        attachments: [],
                        markdown: true,
                      },
                    ],
                  },
                ]
              : [],
          ),
        ),
      ),
    ),
  );
  const storage = yield* SavedDraftStorage.pipe(Effect.provideContext(context));
  yield* storage.create(draft);
  const claimed = yield* storage.claim(draft.sessionId, draft.revision, cwd);
  const accept = (text = draft.text, attachments = draft.attachments) =>
    manager.appendMessage({
      role: "user",
      content: [
        { type: "text", text: promptText(text, [...attachments]) },
        ...imageContent([...attachments]),
      ],
      timestamp: Date.now(),
    });
  const writeMetadataOnly = () =>
    Effect.promise(async () => {
      // The native manager may defer directory creation until the first message.
      await mkdir(dirname(sessionFile), { recursive: true });
      await writeFile(
        sessionFile,
        [manager.getHeader(), ...manager.getEntries()]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    });
  const persisted = () => Effect.promise(() => readFile(savedDraftFile, "utf8"));
  return {
    context,
    storage,
    claimed,
    manager,
    sessionFile,
    accept,
    writeMetadataOnly,
    persisted,
    catalogEntry,
    createRuntime,
  };
});

it.live.each(["refresh", "explicit recovery"] as const)(
  "%s completes the cold Pi claim despite a zero catalog message count",
  (route) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.accept();
      expect(yield* f.catalogEntry()).toMatchObject({ id: saved.sessionId, messageCount: 0 });
      f.catalogEntry.mockClear();
      expect(yield* f.persisted()).toContain(data);
      yield* (
        route === "refresh"
          ? reconcileInterrupted()
          : recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
              Effect.tap((record) => Effect.sync(() => expect(record.status).toBe("activated"))),
            )
      ).pipe(Effect.provideContext(f.context));
      const [receipt] = yield* f.storage.list();
      expect(receipt).toEqual({
        ...f.claimed,
        status: "activated",
        revision: f.claimed.revision + 1,
        text: "",
        attachments: [],
      });
      const compacted = yield* f.persisted();
      expect(compacted.length).toBeLessThan(1024);
      const repeated = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
        Effect.provideContext(f.context),
        Effect.result,
      );
      expect(repeated).toMatchObject({ _tag: "Failure" });
      yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
      expect(yield* f.persisted()).toBe(compacted);
      const tasks = yield* todos.list(saved.projectPath).pipe(Effect.provideContext(f.context));
      expect(tasks.items).toMatchObject([
        {
          title: saved.title,
          associations: [{ kind: "session", sessionId: saved.sessionId, title: saved.title }],
        },
      ]);
      expect(yield* Effect.promise(() => readFile(f.sessionFile, "utf8"))).toContain(data);
      expect(f.catalogEntry).not.toHaveBeenCalled();
      expect(f.createRuntime).not.toHaveBeenCalled();
    }),
);

it.live.each(["absent", "metadata only"] as const)(
  "keeps the claim when Pi has no input (%s) until explicit recovery; release preserves the unsent input",
  (kind) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      if (kind === "metadata only") yield* f.writeMetadataOnly();
      yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
      expect(yield* f.storage.list()).toEqual([f.claimed]);
      expect(
        (yield* todos.list(saved.projectPath).pipe(Effect.provideContext(f.context))).items,
      ).toEqual([]);
      const recovered = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
        Effect.provideContext(f.context),
      );
      expect(recovered).toEqual({ ...saved, revision: f.claimed.revision + 1 });
      expect(yield* f.persisted()).toContain(data);
      const repeat = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
        Effect.provideContext(f.context),
        Effect.result,
      );
      expect(repeat).toMatchObject({ _tag: "Failure" });
      expect(yield* f.storage.list()).toEqual([recovered]);
      expect(f.catalogEntry).not.toHaveBeenCalled();
    }),
);

it.live(
  "keeps accepted queue/preparation work claimed but does not retire its unsent payload",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture(true);
      yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
      const recovery = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
        Effect.provideContext(f.context),
        Effect.result,
      );
      expect(recovery).toMatchObject({
        _tag: "Failure",
        failure: { message: "Pi has an active or pending turn" },
      });
      expect(yield* f.storage.list()).toEqual([f.claimed]);
      expect(yield* f.persisted()).toContain(data);
    }),
);

it.live.each(["partial write", "unrelated input", "wrong header", "orphan user"] as const)(
  "does not replay or discard input when Pi evidence is uncertain (%s)",
  (kind) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      if (kind === "unrelated input") f.accept("Not this draft");
      else if (kind === "wrong header") {
        f.accept();
        const content = yield* Effect.promise(() => readFile(f.sessionFile, "utf8"));
        yield* Effect.promise(() =>
          writeFile(f.sessionFile, content.replace(saved.sessionId, crypto.randomUUID())),
        );
      } else {
        yield* f.writeMetadataOnly();
        const tail =
          kind === "partial write"
            ? '{"type":"message","message":'
            : JSON.stringify({
                type: "message",
                id: "orphan",
                parentId: "missing",
                timestamp: new Date().toISOString(),
                message: { role: "user", content: saved.text, timestamp: Date.now() },
              }) + "\n";
        yield* Effect.promise(() => appendFile(f.sessionFile, tail));
      }
      const original = yield* Effect.promise(() => readFile(f.sessionFile, "utf8"));
      yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
      const release = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
        Effect.provideContext(f.context),
        Effect.result,
      );
      expect(release).toMatchObject({ _tag: "Failure" });
      expect(yield* f.storage.list()).toEqual([f.claimed]);
      expect(yield* f.persisted()).toContain(data);
      expect(yield* Effect.promise(() => readFile(f.sessionFile, "utf8"))).toBe(original);
    }),
);

it.live.each(["missing", "different", "matching"] as const)(
  "checks %s contextual and image attachment payloads on refresh and explicit recovery",
  (variant) =>
    Effect.gen(function* () {
      const image = {
        kind: "image" as const,
        data: "AQID",
        mimeType: "image/png",
        name: "same.png",
      };
      const context = {
        kind: "source" as const,
        name: "source",
        selectedText: "Alpha",
        location: { path: "/project/file", range: { start: { line: 1 }, end: { line: 1 } } },
      };
      const variants = [
        { claim: [image], different: [{ ...image, data: "BAUG" }] },
        { claim: [context], different: [{ ...context, selectedText: "Omega" }] },
      ];
      for (const { claim, different } of variants) {
        for (const route of ["refresh", "explicit recovery"] as const) {
          const f = yield* fixture(false, { ...saved, attachments: claim });
          f.accept(
            saved.text,
            variant === "missing" ? [] : variant === "different" ? different : claim,
          );
          if (route === "refresh")
            yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
          else {
            const recovery = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
              Effect.provideContext(f.context),
              Effect.result,
            );
            expect(recovery._tag).toBe(variant === "matching" ? "Success" : "Failure");
          }
          const [record] = yield* f.storage.list();
          if (variant === "matching")
            expect(record).toMatchObject({ status: "activated", text: "", attachments: [] });
          else expect(record).toEqual(f.claimed);
        }
      }
    }),
);

it.live(
  "accepts persisted image bytes with their generated original link but not a link alone",
  () =>
    Effect.gen(function* () {
      const image = {
        kind: "image" as const,
        data: "AQID",
        name: "image.png",
        mimeType: "image/png",
      };
      const inputReference = {
        kind: "input" as const,
        id: crypto.randomUUID(),
        name: image.name,
        mimeType: image.mimeType,
        byteLength: 3,
      };
      const originalPath = "/vault/original-image.png";
      for (const withPixels of [false, true]) {
        const f = yield* fixture(false, { ...saved, attachments: [image] });
        f.accept(
          saved.text,
          withPixels
            ? [{ ...image, inputReference, originalPath }]
            : [{ kind: "file", name: image.name, path: originalPath, inputReference }],
        );
        yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
        const [record] = yield* f.storage.list();
        if (withPixels) expect(record).toMatchObject({ status: "activated", attachments: [] });
        else expect(record).toEqual(f.claimed);
      }
    }),
);

it.live("keeps an uncertain file claim even when the saved row names a matching file", () =>
  Effect.gen(function* () {
    const attachment = { kind: "file" as const, name: "notes.txt", path: "/outside/notes.txt" };
    const f = yield* fixture(false, { ...saved, attachments: [attachment] });
    f.accept();
    yield* reconcileInterrupted().pipe(Effect.provideContext(f.context));
    const recovered = yield* recoverUncertain(saved.sessionId, f.claimed.revision).pipe(
      Effect.provideContext(f.context),
      Effect.result,
    );
    expect(recovered._tag).toBe("Failure");
    expect(yield* f.storage.list()).toEqual([f.claimed]);
  }),
);

it.live("two refreshes of one cold claim settle it once", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    f.accept();
    const base = yield* CakeSessionRuntimes.pipe(Effect.provideContext(f.context));
    const bothReading = yield* Deferred.make<void>();
    let reads = 0;
    const sessions = CakeSessionRuntimes.of({
      ...base,
      firstTurnEvidence: (target, text) =>
        Effect.gen(function* () {
          if (++reads === 2) yield* Deferred.succeed(bothReading, undefined);
          yield* Deferred.await(bothReading);
          return yield* base.firstTurnEvidence(target, text);
        }),
    });
    yield* Effect.all([reconcileInterrupted(), reconcileInterrupted()], {
      concurrency: "unbounded",
    }).pipe(Effect.provideService(CakeSessionRuntimes, sessions), Effect.provideContext(f.context));
    expect(reads).toBe(2);
    expect(
      (yield* todos.list(saved.projectPath).pipe(Effect.provideContext(f.context))).items,
    ).toHaveLength(1);
    expect(yield* f.storage.list()).toMatchObject([
      { status: "activated", revision: f.claimed.revision + 1 },
    ]);
  }),
);
