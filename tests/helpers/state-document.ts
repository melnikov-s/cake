import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, FileSystem, Layer, Path } from "effect";
import { makeJournaledDocument } from "../../src/services/storage/internal/journaledDocument";

/**
 * What Cake last saved in `application.json` or `session-families.json`, also while it runs. A large
 * document keeps its latest changes in a journal, so parsing the file itself would return old data.
 */
export const readStateDocument = (file: string): Promise<ReturnType<typeof JSON.parse>> =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* makeJournaledDocument({
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        documentPath: file,
        version: 0,
      }).read();
    }).pipe(
      // Cake may replace the snapshot and its journal between reading the one and the other.
      Effect.retry({ times: 5 }),
      Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
    ),
  );
