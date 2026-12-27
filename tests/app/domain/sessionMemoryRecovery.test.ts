import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "@effect/vitest";
import {
  SessionCardStorage,
  makeSessionCardStorageLive,
} from "../../../src/services/storage/SessionCardStorage";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, FileSystem, Queue, Stream, Layer } from "effect";
import { TestClock } from "effect/testing";
import { memoryRecoveryEvents } from "../../../src/domain/project-sessions/sessionMemoryRecovery";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { integrationHistoryPages } from "../../../src/services/integrations/session-memory-history";
import { piHistoryPages } from "../../../src/services/pi/session-memory-history";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";

it.effect(
  "commits at bounded native entry boundaries, resumes after interruption, and skips a proven file",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = join(yield* fs.makeTempDirectoryScoped(), "fixture.jsonl");
      const entries = Array.from({ length: 300 }, (_, i) => ({
        type: "message",
        id: `entry-${i}`,
        message: { role: "user", timestamp: i, content: `Speech ${i} Ω` },
      }));
      yield* fs.writeFileString(
        file,
        [
          { type: "session", id: "source" },
          ...entries,
          { type: "custom", id: "marker", customType: "cake.tool-compact/v1" },
          { ...entries[0], id: "replayed" },
          {
            type: "custom",
            id: "provenance",
            customType: "cake.tool-compact-provenance/v1",
            data: { markerEntryId: "marker" },
          },
        ]
          .map((row) => JSON.stringify(row) + "\n")
          .join(""),
      );
      const [first] = yield* piHistoryPages(file, "source").pipe(Stream.take(1), Stream.runCollect);
      assert.ok(first);
      assert.equal(first.health.status, "unknown");
      assert.equal(first.entries.length, 127);
      const resumed = yield* piHistoryPages(file, "source", first.health).pipe(Stream.runCollect);
      assert.ok(resumed.every((page) => page.entries.length <= 128));
      assert.deepEqual(
        [first, ...resumed].flatMap((page) => page.entries.map((item) => item.text)),
        entries.map((row) => row.message.content),
      );
      const last = resumed.at(-1);
      assert.ok(last);
      assert.equal(last.health.status, "verified");
      assert.deepEqual(
        yield* piHistoryPages(file, "source", last.health).pipe(Stream.runCollect),
        [],
      );
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "uses only the registered cold reader, resumes an adapter page and detects edits beyond an unchanged newest page",
  () =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const cards = yield* SessionCardStorage.pipe(
        Effect.provide(makeSessionCardStorageLive(directory)),
      );
      yield* cards.put("source", [
        {
          kind: "input",
          callId: "input:notice",
          origin: { _tag: "WorkboardDelivery", boardId: "board", sequences: [1] },
        },
      ]);
      const registry = makeIntegrationRegistry({
        id: "pi",
        name: "Pi",
        async open() {
          throw new Error("No live session");
        },
      });
      let past = "Earlier";
      yield* registry.register({
        id: "fixture",
        name: "Fixture",
        async open() {
          throw new Error("No live session");
        },
        history: {
          async inspect() {
            return {
              streaming: false,
              messages: Array.from({ length: 129 }, (_, i) => ({
                id: String(i),
                role: "assistant" as const,
                text: `Reply ${i}`,
              })),
              cursor: "older",
            };
          },
          async page(_binding, _cwd, cursor) {
            assert.equal(cursor, "older");
            return {
              streaming: false,
              messages: [
                { id: "hidden", role: "user", turnId: "notice", text: "Private transport" },
                { id: "old", role: "user", text: past },
              ],
            };
          },
        },
      });
      const pages = (prior?: Parameters<typeof integrationHistoryPages>[1]) =>
        integrationHistoryPages(
          {
            sessionId: "source",
            integration: "fixture",
            nativeRef: "external",
            workingDirectory: "/project",
            sessionDirectory: "/sessions",
            createdAt: 10,
          },
          prior,
        ).pipe(
          Stream.provideService(IntegrationRegistry, registry),
          Stream.provideService(SessionCardStorage, cards),
        );
      const [first] = yield* pages().pipe(Stream.take(1), Stream.runCollect);
      assert.ok(first);
      assert.equal(first.entries.length, 128);
      const rest = yield* pages(first.health).pipe(Stream.runCollect);
      assert.deepEqual(
        rest.flatMap((page) => page.entries.map((row) => row.text)),
        ["Reply 128", "Earlier"],
      );
      const last = rest.at(-1);
      assert.ok(last);
      assert.equal(last.health.status, "verified");
      assert.deepEqual(yield* pages(last.health).pipe(Stream.runCollect), []);
      past = "Changed earlier";
      const replay = yield* pages(last.health).pipe(Stream.runCollect);
      assert.equal(replay.at(-1)?.entries[0]?.text, past);
      assert.notEqual(replay.at(-1)?.health.fingerprint, last.health.fingerprint);
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);

