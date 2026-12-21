import { Effect, Schema, type FileSystem, type Path } from "effect";
import { atomicWriteFile } from "../../storage/internal/atomicFile";
import { failure } from "../plugins/loadIntegration";

const document = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), enabled: Schema.Array(Schema.String) }),
);

/** Which built-in integrations the user turned on. It lives in Cake's state, not in the app, so
 * it survives restarts and updates. IDs this version does not know are kept. */
export const makeBuiltinChoices = (fs: FileSystem.FileSystem, path: Path.Path, file: string) => ({
  read: Effect.fn("BuiltinChoices.read")(function* () {
    const content = yield* fs
      .readFileString(file)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(undefined)
            : Effect.fail(failure(error)),
        ),
      );
    if (content === undefined) return [];
    const saved = yield* Schema.decodeUnknownEffect(document)(content).pipe(
      Effect.mapError(() => failure(`Invalid built-in integration choices: ${file}`)),
    );
    return saved.enabled;
  }),
  write: Effect.fn("BuiltinChoices.write")(function* (enabled: Iterable<string>) {
    const content = yield* Schema.encodeEffect(document)({
      version: 1,
      enabled: [...enabled],
    }).pipe(Effect.mapError(failure));
    yield* atomicWriteFile(fs, path, file, content, (_, cause) => failure(cause));
  }),
});
