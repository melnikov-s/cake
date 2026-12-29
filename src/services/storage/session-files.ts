import type { Dirent } from "node:fs";
import { lstat, opendir, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Effect, Schema, Stream } from "effect";
import {
  piProjectSessionDirectory,
  piSessionDirectoryRouter,
  piSessionIdsForWorkingDirectory,
  piSessionFileMatchesWorkingDirectory,
} from "../pi/PiPaths";

const SESSION_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)_(.+)\.jsonl$/;

export interface SessionFileMetadata {
  readonly id: string;
  readonly path: string;
  readonly createdAt: string;
  readonly modifiedAt: string;
}

/** Pi's normal layout or its configured custom directory; no runtime acquisition. */
export function workingDirectorySessionPath(workingDirectory: string, root: string) {
  return piProjectSessionDirectory(workingDirectory, root).directory;
}

interface SessionRoute {
  readonly workingDirectory: string;
  readonly root: string;
  readonly direct?: boolean;
}

/** Routes many locations with one settings check for each. Like Pi's settings, a route can
 * change at any time, so make a new router for every synchronous pass. */
export function makeSessionRouter() {
  const roots = new Map<string, (workingDirectory: string) => SessionDirectory>();
  const known = new Map<string, SessionDirectory>();
  return ({ workingDirectory, root, direct }: SessionRoute): SessionDirectory => {
    if (direct) return { directory: resolve(root), shared: false };
    const key = `${root}\0${workingDirectory}`;
    const existing = known.get(key);
    if (existing) return existing;
    const route = roots.get(root) ?? piSessionDirectoryRouter(root);
    roots.set(root, route);
    const directory = route(workingDirectory);
    known.set(key, directory);
    return directory;
  };
}
type SessionDirectory = ReturnType<ReturnType<typeof piSessionDirectoryRouter>>;

export const sessionRouting = (input: SessionRoute) => makeSessionRouter()(input);

export function sessionDirectoryPath(input: {
  readonly workingDirectory: string;
  readonly root: string;
  readonly direct?: boolean;
}) {
  return sessionRouting(input).directory;
}

const identityFromFilename = (name: string) => {
  const match = SESSION_FILE_PATTERN.exec(name);
  if (!match) return undefined;
  const [, encodedCreatedAt, id] = match;
  if (!encodedCreatedAt || !id) return undefined;
  const createdAt = encodedCreatedAt.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");
  return Number.isNaN(Date.parse(createdAt)) ? undefined : { id, createdAt };
};

const metadataFromFilename = (
  directory: string,
  name: string,
  modifiedAt: Date,
): SessionFileMetadata | undefined => {
  const identity = identityFromFilename(name);
  return identity
    ? {
        ...identity,
        path: join(directory, name),
        modifiedAt: modifiedAt.toISOString(),
      }
    : undefined;
};

const METADATA_STAT_CONCURRENCY = 32;

