import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { atomicWriteFile } from "./internal/atomicFile";

export class DesktopChatStorageError extends Schema.TaggedError<DesktopChatStorageError>()(
  "DesktopChatStorageError",
  { operation: Schema.String, message: Schema.String },
) {}

/** The chats that this computer's own Cake window controls, so that a turn that goes on after a
 * restart gets that desktop back. Never holds browsers or remote desktops: they connect anew, and
 * Cake can't tell whether it is the same one. */
export class DesktopChatStorage extends Context.Service<
  DesktopChatStorage,
  {
    readonly load: () => Effect.Effect<readonly string[], DesktopChatStorageError>;
    readonly save: (chats: readonly string[]) => Effect.Effect<void, DesktopChatStorageError>;
  }
>()("cake/services/storage/DesktopChatStorage") {}

const StoredDocument = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: Schema.Array(Schema.String) }),
);
const failure = (operation: string) => (cause: unknown) =>
  new DesktopChatStorageError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

export const makeDesktopChatStorageLive = (stateDirectory: string) =>
  Layer.effect(
    DesktopChatStorage,
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(stateDirectory, "desktop-chats.json");
      return DesktopChatStorage.of({
        load: Effect.fn("DesktopChatStorage.load")(
          function* () {
            if (!(yield* files.exists(file))) return [];
            const document = yield* Schema.decodeUnknownEffect(StoredDocument)(
              yield* files.readFileString(file),
            );
            return document.data;
          },
          Effect.mapError(failure("load")),
        ),
        save: Effect.fn("DesktopChatStorage.save")(function* (chats) {
          const content = yield* Schema.encodeEffect(StoredDocument)({
            version: 1,
            data: chats,
          }).pipe(Effect.mapError(failure("encode")));
          yield* atomicWriteFile(files, path, file, `${content}\n`, (stage, cause) =>
            failure(stage)(cause),
          );
        }),
      });
    }),
  );
