import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { expect } from "vitest";
import type { SessionCard } from "../../../../src/contracts/conversations/session-card";
import { SessionArchiveStorage } from "../../../../src/services/storage/SessionArchiveStorage";
import { makeSessionArchiveStorageLive } from "../../../../src/services/storage/SessionArchiveStorageLive";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { recoveryRecordFileName } from "../../../../src/services/storage/internal/recoveryRecordFiles";
import { SessionCardStorage } from "../../../../src/services/storage/SessionCardStorage";
import { makeIntegrationStorageLive } from "../../helpers/integrationStorage";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const question: SessionCard = {
  kind: "interview",
  callId: "call-1",
  request: {
    protocol: "cake.request/v1",
    id: "choice",
    title: "Choose",
    responseSchema: { type: "string" },
    view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "text" }] },
    fallback: { markdown: "Choose." },
  },
};
const answered: SessionCard = {
  ...question,
  result: { interviewId: "call-1", cancelled: false, value: "yes" },
};
const visual: SessionCard = {
  kind: "artifact",
  callId: "call-2",
  pointer: {
    protocol: "cake.artifact/v1",
    lineageId: "chart",
    revision: 1,
    kind: "html",
    digest: "a".repeat(64),
    stableRef: "cake://artifact/chart",
    exactRef: "cake://artifact/chart@r1",
  },
};

it.effect("saves one card per tool call across restarts, separately for each session", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const cards = yield* SessionCardStorage;
      yield* Effect.all([cards.put("one", [question]), cards.put("one", [visual])], {
        concurrency: "unbounded",
      });
      yield* cards.put("one", [answered]);
      yield* cards.put("two", [visual]);
    }).pipe(Effect.provide(makeIntegrationStorageLive(root)));
    yield* Effect.gen(function* () {
      const cards = yield* SessionCardStorage;
      expect(yield* cards.get("one")).toEqual([visual, answered]);
      expect(yield* cards.get("two")).toEqual([visual]);
      expect(yield* cards.get("missing")).toEqual([]);
      expect(yield* cards.list()).toHaveLength(2);
    }).pipe(Effect.provide(makeIntegrationStorageLive(root)));
  }).pipe(Effect.provide(platform)),
);

it.effect("deletes a session's cards with the session", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const location = {
      cwd: root,
      activeRoot: `${root}/active`,
      resolvedRoot: `${root}/resolved`,
    };
    yield* Effect.gen(function* () {
      const cards = yield* SessionCardStorage;
      yield* (yield* SessionBindingStorage).bind({
        sessionId: "one",
        integration: "agent",
        nativeRef: "native",
        workingDirectory: root,
        sessionDirectory: location.activeRoot,
        createdAt: 1,
      });
      yield* cards.put("one", [visual]);
      yield* cards.put("two", [visual]);
      yield* (yield* SessionArchiveStorage).delete("one", location);
      expect((yield* cards.list()).map((record) => record.sessionId)).toEqual(["two"]);
    }).pipe(
      Effect.provide(
        makeSessionArchiveStorageLive(`${root}/archive`, location).pipe(
          Layer.provideMerge(makeIntegrationStorageLive(root)),
        ),
      ),
    );
  }).pipe(Effect.provide(platform)),
);

it.effect("deletes a session whose card record is damaged, and only then drops the record", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const location = {
      cwd: root,
      activeRoot: `${root}/active`,
      resolvedRoot: `${root}/resolved`,
    };
    const services = makeSessionArchiveStorageLive(`${root}/archive`, location).pipe(
      Layer.provideMerge(makeIntegrationStorageLive(root)),
    );
    yield* Effect.gen(function* () {
      yield* (yield* SessionBindingStorage).bind({
        sessionId: "one",
        integration: "agent",
        nativeRef: "native",
        workingDirectory: root,
        sessionDirectory: location.activeRoot,
        createdAt: 1,
      });
      const cards = yield* SessionCardStorage;
      yield* cards.put("one", [visual]);
      yield* cards.put("two", [visual]);
    }).pipe(Effect.provide(services));
    const file = `${root}/session-cards/${recoveryRecordFileName("one")}`;
    yield* fs.writeFileString(file, '{"version":1,"data":');
    yield* Effect.gen(function* () {
      const cards = yield* SessionCardStorage;
      // Never replaced or skipped while the session exists: cleanup must see the damage.
      expect((yield* Effect.flip(cards.put("one", [visual]))).operation).toBe("decode");
      expect((yield* Effect.flip(cards.list())).operation).toBe("decode");
      expect(yield* fs.readFileString(file)).toBe('{"version":1,"data":');
      yield* (yield* SessionArchiveStorage).delete("one", location);
      expect((yield* Effect.flip((yield* SessionBindingStorage).resolve("one"))).message).toMatch(
        /deleted/,
      );
      expect((yield* cards.list()).map((record) => record.sessionId)).toEqual(["two"]);
    }).pipe(Effect.provide(services));
  }).pipe(Effect.provide(platform)),
);
