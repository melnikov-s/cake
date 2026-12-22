import { isAbsolute } from "node:path";
import { Effect, FileSystem, type PlatformError } from "effect";
import {
  PROJECT_ICON_FILE_MAX_BYTES,
  type ProjectIcon,
  type ProjectSettings,
} from "../../contracts/application/application-data";
import { sniffIconType } from "../../services/filesystem/icon-image";
import { expandHomePath } from "../../services/filesystem/local-path";

const describe = (error: PlatformError.PlatformError) =>
  error.reason._tag === "NotFound"
    ? "the file does not exist"
    : error.reason._tag === "PermissionDenied"
      ? "Cake does not have permission to read it"
      : error.reason.message;

/** Reads a local image so agents pass a path, never image bytes. Fails with a message naming the path. */
export const readProjectIconFile = Effect.fn("Projects.readProjectIconFile")(function* (
  iconPath: string,
) {
  const path = expandHomePath(iconPath.trim());
  const failure = (reason: string) => `Cannot use icon file ${path}: ${reason}.`;
  if (!isAbsolute(path)) return yield* Effect.fail(failure("use an absolute path or ~/ path"));
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(path).pipe(Effect.mapError((error) => failure(describe(error))));
  if (info.type !== "File") return yield* Effect.fail(failure("it is not a file"));
  if (Number(info.size) > PROJECT_ICON_FILE_MAX_BYTES)
    return yield* Effect.fail(
      failure(
        `it is ${Number(info.size).toLocaleString("en-US")} bytes; the limit is ${PROJECT_ICON_FILE_MAX_BYTES.toLocaleString("en-US")} bytes`,
      ),
    );
  const bytes = yield* fs.readFile(path).pipe(Effect.mapError((error) => failure(describe(error))));
  const mimeType = sniffIconType(bytes);
  if (!mimeType) return yield* Effect.fail(failure("it is not a PNG, JPEG, GIF or WebP image"));
  return { mimeType, data: Buffer.from(bytes).toString("base64") } satisfies ProjectIcon;
});

/** Agents see the icon's type and size, never its bytes. */
export const summarizeProjectIconSettings = ({ icon, ...settings }: ProjectSettings) =>
  icon
    ? {
        ...settings,
        icon: { mimeType: icon.mimeType, sizeBytes: Buffer.from(icon.data, "base64").length },
      }
    : settings;
