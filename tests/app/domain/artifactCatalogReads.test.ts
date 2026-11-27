import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { afterEach, expect } from "vitest";
import { searchGlobalLineages } from "../../../src/domain/artifacts/artifactWorkflows";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { CATALOG_VERSION } from "../../../src/services/storage/artifactStorageCodec";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const fixture = (lineageCount: number) => {
  const date = "2026-01-01T00:00:00.000Z";
  return `${JSON.stringify(
    {
      version: CATALOG_VERSION,
      data: {
        lineages: Array.from({ length: lineageCount }, (_, i) => ({
          id: `report-${i}`,
          global: i % 2 === 0,
          createdAt: date,
          latestRevision: 10,
          revisions: Array.from({ length: 10 }, (_, index) => ({
            revision: index + 1,
            digest: "a".repeat(64),
            kind: "markdown",
            title: index < 9 ? "Old revision" : `Report ${i}`,
            description: "d".repeat(96),
            publishedAt: date,
            publishedBySessionId: "publisher",
            workingDirectory: "/fixture/project",
          })),
        })),
        links: [],
        states: [],
      },
    },
    null,
    2,
  )}\n`;
};

async function measuredCatalog(lineageCount: number) {
  const root = await mkdtemp(join(tmpdir(), "cake-artifact-catalog-reads-"));
  roots.push(root);
  const path = join(root, "catalog.json");
  const original = fixture(lineageCount);
  await writeFile(path, original);
  const reads: { path: string; bytes: number }[] = [];
  let afterRead: (() => Promise<void>) | undefined;
  const measuredFileSystem = Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return {
        ...fs,
        readFileString: (path, encoding) =>
          fs.readFileString(path, encoding).pipe(
            Effect.tap((value) =>
              Effect.promise(async () => {
                reads.push({ path, bytes: Buffer.byteLength(value) });
                const hook = afterRead;
                afterRead = undefined;
                await hook?.();
              }),
            ),
          ),
      };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
  return {
    path,
    original,
    reads,
    onNextRead(hook: () => Promise<void>) {
      afterRead = hook;
    },
    layer: makeArtifactStorageLive(root).pipe(
      Layer.provide(Layer.merge(measuredFileSystem, NodePath.layer)),
    ),
  };
}

it.effect("reuses only latest catalog metadata when paging and searching 1,000 lineages", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.promise(() => measuredCatalog(1_000));
    yield* Effect.gen(function* () {
      const first = yield* searchGlobalLineages({ global: true, offset: 1, limit: 1 });
      expect(first).toMatchObject({
        offset: 1,
        limit: 1,
        total: 500,
        hasMore: true,
        items: [
          {
            id: "report-2",
            title: "Report 2",
            latestRevision: 10,
            stableRef: "cake://artifact/report-2",
          },
        ],
      });
      const coldRead = { path: fixture.path, bytes: Buffer.byteLength(fixture.original) };
      expect(coldRead.bytes).toBeGreaterThan(4_000_000);
      expect(fixture.reads).toEqual([coldRead]);
      const matches = yield* searchGlobalLineages({
        global: false,
        search: "  REPORT 999 ",
        limit: 1,
      });
      expect(matches.items.map((item) => item.id)).toEqual(["report-999"]);
      expect((yield* searchGlobalLineages({ search: "Old revision" })).total).toBe(0);
      expect(fixture.reads).toEqual([coldRead]);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.effect(
  "invalidates catalog heads on mutations and external edits and refuses corrupt replacements",
  () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => measuredCatalog(2));
      yield* Effect.gen(function* () {
        const storage = yield* ArtifactStorage;
        const [initial] = (yield* searchGlobalLineages({ global: true })).items;
        expect(initial?.title).toBe("Report 0");
        if (!initial) throw new Error("Missing initial catalog item");
        yield* storage.setArtifactGlobal(initial.id, false);
        expect((yield* searchGlobalLineages({ global: true })).items).toEqual([]);
        yield* Effect.promise(async () => {
          const text = await readFile(fixture.path, "utf8");
          await writeFile(fixture.path, text.replace("Report 0", "Edited 0"));
        });
        expect((yield* searchGlobalLineages({ search: "edited", limit: 1 })).items[0]?.id).toBe(
          "report-0",
        );
        yield* Effect.promise(async () => {
          await writeFile(`${fixture.path}.tmp`, '{"version":');
          await rename(`${fixture.path}.tmp`, fixture.path);
        });
        expect((yield* searchGlobalLineages().pipe(Effect.result))._tag).toBe("Failure");
      }).pipe(Effect.provide(fixture.layer));
    }),
);

it.effect("does not return stale heads after the authoritative catalog changes during a read", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.promise(() => measuredCatalog(1));
    fixture.onNextRead(async () => {
      await writeFile(`${fixture.path}.tmp`, fixture.original.replace("Report 0", "Latest 0"));
      await rename(`${fixture.path}.tmp`, fixture.path);
    });
    yield* Effect.gen(function* () {
      const page = yield* searchGlobalLineages({ limit: 1 });
      expect(page.items[0]?.title).toBe("Latest 0");
      expect(fixture.reads).toHaveLength(2);
      expect((yield* searchGlobalLineages()).items[0]?.title).toBe("Latest 0");
      expect(fixture.reads).toHaveLength(2);
    }).pipe(Effect.provide(fixture.layer));
  }),
);
