import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { DesktopSharingError } from "../../contracts/desktop/desktop-sharing-data";
import { SignInRecord } from "../../contracts/desktop/signed-in-browsers";
import type { SignInHistory } from "../../domain/remote-access/signInHistory";
import { atomicWriteFile } from "./internal/atomicFile";

const fileName = "remote-access-sign-ins.json";
/** An update that failed goes back to an earlier Cake, which reads this too. It leaves out records
 * of a kind it doesn't know, but must understand the other two. */
const Document = Schema.Struct({
  version: Schema.Literal(1),
  newSignInsStopped: Schema.Boolean,
  records: Schema.Array(Schema.Unknown),
  signedOut: Schema.Array(Schema.Struct({ id: Schema.String, expires: Schema.Number })),
});
const decodeRecord = Schema.decodeUnknownOption(SignInRecord);
const unreadable = () =>
  new DesktopSharingError({ message: "Could not read the browser sign-in history." });

const read = Effect.fn("SignInHistory.read")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(directory, fileName);
  if (!(yield* fs.exists(target).pipe(Effect.mapError(unreadable))))
    return { newSignInsStopped: false, records: [], signedOut: [] };
  const text = yield* fs.readFileString(target).pipe(Effect.mapError(unreadable));
  const { newSignInsStopped, records, signedOut } = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Document),
  )(text).pipe(Effect.mapError(unreadable));
  return {
    newSignInsStopped,
    records: records.flatMap((record) => Option.toArray(decodeRecord(record))),
    signedOut,
  };
});

/** A file that can't be read may have said that new sign-ins are stopped, so then they are. It may
 * also have said who was signed out. */
export const loadSignInHistory = (directory: string) =>
  read(directory).pipe(
    Effect.map((history: SignInHistory) => ({ history, unreadable: false })),
    Effect.catch((error) =>
      Effect.logError(`${error.message} New sign-ins are stopped.`).pipe(
        Effect.as({
          history: { newSignInsStopped: true, records: [], signedOut: [] } satisfies SignInHistory,
          unreadable: true,
        }),
      ),
    ),
  );

export const saveSignInHistory = Effect.fn("SignInHistory.save")(function* (
  directory: string,
  history: SignInHistory,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const failed = () =>
    new DesktopSharingError({ message: "Could not save the browser sign-in history." });
  const content = yield* Schema.encodeEffect(Schema.fromJsonString(Document))({
    version: 1,
    ...history,
  }).pipe(Effect.mapError(failed));
  yield* atomicWriteFile(fs, path, path.join(directory, fileName), content, failed);
});
