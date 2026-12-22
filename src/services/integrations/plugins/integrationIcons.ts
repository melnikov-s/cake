import { Effect, Option, Schema, type FileSystem, type Path } from "effect";
import {
  IntegrationIcon,
  IntegrationIconName,
  integrationIconNames,
} from "../../../contracts/integrations/icons";
import { IntegrationPluginError } from "../../../contracts/integrations/plugins";
import { sniffIconType } from "../../filesystem/icon-image";
import { atomicWriteFile } from "../../storage/internal/atomicFile";

export const unusableIcon = `Use one of ${integrationIconNames.join(", ")}, or a PNG, JPEG, GIF or WebP image of at most 750 KB.`;

/** A Cake icon, or bytes that really are an image, relabeled with their actual type. */
export const usableIcon = (icon: IntegrationIcon): IntegrationIcon | undefined => {
  if (Schema.is(IntegrationIconName)(icon)) return icon;
  const bytes = Buffer.from(icon.data, "base64");
  const mimeType = sniffIconType(bytes);
  return mimeType && { mimeType, data: bytes.toString("base64") };
};

const document = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    // Each icon is decoded on its own, so one this version can't use affects nothing else.
    icons: Schema.Record(Schema.String, Schema.Json),
  }),
);

/** The icons the user chose, by integration ID. They live in Cake's state, not with the
 * integration, so updating, removing or turning one off keeps them. */
export const makeIconChoices = Effect.fn("IntegrationIcons.make")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  file: string,
) {
  // An unreadable file must not take integrations down. They show their own icons again.
  const saved = yield* fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(document)),
    Effect.tapError((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.void
        : Effect.logWarning(`Ignoring unreadable integration icons: ${file}`, error),
    ),
    Effect.option,
  );
  const icons = new Map(Object.entries(Option.isSome(saved) ? saved.value.icons : {}));
  return {
    get: (id: string) =>
      Option.getOrUndefined(Schema.decodeUnknownOption(IntegrationIcon)(icons.get(id))),
    set: Effect.fn("IntegrationIcons.set")(function* (id: string, icon: IntegrationIcon | null) {
      const next = new Map(icons);
      if (icon === null) next.delete(id);
      else next.set(id, icon);
      const failure = (cause: unknown) => new IntegrationPluginError({ message: String(cause) });
      const content = yield* Schema.encodeEffect(document)({
        version: 1,
        icons: Object.fromEntries(next),
      }).pipe(Effect.mapError(failure));
      yield* atomicWriteFile(fs, path, file, content, (_, cause) => failure(cause));
      if (icon === null) icons.delete(id);
      else icons.set(id, icon);
    }),
  };
});
