import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { afterEach, describe, expect } from "vitest";
import { collectGarbage } from "../../../src/domain/artifacts/artifactGarbageCollection";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { widgetAddress } from "../../../src/contracts/widgets/widget-address";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import { makeArtifactProjectionLive } from "../../../src/services/artifacts/ArtifactProjectionLive";
import { SessionRuntimeError } from "../../../src/services/integrations/CakeSessionRuntimes";
import { makeDurableArtifactReferenceReader } from "../../../src/services/pi/runtime/durable-artifact-references";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const id = (value: string) => Schema.decodeUnknownSync(ArtifactLineageId)(value);
const snapshot = (lineageId: string, sessionId: string, number = 1): CakeArtifactV1 => ({
  protocol: "cake.artifact/v1",
  id: lineageId,
  sessionId,
  revision: number,
  kind: "markdown",
  payload: { markdown: `${lineageId}-${number}` },
  fallback: { markdown: `${lineageId}-${number}` },
  interaction: { mode: "present" },
});

const testLayer = async (options: {
  readonly sessionIds?: ReadonlyArray<string>;
  readonly pointerIds?: ReadonlyArray<string>;
  readonly familyIds?: ReadonlyArray<string>;
  readonly pointerFailure?: boolean;
  readonly scanFilesystem?: boolean;
  readonly newProfile?: boolean;
}) => {
  const root = await mkdtemp(join(tmpdir(), "cake-artifact-gc-"));
  roots.push(root);
  const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
  const sessionDirectory = join(root, "sessions");
  const resolvedSessionDirectory = join(root, "resolved");
  const load = options.scanFilesystem
    ? await Effect.runPromise(makeDurableArtifactReferenceReader())
    : undefined;
  if (load && !options.newProfile)
    await Promise.all([mkdir(sessionDirectory), mkdir(resolvedSessionDirectory)]);
  return {
    root,
    layer: Layer.mergeAll(
      platform,
      fakeApplicationState({ snapshot: defaultApplicationState }),
      makeArtifactStorageLive(join(root, "artifacts")).pipe(Layer.provide(platform)),
      makeArtifactProjectionLive(join(root, "cache")).pipe(Layer.provide(platform)),
      fakeCakeSessionRuntimes({
        durableArtifactReferences: (roots) =>
          load
            ? load(roots).pipe(
                Effect.mapError(
                  (cause) => new SessionRuntimeError({ operation: "scan", message: String(cause) }),
                ),
              )
            : options.pointerFailure
              ? Effect.fail(new SessionRuntimeError({ operation: "scan", message: "uncertain" }))
              : Effect.succeed({
                  sessionIds: options.sessionIds ?? [],
                  lineageIds: options.pointerIds ?? [],
                }),
      }),
      fakeSessionFamilyStorage({
        list: () =>
          Effect.succeed(
            (options.familyIds ?? []).map((familyId) => ({
              familyId,
              parentSessionId: `${familyId}-root`,
              projectPath: "/project",
              workingDirectory: "/project",
              createdAt: "2026-01-01T00:00:00.000Z",
              children: [],
            })),
          ),
      }),
      Layer.succeed(ProjectSessionConfiguration, {
        agentDirectory: "/agent",
        sessionDirectory,
        resolvedSessionDirectory,
      }),
    ),
  };
};

