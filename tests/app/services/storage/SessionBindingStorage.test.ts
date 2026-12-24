import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { CAKE_CHAT_SESSION_ID } from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { it, expect } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema, Stream } from "effect";
import {
  ProjectSessionControlInvocation,
  ProjectSessionPreview,
} from "../../../../src/contracts/project-sessions/project-session-data";
import { SavedDraftConfiguration } from "../../../../src/contracts/project-sessions/saved-draft-data";
import { archivedSummary } from "../../../../src/domain/project-sessions/projectSessionSummary";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import {
  SessionBindingStorage,
  makeSessionBindingStorageLive,
} from "../../../../src/services/storage/SessionBindingStorage";
import { SessionArchiveStorage } from "../../../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../../../src/services/storage/SessionArchiveStorageLive";
import { recoveryRecordFileName } from "../../../../src/services/storage/internal/recoveryRecordFiles";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const binding = {
  sessionId: "cake:session:one",
  integration: "scripted",
  nativeRef: "opaque:/../ref:one",
  workingDirectory: "/project",
  sessionDirectory: "/sessions",
  createdAt: 123,
  name: "Original",
};
const { sessionId, nativeRef, integration } = binding;
const owner = { nativeRef, integration };
const configuration = {
  integration,
  provider: "example",
  modelId: "model",
  thinkingLevel: "off" as const,
  fastMode: false,
  options: { tone: "formal" },
  preset: { id: "12345678-1234-4321-8765-123456789abc", promptFile: "example.md" },
};

