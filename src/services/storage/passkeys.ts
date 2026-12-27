import { Effect, FileSystem, Path, Schema } from "effect";
import { PasskeyError } from "../../contracts/desktop/passkeys";
import type { StoredPasskey } from "../../domain/remote-access/passkeys";
import { atomicWriteFile } from "./internal/atomicFile";

const fileName = "remote-access-passkeys.json";
const unreadableName = "remote-access-passkeys.unreadable.json";
const base64url = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/));
/** An update that failed goes back to an earlier Cake, which reads this too. */
const Document = Schema.Struct({
  version: Schema.Literal(1),
  passkeys: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      name: Schema.NonEmptyString,
      origin: Schema.NonEmptyString,
      credentialId: base64url,
      publicKey: base64url,
      counter: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      synced: Schema.Boolean,
      addedAt: Schema.Number,
      lastUsedAt: Schema.optionalKey(Schema.Number),
    }),
  ),
});
const unreadable = () => new PasskeyError({ message: "Could not read the saved passkeys." });
const unsaved = () => new PasskeyError({ message: "Could not save the passkeys." });

/** Fails when there is a file that can't be read. Its passkeys must not count as none saved. */
export const loadPasskeys = Effect.fn("Passkeys.load")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(directory, fileName);
  if (!(yield* fs.exists(target).pipe(Effect.mapError(unreadable)))) return [];
  const text = yield* fs.readFileString(target).pipe(Effect.mapError(unreadable));
  const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Document))(text).pipe(
    Effect.mapError(unreadable),
  );
  return document.passkeys;
});

export const savePasskeys = Effect.fn("Passkeys.save")(function* (
  directory: string,
  passkeys: ReadonlyArray<StoredPasskey>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const content = yield* Schema.encodeEffect(Schema.fromJsonString(Document))({
    version: 1,
    passkeys,
  }).pipe(Effect.mapError(unsaved));
  // A removed passkey must not come back after a power failure.
  yield* atomicWriteFile(fs, path, path.join(directory, fileName), content, unsaved, {
    sync: true,
  });
});

/** Keeps an unreadable file beside the new one: a later Cake may have written it. */
export const setAsideUnreadablePasskeys = Effect.fn("Passkeys.setAside")(function* (
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .rename(path.join(directory, fileName), path.join(directory, unreadableName))
    .pipe(Effect.mapError(unsaved));
});
