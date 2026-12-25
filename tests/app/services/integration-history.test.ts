import { makeIntegrationStorageLive } from "../helpers/integrationStorage";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, FileSystem, Layer, Schema, Stream } from "effect";
import { expect, vi } from "vitest";
import { join } from "node:path";
import { makeCakeSessionRuntimesLive } from "../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";
import { makePiHistory } from "../../../src/services/pi/integration-history";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { makeIntegrationHistory } from "../../../src/services/integrations/history";
import {
  forkOriginal,
  listOriginals,
  readOriginal,
} from "../../../src/services/integrations/history-sources";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import type { CakeIntegration, IntegrationSnapshot } from "../../../src/integration-sdk";
import { projectSnapshot } from "../../../src/services/integrations/projection";
import { history as readHistory } from "../../../src/domain/conversations/sessionChats";
import { projectPreviewSnapshot } from "../../../src/domain/conversations/conversations";
import { ProjectSessionPreview } from "../../../src/contracts/project-sessions/project-session-data";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const noOpen = async () => {
  throw new Error("Must not open any runtime");
};

it.effect(
  "lists only metadata, reads the selected opaque binding, and never substitutes another history on removal",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const query = { workingDirectory: root, sessionDirectory: join(root, "sessions") };
      const registry = makeIntegrationRegistry({
        id: "pi",
        name: "Pi",
        open: noOpen,
        history: makePiHistory(undefined, query.sessionDirectory),
      });
      const inspect = vi.fn(async () => ({
        messages: [{ role: "assistant" as const, id: "message:7", text: "the original" }],
        streaming: false,
      }));
      const other: CakeIntegration = {
        id: "other",
        name: "Other",
        open: noOpen,
        history: {
          inspect,
          discover() {
            throw new Error("Do not fetch a catalog for bound sessions");
          },
        },
      };
      yield* registry.register(other);
      yield* Effect.gen(function* () {
        const bindings = yield* SessionBindingStorage;
        const sessions = yield* makeIntegrationHistory(yield* CakeSessionRuntimes);
        for (let i = 0; i < 20; i++)
          yield* bindings.bind({
            ...query,
            sessionId: `cake:${i}`,
            integration: "other",
            nativeRef: `same:provider/${i}`,
            createdAt: i,
          });
        const target = { ...query, sessionId: "cake:7" };
        const ids = yield* Stream.runCollect(
          sessions.sessionIds({ ...query, excludedSessionIds: ["cake:8"] }),
        );
        expect(ids).toHaveLength(19);
        expect(ids).not.toContain("cake:8");
        expect(yield* Stream.runCollect(sessions.catalog(query))).toHaveLength(20);
        for (const foreign of [
          { ...target, workingDirectory: join(root, "foreign") },
          { ...target, sessionDirectory: join(root, "other-sessions") },
        ]) {
          expect((yield* Effect.flip(sessions.inspect(foreign))).message).toMatch(/workspace/);
          expect(
            String(yield* Effect.flip(listOriginals(foreign, { sessionId: target.sessionId }))),
          ).toMatch(/workspace/);
          expect(
            String(yield* Effect.flip(readOriginal(foreign, { entryId: "message:7" }))),
          ).toMatch(/workspace/);
          expect(
            String(
              yield* Effect.flip(
                forkOriginal(foreign, {
                  messageId: "message:7",
                  title: "Fork",
                  destinationWorkingDirectory: root,
                }),
              ),
            ),
          ).toMatch(/workspace/);
        }
        // Only a cheap read may answer a list. `inspect` could load everything or call a service.
        expect(yield* sessions.contextMetadata(target)).toBeUndefined();
        const contextMetadata = vi.fn(async () => ({ estimatedTokens: 1200 }));
        yield* registry.replace({ ...other, history: { ...other.history, contextMetadata } });
        expect(yield* sessions.contextMetadata(target)).toEqual({ estimatedTokens: 1200 });
        expect(contextMetadata).toHaveBeenCalledExactlyOnceWith(
          { sessionId: "cake:7", integrationId: "other", nativeRef: "same:provider/7" },
          root,
        );
        yield* registry.replace(other);
        expect(inspect).not.toHaveBeenCalled();
        const preview = yield* sessions.inspect(target);
        expect(preview).toMatchObject({
          integration: "other",
          sessionId: "cake:7",
          sessionFile: "",
          parts: [{ entryId: "message:7", text: "the original" }],
        });
        expect(inspect).toHaveBeenCalledExactlyOnceWith(
          { sessionId: "cake:7", integrationId: "other", nativeRef: "same:provider/7" },
          root,
        );
        const page = yield* listOriginals(target, { sessionId: target.sessionId });
        expect(page.messages[0]?.ref).toEqual(messageReference(target.sessionId, "message:7"));
        expect(JSON.stringify(page)).not.toContain("the original");
        expect(
          yield* readOriginal(target, { entryId: "message:7", offset: 4, maxChars: 3 }),
        ).toMatchObject({ text: "ori", nextOffset: 7 });
        expect(
          yield* sessions.firstTurnEvidence(target, { text: "the original", attachments: [] }),
        ).toBe("uncertain");
        // Summaries carry the cloud workspace capability so chrome is right before opening.
        expect(yield* sessions.catalogEntry(query, target.sessionId)).not.toHaveProperty(
          "remoteWorkspace",
        );
        yield* registry.replace({ ...other, capabilities: { remoteWorkspace: true } });
        expect(yield* sessions.catalogEntry(query, target.sessionId)).toMatchObject({
          remoteWorkspace: true,
        });
        yield* registry.remove("other");
        expect(yield* sessions.catalogEntry(query, target.sessionId)).toMatchObject({
          integrationUnavailable: true,
        });
        expect((yield* Effect.flip(sessions.inspect(target))).message).toMatch(/unavailable/);
        expect(String(yield* Effect.flip(readOriginal(target, { entryId: "message:7" })))).toMatch(
          /unavailable/,
        );
        expect(
          String(
            yield* Effect.flip(
              forkOriginal(target, {
                messageId: "message:7",
                title: "Fork",
                destinationWorkingDirectory: root,
              }),
            ),
          ),
        ).toMatch(/unavailable/);
        yield* registry.register(other);
        expect((yield* sessions.inspect(target)).parts).toEqual(preview.parts);
        yield* bindings.markDeleted(target.sessionId);
        expect(yield* sessions.catalogEntry(query, target.sessionId)).toBeUndefined();
        expect((yield* Effect.flip(sessions.inspect(target))).message).toMatch(/deleted/);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            fakeCakeSessionRuntimes(),
            Layer.succeed(IntegrationRegistry, registry),
            makeIntegrationStorageLive(root),
          ),
        ),
      );
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "uses the live projector for rich cold history and preserves display IDs through a read-only preview",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const target = {
        sessionId: "bound",
        workingDirectory: root,
        sessionDirectory: join(root, "sessions"),
      };
      const binding = {
        sessionId: target.sessionId,
        integrationId: "other",
        nativeRef: "native:7",
      };
      const snapshot: IntegrationSnapshot = {
        messages: [],
        streaming: false,
        model: { modelId: "medium", name: "Example medium" },
        contextMetadata: { estimatedTokens: 100 },
        extensionUi: { title: "Published", statuses: [{ key: "build", text: "Complete" }] },
        diagnostics: ["Tool failed"],
        usage: {
          tokens: { input: 4, output: 7, total: 11, cacheRead: 0, cacheWrite: 0 },
          cost: 0.5,
        },
        parts: [
          {
            kind: "text",
            id: "user-display",
            role: "user",
            entryId: "entry",
            text: "Create a chart",
            status: "complete",
          },
          {
            kind: "attachment",
            id: "pic",
            attachmentKind: "image",
            mediaType: "image/png",
            name: "chart.png",
            data: "AA==",
          },
          { kind: "reasoning", id: "note", text: "Choose a legend", status: "complete" },
          {
            kind: "tool",
            id: "run",
            name: "edit",
            input: '{"path":"data"}',
            state: "error",
            output: "conflict",
            outputContent: [
              { type: "text", text: "conflict" },
              { type: "image", data: "AA==", mimeType: "image/png" },
            ],
            filePath: "data",
            diff: "-old\n+new",
            nestedCalls: {
              calls: [
                {
                  id: "child",
                  name: "read",
                  input: "{}",
                  state: "success",
                  outputAvailability: "unavailable",
                },
              ],
              complete: true,
            },
          },
          { kind: "notice", id: "failed", tone: "error", title: "Edit failed" },
          {
            kind: "text",
            id: "answer-display",
            entryId: "assistant-entry",
            role: "assistant",
            text: "Check the file.",
            status: "complete",
          },
        ],
      };
      const registry = makeIntegrationRegistry({ id: "pi", name: "Pi", open: noOpen });
      const inspect = vi.fn(async () => snapshot);
      yield* registry.register({
        id: binding.integrationId,
        name: "Other",
        open: noOpen,
        history: { inspect },
      });
      yield* Effect.gen(function* () {
        yield* (yield* SessionBindingStorage).bind({
          ...target,
          integration: binding.integrationId,
          nativeRef: binding.nativeRef,
          createdAt: 1,
        });
        const sessions = yield* makeIntegrationHistory(yield* CakeSessionRuntimes);
        const cold = yield* sessions.inspect(target);
        const live = projectSnapshot(binding, snapshot, {}, root);
        const preview = yield* Schema.decodeUnknownEffect(ProjectSessionPreview)({
          ...cold,
          workingDirectory: root,
          projectPath: root,
          resolved: true,
          model: cold.currentModel,
        });
        const projected = projectPreviewSnapshot(preview);
        expect(projected.parts).toEqual(live.parts);
        expect(projected.parts).toEqual(snapshot.parts);
        expect(projected).toMatchObject({
          usage: snapshot.usage,
          model: { provider: "", id: "medium", name: "Example medium" },
          diagnostics: snapshot.diagnostics,
          extensionUi: snapshot.extensionUi,
          sessionId: binding.sessionId,
          sessionFile: "",
        });
        expect(preview.contextMetadata).toEqual(snapshot.contextMetadata);
        expect(inspect).toHaveBeenCalledExactlyOnceWith(binding, root);
        const page = yield* listOriginals(target, { sessionId: target.sessionId });
        expect(page.messages.map((item) => item.entryId)).toEqual(["entry", "assistant-entry"]);
        expect((yield* readOriginal(target, { entryId: "assistant-entry" })).text).toBe(
          "Check the file.",
        );
        const richer = {
          ...snapshot,
          messages: [{ role: "assistant" as const, id: "assistant-entry", text: "original body" }],
        };
        inspect.mockResolvedValue(richer);
        expect((yield* sessions.inspect(target)).parts).toEqual(live.parts);
        expect((yield* readOriginal(target, { entryId: "assistant-entry" })).text).toBe(
          "original body",
        );
        expect((yield* sessions.inspect(target, { includeParts: false })).parts).toEqual([]);
        inspect.mockResolvedValue({ ...snapshot, cursor: "older:1" });
        expect((yield* sessions.inspect(target)).historyCursor).toBeUndefined();
        yield* registry.remove("other");
        const pageRead = vi.fn(async () => ({ ...snapshot, cursor: "older:2" }));
        yield* registry.register({
          id: "other",
          name: "Other",
          open: noOpen,
          history: { inspect, page: pageRead },
        });
        const paged = projectPreviewSnapshot(yield* sessions.inspect(target));
        expect(paged.historyCursor).toBe("older:1");
        const earlier = yield* readHistory({ sessionId: target.sessionId, cursor: "older:1" });
        expect(earlier).toEqual({ parts: live.parts, cursor: "older:2" });
        expect(pageRead).toHaveBeenCalledExactlyOnceWith(binding, root, "older:1");
        const liveFailure = yield* readHistory({
          sessionId: target.sessionId,
          cursor: "older:1",
        }).pipe(
          Effect.provide(
            fakeCakeSessionRuntimes({
              hasCurrent: () => Effect.succeed(true),
              acquireSession: () =>
                Effect.fail(
                  new SessionRuntimeError({
                    operation: "acquireSession",
                    message: "Live owner unavailable",
                  }),
                ),
            }),
          ),
          Effect.flip,
        );
        expect(liveFailure.message).toContain("Live owner unavailable");
        expect(pageRead).toHaveBeenCalledTimes(1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            fakeCakeSessionRuntimes(),
            Layer.succeed(IntegrationRegistry, registry),
            makeIntegrationStorageLive(root),
          ),
        ),
      );
    }).pipe(Effect.provide(platform)),
);

