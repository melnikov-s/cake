import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  PrepareFileLocation,
  PreparedFileLocation,
} from "../../contracts/filesystem/file-location";
import { editorShows, FILE_HEAD_BYTES, playableMedia } from "./file-kinds";
import { publishLinkedFile } from "./linked-files";
import { isImagePath, maxImageBytes, readLocalImage } from "./local-image";
import { expandHomePath } from "./local-path";
import { resolveSourceTarget } from "../vscode/source-path-policy";

/** Both inputs must be canonical absolute paths. Directory equality is not a file. */
function containsFile(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return Boolean(path) && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** The nearest enclosing Git checkout root, if any. */
async function repositoryRoot(directory: string): Promise<string | undefined> {
  for (let current = directory; ; current = dirname(current)) {
    if (await lstat(join(current, ".git")).then(Boolean, () => false)) return current;
    if (dirname(current) === current) return undefined;
  }
}

/**
 * Bases for a relative path: the origin first, then its repository root, where
 * Git prints paths from. A missing path that already starts with the origin's
 * subdirectory (`app/x` from `<root>/app`) is repository-relative; `primary`
 * never joins it onto that subdirectory again.
 */
async function relativeBases(origin: string, path: string) {
  const root = await repositoryRoot(origin);
  if (!root || root === origin) return { bases: [origin], primary: origin };
  const prefix = relative(root, origin).split(sep).join("/");
  return {
    bases: [origin, root],
    primary: path.replaceAll("\\", "/").startsWith(`${prefix}/`) ? root : origin,
  };
}

/** Canonical target of the first existing candidate; a miss names every absolute path tried. */
async function resolveExistingPath(path: string, directories: ReadonlyArray<string>) {
  const candidates = [...new Set(directories.map((directory) => resolve(directory, path)))];
  for (const candidate of candidates) {
    try {
      return await realpath(candidate);
    } catch (cause) {
      const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw cause;
    }
  }
  throw new Error(
    candidates.length === 1
      ? `File not found: ${candidates[0]}`
      : `File not found. Tried:\n${candidates.join("\n")}`,
  );
}

const openForReading = (path: string) =>
  open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);

/** Up to `length` bytes from the start. */
async function readStart(handle: FileHandle, length: number, signal?: AbortSignal) {
  const bytes = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(bytes, total, length - total, total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return bytes.subarray(0, total);
}

const maxTextBytes = 2_000_000;

function decodeText(data: Buffer): string | undefined {
  if (data.length > maxTextBytes || data.includes(0) || data.toString("latin1", 0, 5) === "%PDF-")
    return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

/** Sound and video play in Cake. Their content is streamed, so any size works. */
function playable(target: string, head: Buffer, metadata: BigIntStats) {
  const media = playableMedia(target, head);
  return (
    media && {
      viewer: "media" as const,
      path: target,
      token: publishLinkedFile(target, metadata, media.mimeType),
      mediaType: media.mediaType,
      byteSize: Number(metadata.size),
    }
  );
}

/** The desktop opens it in its default app or Finder. Other devices can download it. */
const external = (target: string, metadata: BigIntStats) => ({
  viewer: "external" as const,
  path: target,
  token: publishLinkedFile(target, metadata),
  folder: metadata.isDirectory(),
  byteSize: Number(metadata.size),
});

/** A file of the editor's workspace that the editor can't show, or that Cake plays. */
async function notForEditor(target: string, signal?: AbortSignal) {
  if (isImagePath(target)) return undefined;
  const handle = await openForReading(target);
  try {
    const metadata = await handle.stat({ bigint: true });
    if (!metadata.isFile()) return undefined;
    const head = await readStart(handle, FILE_HEAD_BYTES, signal);
    return (
      playable(target, head, metadata) ??
      (editorShows(target, head) ? undefined : external(target, metadata))
    );
  } finally {
    await handle.close();
  }
}

/** The content decides, read from the same handle that the file's token is bound to. */
async function prepareOutsideEditor(
  target: string,
  signal?: AbortSignal,
): Promise<PreparedFileLocation> {
  const handle = await openForReading(target);
  try {
    const metadata = await handle.stat({ bigint: true });
    if (metadata.isDirectory()) return external(target, metadata);
    if (!metadata.isFile()) throw new Error("This is not a file or folder");
    if (isImagePath(target) && metadata.size <= maxImageBytes)
      return { viewer: "image", path: target, ...(await readLocalImage(target)) };
    const media = playable(target, await readStart(handle, FILE_HEAD_BYTES, signal), metadata);
    if (media) return media;
    const content = decodeText(await readStart(handle, maxTextBytes + 1, signal));
    signal?.throwIfAborted();
    return content === undefined
      ? external(target, metadata)
      : { viewer: "text", path: target, content };
  } finally {
    await handle.close();
  }
}

/** Classify before starting VS Code; everything it does not show opens in Cake or outside it. */
export async function prepareFileLocation(
  request: PrepareFileLocation & {
    /** Where the linking agent's commands ran, tried before the origin for relative paths. */
    readonly authorDirectories?: ReadonlyArray<string>;
  },
  signal?: AbortSignal,
): Promise<PreparedFileLocation> {
  const workspace = request.workspacePath ? await realpath(request.workspacePath) : undefined;
  if (!request.originatingDirectory) throw new Error("A file origin is required");
  const origin = await realpath(request.originatingDirectory);
  let path = expandHomePath(request.location.path.trim());
  if (path.startsWith("vscode-remote://")) path = decodeURIComponent(new URL(path).pathname);
  if (request.location.kind === "absolute-file" && !isAbsolute(path))
    throw new Error("An absolute file path is required");
  if (!path) throw new Error("A file path is required");
  const { bases, primary } = await relativeBases(origin, path);
  const target = await resolveExistingPath(path, [
    ...(request.authorDirectories ?? []),
    ...bases,
  ]).catch(async (cause: unknown) => {
    // A deleted project file still has revision content. Missing external files
    // and ordinary file navigation retain their existing error behavior.
    if (
      workspace &&
      request.location.kind === "working-directory" &&
      request.location.view === "changes"
    ) {
      const resolved = await resolveSourceTarget(primary, path);
      if (containsFile(workspace, resolved.target)) return resolved.target;
    }
    throw cause;
  });
  if (!workspace || !containsFile(workspace, target)) return prepareOutsideEditor(target, signal);
  if (request.location.view !== "changes") {
    // VS Code itself reports a file that can't be read.
    const prepared = await notForEditor(target, signal).catch(() => undefined);
    signal?.throwIfAborted();
    if (prepared) return prepared;
  }
  return {
    viewer: "vscode",
    location: {
      ...request.location,
      path: relative(workspace, target).split(sep).join("/"),
      kind: "working-directory",
    },
  };
}
