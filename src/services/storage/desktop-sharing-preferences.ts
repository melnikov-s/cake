import { createHash } from "node:crypto";
import { Effect, FileSystem, Path, Schema } from "effect";
import {
  defaultDesktopSharingPreferences,
  DesktopSharingError,
  DesktopSharingPreferences,
} from "../../contracts/desktop/desktop-sharing-data";
import { requiresSignIn } from "../../contracts/desktop/sign-in-protection";
import { atomicWriteFile } from "./internal/atomicFile";

const fileName = "desktop-sharing.json";
const marker = "desktop-sharing-online";
// Bind the opt-in to the exact settings that were approved. A missing auth field,
// an older writer or a leftover marker must never authorize different access.
const fingerprint = (id: string, preferences: DesktopSharingPreferences) =>
  createHash("sha256")
    .update(JSON.stringify([id, requiresSignIn(preferences), preferences]))
    .digest("hex");
const Document = Schema.Struct({
  version: Schema.Literal(1),
  preferences: DesktopSharingPreferences,
  fingerprint: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const storageError = (cause: { readonly message: string }) =>
  new DesktopSharingError({
    message: `Could not read browser sharing preferences: ${cause.message}`,
  });

/** Only a successful listen commits the matching marker. No sessions go to disk. */
export const loadDesktopSharingPreferences = Effect.fn("DesktopSharingPreferences.load")(function* (
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(directory, fileName);
  if (!(yield* fs.exists(target).pipe(Effect.mapError(storageError))))
    return {
      preferences: defaultDesktopSharingPreferences(),
      onlineId: undefined,
      legacy: false,
      changed: false,
    };
  const text = yield* fs.readFileString(target).pipe(Effect.mapError(storageError));
  const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Document))(text).pipe(
    Effect.mapError(storageError),
  );
  const { preferences } = document;
  const file = path.join(directory, marker);
  const id =
    document.fingerprint && (yield* fs.exists(file).pipe(Effect.mapError(storageError)))
      ? yield* fs.readFileString(file).pipe(Effect.mapError(storageError))
      : undefined;
  const changed = id !== undefined && fingerprint(id, preferences) !== document.fingerprint;
  return {
    preferences,
    legacy: document.fingerprint === undefined,
    changed,
    onlineId: changed ? undefined : id,
  };
});

export const saveDesktopSharingPreferences = Effect.fn("DesktopSharingPreferences.save")(function* (
  directory: string,
  input: DesktopSharingPreferences,
  onlineId?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preferences = yield* Schema.decodeUnknownEffect(DesktopSharingPreferences)(input).pipe(
    Effect.mapError((cause) => new DesktopSharingError({ message: cause.message })),
  );
  const content = yield* Schema.encodeEffect(Schema.fromJsonString(Document))({
    version: 1,
    preferences,
    fingerprint: onlineId ? fingerprint(onlineId, preferences) : null,
  }).pipe(Effect.mapError((cause) => new DesktopSharingError({ message: cause.message })));
  yield* atomicWriteFile(
    fs,
    path,
    path.join(directory, fileName),
    content,
    (stage) =>
      new DesktopSharingError({
        message: `Could not save browser sharing preferences (${stage}).`,
      }),
  );
  return preferences;
});

// Going offline only needs an unlink, even if there's no space to rewrite settings.
export const setDesktopSharingOnline = Effect.fn("DesktopSharingPreferences.setOnline")(function* (
  directory: string,
  id?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(directory, marker);
  if (!id)
    return yield* fs.remove(file, { force: true }).pipe(
      Effect.mapError(
        () =>
          new DesktopSharingError({
            message: "Sharing stopped, but Cake could not save Go offline. It may restart online.",
          }),
      ),
    );
  yield* atomicWriteFile(
    fs,
    path,
    file,
    id,
    () => new DesktopSharingError({ message: "Could not save Go online." }),
  );
});