for (const integration of ["cake.claude", "cake.antigravity"]) {
  it.effect(`reads ${integration} originals once per local revision, never per display page`, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const path = join(directory, "fixture.jsonl");
      yield* fs.writeFileString(path, "first");
      const cards = yield* SessionCardStorage.pipe(
        Effect.provide(makeSessionCardStorageLive(directory)),
      );
      let reads = 0;
      let pages = 0;
      let present = true;
      const registry = makeIntegrationRegistry({
        id: integration,
        name: "Fixture",
        async open() {
          throw new Error("No live session");
        },
        history: {
          async transcriptFile() {
            return present ? path : undefined;
          },
          async inspect() {
            reads++;
            return {
              streaming: false,
              messages: [{ id: "first", role: "user", text: `Revision ${reads}` }],
              cursor: "display-only",
            };
          },
          async page() {
            pages++;
            throw new Error("Display history only");
          },
        },
      });
      const collect = (prior?: Parameters<typeof integrationHistoryPages>[1]) =>
        integrationHistoryPages(
          {
            integration,
            sessionId: "source",
            nativeRef: "native",
            workingDirectory: directory,
            sessionDirectory: directory,
            createdAt: 10,
          },
          prior,
        ).pipe(
          Stream.provideService(IntegrationRegistry, registry),
          Stream.provideService(SessionCardStorage, cards),
          Stream.runCollect,
        );
      const [first] = yield* collect();
      assert.ok(first);
      assert.equal(first.health.status, "verified");
      assert.deepEqual(yield* collect(first.health), []);
      assert.equal(reads, 1);
      yield* fs.writeFileString(path, "revised");
      const [next] = yield* collect(first.health);
      assert.ok(next);
      assert.equal(next.entries[0]?.text, "Revision 2");
      assert.deepEqual(yield* collect(next.health), []);
      present = false;
      const [missing] = yield* collect(next.health);
      assert.equal(missing?.health.status, "gap");
      assert.equal(reads, 2);
      assert.equal(pages, 0);
    }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );
}

it.effect(
  "an idle catalog initiates no more recovery, then a settled session wakes just that source",
  () =>
    Effect.gen(function* () {
      const catalogs = yield* SessionCatalogChanges;
      const changes = yield* catalogs.subscribe();
      const projects = yield* Queue.unbounded<string[]>();
      const work = yield* Queue.unbounded<string>();
      yield* memoryRecoveryEvents(Stream.fromQueue(projects), changes).pipe(
        Stream.runForEach((event) =>
          Queue.offer(work, "sessionId" in event ? event.sessionId : event._tag),
        ),
        Effect.forkScoped,
      );
      yield* Queue.offer(projects, ["/a", "/b"]);
      assert.equal(yield* Queue.take(work), "Resync");
      yield* Queue.offer(projects, ["/b", "/a"]);
      const source = {
        projectPath: "/a",
        sessionId: "one",
        workingDirectory: "/a",
        sessionDirectory: "/sessions",
      };
      yield* catalogs.publish({ _tag: "ProjectSessionActivityChanged", ...source });
      yield* TestClock.adjust("1 day");
      assert.equal(yield* Queue.size(work), 0);
      yield* catalogs.publish({ _tag: "ProjectSessionTurnSettled", ...source });
      assert.equal(yield* Queue.take(work), "one");
      yield* Queue.offer(projects, ["/b"]);
      assert.equal(yield* Queue.take(work), "Resync");
    }).pipe(Effect.provide(SessionCatalogChanges.layer)),
);