it.effect(
  "keeps permanent chat addresses outside selectable bindings without treating arbitrary colon IDs as permanent",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(`${root}/session-bindings`);
      yield* Effect.gen(function* () {
        const storage = yield* SessionBindingStorage;
        for (const id of [CAKE_CHAT_SESSION_ID, projectChatSessionId("/example")]) {
          const stale = { ...binding, sessionId: id };
          const file = `${root}/session-bindings/${recoveryRecordFileName(id)}`;
          const body = JSON.stringify({ version: 1, data: stale });
          yield* fs.writeFileString(file, body);
          expect((yield* Effect.flip(storage.bind(stale))).message).toContain(
            "runs on its own sessions",
          );
          expect(yield* storage.get(id)).toBeUndefined();
          expect(yield* storage.resolve(id)).toEqual({ integration: "pi", nativeRef: id });
          expect(yield* fs.readFileString(file)).toBe(body);
        }
        const ordinary = { ...binding, sessionId: "project-chat:old:session" };
        yield* storage.bind(ordinary);
        expect(yield* storage.list()).toEqual([ordinary]);
      }).pipe(Effect.provide(makeSessionBindingStorageLive(root)));
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "reserves a Cake ID once across competing owners and persists only metadata across restart",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const live = () => makeSessionBindingStorageLive(root);
      yield* Effect.gen(function* () {
        const storage = yield* SessionBindingStorage;
        const legacy = "project-chat:legacy:side-chat:opaque";
        expect(yield* storage.resolve(legacy)).toEqual({ integration: "pi", nativeRef: legacy });
        expect(yield* fs.exists(`${root}/session-bindings`)).toBe(false);
        yield* storage.bind(binding);
        yield* storage.bind({ ...binding, name: "Ignored" });
        expect(yield* storage.get(sessionId)).toEqual(binding);
        for (const changed of [
          { nativeRef: "other" },
          { integration: "pi" },
          { workingDirectory: "/other" },
        ])
          expect((yield* Effect.flip(storage.bind({ ...binding, ...changed }))).operation).toBe(
            "bind",
          );
        expect(
          (yield* Effect.flip(
            storage.updateMetadata(sessionId, {
              configuration: { ...configuration, integration: "pi" },
            }),
          )).operation,
        ).toBe("encode");
        const patch = {
          configuration,
          name: "Renamed",
          messageCount: 2,
          modifiedAt: 456,
          integration: "pi",
          nativeRef: "hijack",
          messages: ["must not be written"],
        };
        const pendingTurns = [
          { turnId: "turn-one", sender: "requester", text: "must not be written" },
        ];
        yield* Effect.all(
          [
            storage.updateMetadata(sessionId, patch),
            storage.updateMetadata(sessionId, { pendingTurns }),
          ],
          { concurrency: "unbounded" },
        );
        const second = { ...binding, sessionId: "other" };
        const attempts = yield* Effect.all(
          [
            Effect.result(storage.bind(second)),
            Effect.result(storage.bind({ ...second, integration: "another" })),
          ],
          { concurrency: "unbounded" },
        );
        expect(attempts.filter((result) => result._tag === "Success")).toHaveLength(1);
      }).pipe(Effect.provide(live()));
      const persisted = yield* fs.readFileString(
        `${root}/session-bindings/${recoveryRecordFileName(sessionId)}`,
      );
      expect(persisted).not.toContain("must not be written");
      yield* Effect.gen(function* () {
        const storage = yield* SessionBindingStorage;
        expect(yield* storage.resolve(sessionId)).toEqual(owner);
        expect(yield* storage.get(sessionId)).toEqual({
          ...binding,
          configuration,
          name: "Renamed",
          messageCount: 2,
          modifiedAt: 456,
          pendingTurns: [{ turnId: "turn-one", sender: "requester" }],
        });
        expect(yield* storage.list()).toHaveLength(2);
      }).pipe(Effect.provide(live()));
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "reads only the requested binding and never converts damaged ownership evidence to legacy Pi",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(`${root}/session-bindings`);
      const file = `${root}/session-bindings/${recoveryRecordFileName(sessionId)}`;
      yield* fs.writeFileString(
        file,
        JSON.stringify({ version: 1, data: { ...binding, sessionId: "different" } }),
      );
      yield* Effect.gen(function* () {
        const storage = yield* SessionBindingStorage;
        expect(yield* storage.resolve("legacy:123")).toEqual({
          integration: "pi",
          nativeRef: "legacy:123",
        });
        expect((yield* Effect.flip(storage.resolve(sessionId))).operation).toBe("decode");
        expect((yield* Effect.flip(storage.bind(binding))).operation).toBe("decode");
      }).pipe(Effect.provide(makeSessionBindingStorageLive(root)));
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "locates, resolves, restores and removes a bound session without opening an integration or creating a native file",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const location = {
        cwd: root,
        activeRoot: `${root}/active`,
        resolvedRoot: `${root}/resolved`,
      };
      const project = { projectPath: root, projectName: "Project" };
      const storage = makeSessionBindingStorageLive(root);
      const archive = makeSessionArchiveStorageLive(`${root}/archive`, location).pipe(
        Layer.provideMerge(storage),
      );
      const open = async (): Promise<never> => {
        throw new Error("metadata must not open a session");
      };
      const registry = makeIntegrationRegistry({ id: "pi", name: "Pi", open });
      yield* Effect.gen(function* () {
        const bindings = yield* SessionBindingStorage;
        const archives = yield* SessionArchiveStorage;
        yield* bindings.bind({
          ...binding,
          workingDirectory: root,
          sessionDirectory: location.activeRoot,
        });
        const wrong = { ...location, cwd: "/other" };
        expect(yield* archives.locateAcross(sessionId, [location, wrong], (v) => v)).toEqual([
          location,
        ]);
        expect(yield* archives.locate(sessionId, wrong)).toBeUndefined();
        expect(yield* archives.locateMany([sessionId], location)).toEqual(new Set([sessionId]));
        expect(yield* archives.locate(sessionId, location)).toBe("active");
        expect(yield* archives.resolveProject(sessionId, location, project)).toBe(true);
        expect(yield* archives.locate(sessionId, location)).toBe("resolved");
        const entries = yield* Stream.runCollect(
          archives.migrateProject(root, "Project", [{ location }]),
        );
        expect(yield* Stream.runCollect(archives.resolvedProjects(root))).toEqual(entries);
        const entry = entries[0];
        if (!entry) return yield* Effect.die("missing archive");
        expect(entry).toMatchObject({ sessionId, integration, title: "Original" });
        expect(yield* archives.resolvedEntry(sessionId, location)).toMatchObject({
          integration,
          id: sessionId,
        });
        expect(yield* archivedSummary(entry, undefined, new Set())).toMatchObject({
          integration,
          integrationUnavailable: true,
        });
        yield* registry.register({ id: integration, name: "Scripted", open });
        expect(
          (yield* archivedSummary(entry, undefined, new Set())).integrationUnavailable,
        ).toBeUndefined();
        yield* archives.restoreProject(sessionId);
        expect(yield* archives.locate(sessionId, location)).toBe("active");
        yield* archives.resolveProject(sessionId, location, project);
        yield* archives.deleteResolvedProject(sessionId);
        expect(yield* archives.locate(sessionId, location)).toBeUndefined();
        expect((yield* Effect.flip(bindings.resolve(sessionId))).operation).toBe("resolve");
        expect(yield* fs.exists(location.activeRoot)).toBe(false);
      }).pipe(Effect.provide(archive), Effect.provideService(IntegrationRegistry, registry));
    }).pipe(Effect.provide(platform)),
);