it.effect(
  "uses Pi's exact IDs across an SDK cold workspace fork and reads original bodies on demand",
  () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const workingDirectory = join(root, "source");
      const destinationWorkingDirectory = join(root, "destination");
      const sessionDirectory = join(root, "sessions");
      const manager = SessionManager.create(
        workingDirectory,
        cakeWorkspaceSessionDirectory(workingDirectory, sessionDirectory),
      );
      const first = manager.appendMessage({ role: "user", content: "Original", timestamp: 1 });
      manager.appendMessage({ role: "user", content: "Do not copy", timestamp: 2 });
      const sessionId = manager.getSessionId();
      const target = { workingDirectory, sessionId, sessionDirectory };
      const native = makeCakeSessionRuntimesLive(noOpen).pipe(
        Layer.provide(makeRuntimeRecoveryStorageTestLayer()),
      );
      const registry = Layer.effect(
        IntegrationRegistry,
        Effect.gen(function* () {
          return makeIntegrationRegistry({
            id: "pi",
            name: "Pi",
            open: noOpen,
            history: makePiHistory(yield* CakeSessionRuntimes, join(root, "wrong-root")),
          });
        }),
      ).pipe(Layer.provideMerge(native));
      yield* Effect.gen(function* () {
        const sessions = yield* makeIntegrationHistory(yield* CakeSessionRuntimes);
        expect(yield* Stream.runCollect(sessions.sessionIds(target))).toEqual([sessionId]);
        const file = manager.getSessionFile();
        if (!file) throw new Error("Missing original");
        expect(yield* Stream.runCollect(sessions.catalog(target))).toMatchObject([
          { id: sessionId, title: "Original", sessionFile: file, resolved: false, messageCount: 0 },
        ]);
        const preview = yield* sessions.inspect(target);
        expect(preview.parts).toHaveLength(2);
        expect(preview.sessionFile).toBe(file);
        expect(preview.contextMetadata?.estimatedTokens).toBeGreaterThan(0);
        expect((yield* sessions.inspect(target, { includeParts: false })).parts).toEqual([]);
        expect(yield* sessions.contextMetadata(target)).toEqual(preview.contextMetadata);
        const result = yield* forkOriginal(target, {
          messageId: first,
          title: "Fork",
          destinationWorkingDirectory,
        });
        expect(result.sessionId).not.toBe(sessionId);
        const binding = yield* (yield* SessionBindingStorage).resolve(result.sessionId);
        expect(binding).toEqual({ integration: "pi", nativeRef: result.sessionId });
        const fork = {
          ...target,
          sessionId: result.sessionId,
          workingDirectory: destinationWorkingDirectory,
        };
        const page = yield* listOriginals(fork, { sessionId: result.sessionId });
        expect(page.messages).toHaveLength(1);
        expect(page.messages[0]?.entryId).toBe(first);
        expect((yield* readOriginal(fork, { entryId: first })).text).toBe("Original");
        expect((yield* listOriginals(target, { sessionId })).messages).toHaveLength(2);

        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(file, "");
        expect((yield* Effect.flip(sessions.inspect(target))).message).toMatch(
          /nonempty regular file/,
        );
        expect(String(yield* Effect.flip(readOriginal(target, { entryId: first })))).toMatch(
          /nonempty regular file/,
        );
        expect(
          String(
            yield* Effect.flip(
              forkOriginal(target, {
                messageId: first,
                title: "Invalid fork",
                destinationWorkingDirectory,
              }),
            ),
          ),
        ).toMatch(/nonempty regular file/);
        expect(yield* fs.readFileString(file)).toBe("");
      }).pipe(Effect.provide(Layer.merge(registry, makeIntegrationStorageLive(root))));
    }).pipe(Effect.provide(platform)),
);
