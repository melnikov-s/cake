import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { expect } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { cakeSourceProject } from "../../../src/domain/projects/cakeSourceProject";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { projectRecord } from "../renderer/fixtures/catalog-fixtures";

const find = (...paths: string[]) =>
  cakeSourceProject().pipe(
    Effect.provide(
      fakeApplicationState(
        {},
        { ...defaultApplicationState(), projects: paths.map((path) => projectRecord({ path })) },
      ),
    ),
  );

it.effect("recognizes this repository among the registered projects, and nothing else", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-source-" });
    const project = Effect.fnUntraced(function* (name: string, manifest?: string) {
      const folder = path.join(directory, name);
      yield* fs.makeDirectory(folder);
      if (manifest !== undefined)
        yield* fs.writeFileString(path.join(folder, "package.json"), manifest);
      return folder;
    });
    const others = [
      yield* project("bakery", '{"name":"cake","version":"1.0.0"}'),
      yield* project("string-exports", '{"name":"cake","exports":"./index.js"}'),
      yield* project("notes"),
      yield* project("broken", "{"),
      path.join(directory, "gone"),
    ];
    expect(yield* find(...others)).toBeNull();
    // The real manifest, so that a rename there fails here.
    expect(yield* find(...others, process.cwd())).toBe(process.cwd());
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
);