it("preserves integration defaults and options through draft and creation contracts", () => {
  const model = {
    integration,
    provider: "",
    modelId: "",
    thinkingLevel: "off",
    fastMode: false,
    options: { style: "compact" },
  };
  const create = { _tag: "CreateSession", name: "Task", initialPrompt: "Start", model };
  expect(Schema.decodeUnknownSync(ProjectSessionControlInvocation)(create)).toEqual(create);
  expect(Schema.decodeUnknownSync(SavedDraftConfiguration)(model)).toEqual(model);
  const preview = {
    sessionId,
    projectPath: "/p",
    workingDirectory: "/p",
    sessionFile: "",
    parts: [],
    resolved: false,
  };
  expect(Schema.is(ProjectSessionPreview)(preview)).toBe(false);
  expect(Schema.is(ProjectSessionPreview)({ ...preview, integration })).toBe(true);
});

it.effect(
  "binds one live Cake session per external reference and location, even when attaches race",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const storage = yield* SessionBindingStorage;
        const key = { integration, nativeRef, workingDirectory: binding.workingDirectory };
        expect(yield* storage.findAttached(key)).toBeUndefined();
        const raced = yield* Effect.all(
          ["first", "second", "third"].map((id) =>
            storage.bindUnique({ ...binding, sessionId: `attach:${id}` }),
          ),
          { concurrency: "unbounded" },
        );
        expect(new Set(raced.map((row) => row.sessionId)).size).toBe(1);
        expect(yield* storage.list()).toHaveLength(1);
        expect(yield* storage.findAttached(key)).toEqual(raced[0]);
        // Another directory is another attachment of the same external session.
        const elsewhere = yield* storage.bindUnique({
          ...binding,
          sessionId: "attach:elsewhere",
          workingDirectory: "/other",
        });
        expect(elsewhere.sessionId).toBe("attach:elsewhere");
        // A used Cake ID never takes a different owner.
        const used = { ...binding, sessionId: raced[0]!.sessionId, nativeRef: "other" };
        expect((yield* Effect.flip(storage.bindUnique(used))).operation).toBe("bind");
        // Deletion (not resolution) frees the reference for a new attachment.
        yield* storage.markDeleted(raced[0]!.sessionId);
        expect(yield* storage.findAttached(key)).toBeUndefined();
        expect(yield* storage.bindUnique(binding)).toEqual(binding);
        expect(yield* storage.findAttached(key)).toEqual(binding);
      }).pipe(Effect.provide(makeSessionBindingStorageLive(root)));
    }).pipe(Effect.provide(platform)),
);

it.effect("moves a session to another native session only from the one it has", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const storage = yield* SessionBindingStorage;
      yield* storage.bind(binding);
      yield* storage.updateMetadata(sessionId, { pendingTurns: [{ turnId: "waiting" }] });
      yield* storage.replaceNativeRef(sessionId, { from: nativeRef, to: "next" });
      const moved = { ...binding, nativeRef: "next", pendingTurns: [{ turnId: "waiting" }] };
      expect(yield* storage.get(sessionId)).toEqual(moved);
      yield* Effect.flip(storage.replaceNativeRef(sessionId, { from: nativeRef, to: "other" }));
      yield* Effect.flip(storage.replaceNativeRef("missing", { from: "next", to: "other" }));
      expect(yield* storage.get(sessionId)).toEqual(moved);
      yield* storage.markDeleted(sessionId);
      yield* Effect.flip(storage.replaceNativeRef(sessionId, { from: "next", to: "other" }));
    }).pipe(Effect.provide(makeSessionBindingStorageLive(root)));
    // A new Cake reads the same from the file.
    const after = yield* SessionBindingStorage.pipe(
      Effect.flatMap((storage) => storage.get(sessionId)),
      Effect.provide(makeSessionBindingStorageLive(root)),
    );
    expect(after?.nativeRef).toBe("next");
  }).pipe(Effect.provide(platform)),
);