const publish = Effect.fn("Test.publishArtifact")(function* (
  lineageId: string,
  sessionId: string,
  target?: { type: "session"; sessionId: string } | { type: "family"; familyId: string },
) {
  const storage = yield* ArtifactStorage;
  const lineage = id(lineageId);
  if (target)
    return yield* storage.publishWithLink(
      {
        lineageId: lineage,
        expectedLatestRevision: 0,
        snapshot: snapshot(lineageId, sessionId),
        workingDirectory: "/project",
      },
      {
        lineageId: lineage,
        target,
        selection: { mode: "follow-latest" },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    );
  return yield* storage.publish({
    lineageId: lineage,
    expectedLatestRevision: 0,
    snapshot: snapshot(lineageId, sessionId),
    workingDirectory: "/project",
  });
});

describe("artifact reachability garbage collection", () => {
  it.effect(
    "retains permanent Cake Chat links without a regular Pi session file but collects deleted Project Session links",
    () =>
      Effect.gen(function* () {
        const { layer } = yield* Effect.promise(() => testLayer({}));
        yield* Effect.gen(function* () {
          yield* publish("coordinator-report", CAKE_CHAT_SESSION_ID, {
            type: "session",
            sessionId: CAKE_CHAT_SESSION_ID,
          });
          yield* publish("deleted-report", "deleted-session", {
            type: "session",
            sessionId: "deleted-session",
          });
          const stats = yield* collectGarbage();
          expect(stats.lineagesRemoved).toBe(1);
          const catalog = yield* (yield* ArtifactStorage).catalog();
          expect(catalog.lineages.map((lineage) => lineage.id)).toEqual(["coordinator-report"]);
          expect(catalog.links.map((link) => link.target)).toEqual([
            { type: "session", sessionId: CAKE_CHAT_SESSION_ID },
          ]);
        }).pipe(Effect.provide(layer));
      }),
  );
  it.effect("keeps what a widget made for as long as the widget, which can't keep itself", () =>
    Effect.gen(function* () {
      const { layer } = yield* Effect.promise(() => testLayer({ pointerIds: ["desk"] }));
      yield* Effect.gen(function* () {
        for (const [made, widget] of [
          ["notes", "desk"],
          ["orphan", "deleted-widget"],
          ["loop", "loop"],
        ] as const)
          yield* publish(made, widgetAddress(widget), {
            type: "session",
            sessionId: widgetAddress(widget),
          });
        yield* publish("desk", "author");
        yield* collectGarbage();
        const { lineages } = yield* (yield* ArtifactStorage).catalog();
        expect(lineages.map((lineage) => lineage.id).toSorted()).toEqual(["desk", "notes"]);
      }).pipe(Effect.provide(layer));
    }),
  );
  it.effect(
    "retains accepted widget captures with revision history and deletes their existing blobs only when unreachable",
    () =>
      Effect.gen(function* () {
        const { root, layer } = yield* Effect.promise(() => testLayer({ pointerIds: ["design"] }));
        yield* Effect.gen(function* () {
          const storage = yield* ArtifactStorage;
          const widget = (number: number): CakeArtifactV1 => ({
            ...snapshot("design", "author", number),
            kind: "widget",
            payload: {
              language: "react",
              source: `export default () => <main>r${number}</main>`,
              brief: "Intent",
              generationSessionId: "private",
              browser: { digest: "b".repeat(64) },
              preview: {
                mimeType: "image/png",
                data: Buffer.from(`png-r${number}`).toString("base64"),
              },
            },
          });
          const first = yield* storage.publishWithLink(
            {
              lineageId: id("design"),
              expectedLatestRevision: 0,
              snapshot: widget(1),
              workingDirectory: "/project",
            },
            {
              lineageId: id("design"),
              target: { type: "session", sessionId: "author" },
              selection: { mode: "follow-latest" },
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          );
          const second = yield* storage.publish({
            lineageId: id("design"),
            expectedLatestRevision: 1,
            snapshot: widget(2),
            workingDirectory: "/project",
          });
          yield* storage.removeTargetLinks({ type: "session", sessionId: "author" });
          expect((yield* storage.listRevisions(id("design"))).map((item) => item.snapshot)).toEqual(
            [widget(1), widget(2)],
          );
          expect((yield* collectGarbage()).lineagesRemoved).toBe(0);
          const blobPaths = [first, second].map((value) =>
            join(root, "artifacts", "blobs", `${value.metadata.digest}.json`),
          );
          for (const blob of blobPaths)
            expect(yield* Effect.promise(() => readFile(blob, "utf8"))).toContain('"preview"');
          const selection = yield* storage.collectionSnapshot();
          const collected = yield* storage.collectUnreachable({
            expectedCatalogToken: selection.token,
            survivingSessionIds: [],
            survivingFamilyIds: [],
            transcriptLineageIds: [],
          });
          expect(collected).toMatchObject({
            lineagesRemoved: 1,
            revisionsRemoved: 2,
            blobsRemoved: 2,
          });
          for (const blob of blobPaths)
            yield* Effect.promise(async () => {
              await expect(readFile(blob)).rejects.toThrow();
            });
        }).pipe(Effect.provide(layer));
      }),
  );
  it.effect(
    "retains direct, surviving-family, and transcript-pointer lineages with full history",
    () =>
      Effect.gen(function* () {
        const { layer } = yield* Effect.promise(() =>
          testLayer({
            sessionIds: ["session-1", "family-1-root"],
            pointerIds: ["pointer"],
            familyIds: ["family-1"],
          }),
        );
        yield* Effect.gen(function* () {
          const direct = yield* publish("direct", "session-1", {
            type: "session",
            sessionId: "session-1",
          });
          yield* publish("family", "child", { type: "family", familyId: "family-1" });
          yield* publish("pointer", "deleted-session");
          const storage = yield* ArtifactStorage;
          yield* storage.publish({
            lineageId: direct.lineageId,
            expectedLatestRevision: 1,
            snapshot: snapshot("direct", "session-1", 2),
            workingDirectory: "/project",
          });

          const stats = yield* collectGarbage();
          expect(stats.lineagesRemoved).toBe(0);
          expect(
            (yield* storage.listRevisions(id("direct"))).map((item) => item.metadata.revision),
          ).toEqual([1, 2]);
          expect((yield* storage.catalog()).lineages.map((lineage) => lineage.id).sort()).toEqual([
            "direct",
            "family",
            "pointer",
          ]);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "keeps a family link after one child disappears and collects it after the final family disappears",
    () =>
      Effect.gen(function* () {
        const active = yield* Effect.promise(() =>
          testLayer({ sessionIds: ["family-root"], familyIds: ["family"] }),
        );
        yield* Effect.gen(function* () {
          yield* publish("shared", "deleted-child", { type: "family", familyId: "family" });
          expect((yield* collectGarbage()).lineagesRemoved).toBe(0);
        }).pipe(Effect.provide(active.layer));

        const final = yield* Effect.promise(() => testLayer({}));
        yield* Effect.gen(function* () {
          yield* publish("shared", "deleted-child", { type: "family", familyId: "family" });
          expect((yield* collectGarbage()).lineagesRemoved).toBe(1);
        }).pipe(Effect.provide(final.layer));
      }),
  );

  it.effect("removes stale targets only after verified absence and is idempotent", () =>
    Effect.gen(function* () {
      const { layer } = yield* Effect.promise(() => testLayer({}));
      yield* Effect.gen(function* () {
        yield* publish("stale", "deleted", { type: "session", sessionId: "deleted" });
        const first = yield* collectGarbage();
        const second = yield* collectGarbage();
        expect(first).toMatchObject({ lineagesRemoved: 1, revisionsRemoved: 1, linksRemoved: 1 });
        expect(second).toMatchObject({ lineagesRemoved: 0, revisionsRemoved: 0, linksRemoved: 0 });
        expect((yield* (yield* ArtifactStorage).catalog()).lineages).toEqual([]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("fails closed when Pi pointer enumeration is uncertain", () =>
    Effect.gen(function* () {
      const { layer } = yield* Effect.promise(() => testLayer({ pointerFailure: true }));
      yield* Effect.gen(function* () {
        yield* publish("uncertain", "deleted");
        const result = yield* collectGarbage().pipe(Effect.result);
        expect(result._tag).toBe("Failure");
        expect((yield* (yield* ArtifactStorage).catalog()).lineages).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("creates the session folders of a new profile, but never one that went missing", () =>
    Effect.gen(function* () {
      const { root, layer } = yield* Effect.promise(() =>
        testLayer({ scanFilesystem: true, newProfile: true }),
      );
      yield* Effect.gen(function* () {
        expect(yield* collectGarbage()).toMatchObject({ skipped: false, lineagesRemoved: 0 });
        yield* publish("orphan", "deleted-session");
        yield* Effect.promise(() => rm(join(root, "sessions"), { recursive: true }));
        expect((yield* collectGarbage().pipe(Effect.result))._tag).toBe("Failure");
        expect((yield* (yield* ArtifactStorage).catalog()).lineages).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not collect an orphan after a previously verified root goes missing", () =>
    Effect.gen(function* () {
      const { root, layer } = yield* Effect.promise(() => testLayer({ scanFilesystem: true }));
      yield* Effect.gen(function* () {
        expect((yield* collectGarbage()).lineagesRemoved).toBe(0);
        const orphan = yield* publish("uncertain-orphan", "deleted-session");
        const storage = yield* ArtifactStorage;
        const before = yield* storage.collectionSnapshot();
        yield* Effect.promise(() => rename(join(root, "resolved"), join(root, "moved")));
        expect((yield* collectGarbage().pipe(Effect.result))._tag).toBe("Failure");
        expect(yield* storage.collectionSnapshot()).toEqual(before);
        expect(yield* storage.read(orphan.lineageId)).toEqual(orphan);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("skips stale reachability decisions after concurrent publish and link mutations", () =>
    Effect.gen(function* () {
      const { layer } = yield* Effect.promise(() => testLayer({}));
      yield* Effect.gen(function* () {
        yield* publish("race", "session-1");
        const storage = yield* ArtifactStorage;
        const beforePublish = yield* storage.collectionSnapshot();
        yield* storage.publish({
          lineageId: id("race"),
          expectedLatestRevision: 1,
          snapshot: snapshot("race", "session-1", 2),
          workingDirectory: "/project",
        });
        const afterPublish = yield* storage.collectUnreachable({
          expectedCatalogToken: beforePublish.token,
          survivingSessionIds: [],
          survivingFamilyIds: [],
          transcriptLineageIds: [],
        });
        expect(afterPublish.skipped).toBe(true);

        const beforeLink = yield* storage.collectionSnapshot();
        yield* storage.putLink({
          lineageId: id("race"),
          target: { type: "session", sessionId: "session-1" },
          selection: { mode: "follow-latest" },
          createdAt: "2026-01-01T00:00:00.000Z",
        });
        const afterLink = yield* storage.collectUnreachable({
          expectedCatalogToken: beforeLink.token,
          survivingSessionIds: [],
          survivingFamilyIds: [],
          transcriptLineageIds: [],
        });
        expect(afterLink.skipped).toBe(true);
        expect((yield* storage.catalog()).lineages).toHaveLength(1);
      }).pipe(Effect.provide(layer));
    }),
  );
});
