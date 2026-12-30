import { join } from "node:path";
import { Effect, FileSystem, Option, Schema } from "effect";
import { ApplicationState } from "../../services/storage/ApplicationState";

/** The name alone could be somebody else's cake. */
const CakePackage = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.Literal("cake"),
    exports: Schema.Struct({ "./integration-sdk": Schema.Unknown }),
  }),
);
const isCakePackage = (text: string) =>
  Option.isSome(Schema.decodeUnknownOption(CakePackage)(text));

/** The registered project that holds Cake's own source, the first one if there are several. */
export const cakeSourceProject = Effect.fn("Projects.cakeSourceProject")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { projects } = (yield* ApplicationState).snapshot();
  const [source] = yield* Effect.filter(
    projects,
    ({ path }) =>
      fs.readFileString(join(path, "package.json")).pipe(
        Effect.map(isCakePackage),
        // Most projects have none, and a folder can be gone.
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: "unbounded" },
  );
  return source?.path ?? null;
});