async function* readDirectorySessionIds(directory: string): AsyncGenerator<string, void, void> {
  let entries;
  try {
    entries = await opendir(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  for await (const entry of entries) {
    if (!entry.isFile()) continue;
    const identity = identityFromFilename(entry.name);
    if (identity) yield identity.id;
  }
}

async function* readDirectoryMetadata(
  directory: string,
  excludedSessionIds: ReadonlySet<string>,
): AsyncGenerator<SessionFileMetadata, void, void> {
  let entries;
  try {
    entries = await opendir(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  let batch: string[] = [];
  const metadataBatch = async (names: readonly string[]) =>
    Promise.all(
      names.map(async (name) =>
        metadataFromFilename(directory, name, (await stat(join(directory, name))).mtime),
      ),
    );
  for await (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    // Only skip unambiguous IDs; malformed names retain their stat/error behavior.
    if (excludedSessionIds.size > 0) {
      const identity = identityFromFilename(entry.name);
      if (identity && excludedSessionIds.has(identity.id)) continue;
    }
    batch.push(entry.name);
    if (batch.length < METADATA_STAT_CONCURRENCY) continue;
    for (const metadata of await metadataBatch(batch)) if (metadata) yield metadata;
    batch = [];
  }
  for (const metadata of await metadataBatch(batch)) if (metadata) yield metadata;
}

/** Cake could not list a session directory, or tell whose sessions a shared one holds. */
export class SessionFilesError extends Schema.TaggedError<SessionFilesError>()(
  "SessionFilesError",
  { directory: Schema.optionalKey(Schema.String), message: Schema.String, cause: Schema.Defect() },
) {}

export const sessionFilesError = (directory?: string) => (cause: unknown) =>
  new SessionFilesError({
    ...(directory === undefined ? null : { directory }),
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

/** Shared directories need one SDK pass, never one synchronous lookup per filename. */
function filterWorkingDirectory<A>(
  source: Stream.Stream<A, SessionFilesError>,
  directory: string,
  cwd: string | undefined,
  sessionId: (item: A) => string,
): Stream.Stream<A, SessionFilesError> {
  if (cwd === undefined) return source;
  return Stream.unwrap(
    Effect.tryPromise({
      try: (signal) => piSessionIdsForWorkingDirectory(cwd, directory, signal),
      catch: sessionFilesError(directory),
    }).pipe(Effect.map((ids) => source.pipe(Stream.filter((item) => ids.has(sessionId(item)))))),
  );
}

/** Filename IDs; only custom shared directories require SDK transcript discovery. */
export function streamSessionFileIds(input: {
  readonly workingDirectory: string;
  readonly root: string;
  readonly direct?: boolean;
}): Stream.Stream<string, SessionFilesError> {
  const { directory, shared } = sessionRouting(input);
  return filterWorkingDirectory(
    Stream.fromAsyncIterable(readDirectorySessionIds(directory), sessionFilesError(directory)),
    directory,
    shared ? input.workingDirectory : undefined,
    (id) => id,
  );
}

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** Plain promises: thousands of small reads cost more in fibers than in the filesystem. */
async function forEachConcurrently<A>(
  items: readonly A[],
  signal: AbortSignal,
  use: (item: A, index: number) => Promise<void>,
) {
  const remaining = items.entries();
  const worker = async () => {
    for (const [index, item] of remaining) {
      signal.throwIfAborted();
      await use(item, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(32, items.length) }, worker));
}

/** Leaves out directories that their parent does not list. Most old worktrees have none.
 * Names are compared without case, like the default macOS and Windows filesystems do. A name
 * that is not ASCII may match in more ways, so it is never left out. */
async function listedDirectories(directories: ReadonlySet<string>): Promise<readonly string[]> {
  const byParent = Map.groupBy(directories, dirname);
  const present: string[] = [];
  for (const [parent, children] of byParent) {
    if (children.length === 1) {
      present.push(...children);
      continue;
    }
    let names: ReadonlySet<string>;
    try {
      names = new Set((await readdir(parent)).map((name) => name.toLowerCase()));
    } catch (error) {
      // A parent that cannot be listed says nothing about its children.
      if (!isMissing(error)) present.push(...children);
      continue;
    }
    for (const child of children) {
      const name = basename(child);
      if (/[^ -~]/.test(name) || names.has(name.toLowerCase())) present.push(child);
    }
  }
  return present;
}

/** Session IDs by directory, each with the directory version they were read at. The version is
 * checked on every call: adding, removing or renaming a file changes it. Checking is cheap, while
 * listing a thousand directories is slow whenever the OS has dropped them from its cache. */
const listedSessionIds = new Map<
  string,
  { readonly version: string; readonly ids: readonly string[] }
>();

/** A later change could carry the same timestamp as a very recent one, so the IDs of a directory
 * that changed this recently are not kept. */
const SETTLED_DIRECTORY_MS = 2_000;

async function directorySessionIds(directory: string): Promise<readonly string[]> {
  try {
    // Read before listing: a change during the listing then fails the next check.
    const { dev, ino, mtimeNs, ctimeNs, ctimeMs } = await stat(directory, { bigint: true });
    const version = `${dev}:${ino}:${mtimeNs}:${ctimeNs}`;
    const settled = Date.now() - Number(ctimeMs) > SETTLED_DIRECTORY_MS;
    const known = listedSessionIds.get(directory);
    if (known?.version === version) return known.ids;
    const ids: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const identity = entry.isFile() ? identityFromFilename(entry.name) : undefined;
      if (identity) ids.push(identity.id);
    }
    if (settled) listedSessionIds.set(directory, { version, ids });
    else listedSessionIds.delete(directory);
    return ids;
  } catch (error) {
    listedSessionIds.delete(directory);
    if (!isMissing(error)) throw error;
    return [];
  }
}

/** The session IDs of many Working Directories, in the order given, as `streamSessionFileIds`
 * finds them one at a time. It lists the session root once, then only looks at directories that
 * exist and lists those that changed since the last call. */
export async function sessionFileIdsAt(
  locations: ReadonlyArray<{ readonly workingDirectory: string; readonly root: string }>,
  signal: AbortSignal,
): Promise<ReadonlyArray<ReadonlyArray<string>>> {
  const route = makeSessionRouter();
  const routes = locations.map((location) => ({ ...location, ...route(location) }));
  const directories = new Set(routes.map((route) => route.directory));
  const pending = new Set(await listedDirectories(directories));
  for (const directory of directories)
    if (!pending.has(directory)) listedSessionIds.delete(directory);
  const idsByDirectory = new Map<string, readonly string[]>();
  await forEachConcurrently([...pending], signal, async (directory) => {
    idsByDirectory.set(directory, await directorySessionIds(directory));
  });
  const result: (readonly string[])[] = [];
  for (const { workingDirectory, directory, shared } of routes) {
    signal.throwIfAborted();
    const ids = idsByDirectory.get(directory) ?? [];
    if (!shared || ids.length === 0) {
      result.push(ids);
      continue;
    }
    const allowed = await piSessionIdsForWorkingDirectory(workingDirectory, directory, signal);
    result.push(ids.filter((id) => allowed.has(id)));
  }
  return result;
}

/** Filesystem metadata, with SDK transcript discovery only for custom shared directories. */
export function streamSessionFiles(input: {
  readonly workingDirectory: string;
  readonly root: string;
  readonly direct?: boolean;
  readonly excludedSessionIds?: ReadonlyArray<string>;
}): Stream.Stream<SessionFileMetadata, SessionFilesError> {
  const { directory, shared } = sessionRouting(input);
  return filterWorkingDirectory(
    Stream.fromAsyncIterable(
      readDirectoryMetadata(directory, new Set(input.excludedSessionIds)),
      sessionFilesError(directory),
    ),
    directory,
    shared ? input.workingDirectory : undefined,
    (item) => item.id,
  );
}

/** Resolves one exact session file by filename metadata without reading any transcript. */
export async function findSessionFileById(
  sessionId: string,
  input: {
    readonly workingDirectory: string;
    readonly root: string;
    readonly direct?: boolean;
  },
): Promise<string | undefined> {
  return findSessionFileAt(sessionId, input.workingDirectory, sessionRouting(input));
}

/** Recovery presence without title parsing. Retain catalog filename eligibility
 * and reject empty originals rather than letting Pi initialize them as new history. */
export async function hasSessionFileById(
  sessionId: string,
  input: { readonly workingDirectory: string; readonly root: string; readonly direct?: boolean },
): Promise<boolean> {
  const file = await findSessionFileById(sessionId, input);
  if (!file || !identityFromFilename(basename(file))) return false;
  const info = await stat(file);
  if (!info.isFile() || info.size === 0)
    throw new Error(`Session transcript requires a nonempty regular file: ${file}`);
  return true;
}

async function findSessionFileAt(
  sessionId: string,
  cwd: string,
  { directory, shared }: { readonly directory: string; readonly shared: boolean },
): Promise<string | undefined> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const suffix = `_${sessionId}.jsonl`;
  const matches = entries.filter((entry) => entry.isFile() && entry.name.endsWith(suffix));
  if (matches.length > 1) throw new Error(`Session ID collision detected: ${sessionId}`);
  const [match] = matches;
  if (!match) return undefined;
  const file = join(directory, match.name);
  return !shared || (await piSessionFileMatchesWorkingDirectory(cwd, sessionId, file))
    ? file
    : undefined;
}

/** A single discovery generation, not live transcript authority. No bodies, stats,
 * watchers or cross-generation cache. Namespace changes after the listing (including
 * new collisions) are visible in the next generation; metadata hits are re-statted
 * and stale failures propagate. Never pass this evidence to recovery or mutations. */
export interface SessionFileSnapshot {
  readonly directory: string;
  readonly workingDirectory: string;
  readonly shared: boolean;
  readonly find: (sessionId: string) => string | undefined;
}

/** One listing and an exact suffix index, including Pi IDs containing underscores
 * and malformed timestamp prefixes accepted by the historical exact lookup. */
export async function snapshotSessionFiles(
  input: { readonly workingDirectory: string; readonly root: string; readonly direct?: boolean },
  signal: AbortSignal,
): Promise<SessionFileSnapshot> {
  signal.throwIfAborted();
  const { directory, shared } = sessionRouting(input);
  const index = await readSessionDirectoryIndex(directory);
  // Keep collision evidence before cwd filtering, just like exact lookup.
  const allowed =
    shared && !index.empty
      ? await piSessionIdsForWorkingDirectory(input.workingDirectory, directory, signal)
      : undefined;
  signal.throwIfAborted();
  return Object.freeze({
    directory,
    shared,
    workingDirectory: resolve(input.workingDirectory),
    find: (sessionId: string) => {
      signal.throwIfAborted();
      const path = index.find(sessionId);
      return allowed && !allowed.has(sessionId) ? undefined : path;
    },
  });
}

/** A filesystem version, not a watch/TTL: an external rename or duplicate changes
 * the directory even when the ID being queried was not previously present. */
export async function sessionDirectoryVersion(directory: string): Promise<string | undefined> {
  try {
    const info = await stat(directory, { bigint: true });
    if (!info.isDirectory()) throw new Error(`Not a Pi session directory: ${directory}`);
    return `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Each file's version, or undefined for a missing one. Replacing or editing a file changes it. */
export async function fileVersions(
  paths: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyArray<string | undefined>> {
  const versions: (string | undefined)[] = [];
  await forEachConcurrently(paths, signal, async (path, index) => {
    try {
      const { dev, ino, size, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
      versions[index] = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
    } catch (error) {
      if (!isMissing(error)) throw error;
      versions[index] = undefined;
    }
  });
  return versions;
}

/** Directory membership only. Shared-directory cwd authority is checked by Pi at lookup. */
export async function readSessionDirectoryIndex(directory: string) {
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    entries = [];
  }
  const files = new Map<string, string | null>();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const path = join(directory, entry.name);
    for (
      let index = entry.name.indexOf("_");
      index !== -1;
      index = entry.name.indexOf("_", index + 1)
    ) {
      const id = entry.name.slice(index + 1, -6);
      files.set(id, files.has(id) ? null : path);
    }
  }
  return {
    empty: files.size === 0,
    size: files.size,
    find: (sessionId: string) => {
      const path = files.get(sessionId);
      if (path === null) throw new Error(`Session ID collision detected: ${sessionId}`);
      return path;
    },
  };
}

/** Request-local filename discovery: one directory listing, no per-entry scans or stats. */
export async function findSessionFilesByIds(
  sessionIds: ReadonlySet<string>,
  input: { readonly workingDirectory: string; readonly root: string; readonly direct?: boolean },
  signal: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  signal.throwIfAborted();
  const { directory, shared } = sessionRouting(input);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Map();
    throw error;
  }
  signal.throwIfAborted();
  const files = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    // Match the exact lookup's suffix semantics, including malformed timestamps
    // and IDs containing underscores. Detect collisions before cwd filtering.
    for (
      let index = entry.name.indexOf("_");
      index !== -1;
      index = entry.name.indexOf("_", index + 1)
    ) {
      const id = entry.name.slice(index + 1, -6);
      if (!sessionIds.has(id)) continue;
      if (files.has(id)) throw new Error(`Session ID collision detected: ${id}`);
      files.set(id, join(directory, entry.name));
    }
  }
  if (shared && files.size > 0) {
    const allowed = await piSessionIdsForWorkingDirectory(
      input.workingDirectory,
      directory,
      signal,
    );
    for (const id of files.keys()) if (!allowed.has(id)) files.delete(id);
  }
  signal.throwIfAborted();
  return files;
}

/** Reads metadata for one exact session file without opening its transcript body. */
export async function findSessionFileMetadataById(
  sessionId: string,
  input: {
    readonly workingDirectory: string;
    readonly root: string;
    readonly direct?: boolean;
    readonly fileSnapshot?: SessionFileSnapshot;
  },
): Promise<SessionFileMetadata | undefined> {
  const routing = sessionRouting(input);
  const snapshot = input.fileSnapshot;
  if (
    snapshot &&
    (snapshot.directory !== routing.directory ||
      snapshot.shared !== routing.shared ||
      snapshot.workingDirectory !== resolve(input.workingDirectory))
  )
    throw new Error("Session file snapshot routing mismatch");
  const path = snapshot
    ? snapshot.find(sessionId)
    : await findSessionFileAt(sessionId, input.workingDirectory, routing);
  if (!path) return undefined;
  // The generation owns filenames only. Never follow a replaced symlink or hide
  // deletion/permission failures by retrying stale evidence as a missing history.
  const info = await lstat(path);
  if (!info.isFile()) throw new Error(`Session transcript requires a regular file: ${path}`);
  return metadataFromFilename(routing.directory, basename(path), info.mtime);
}
