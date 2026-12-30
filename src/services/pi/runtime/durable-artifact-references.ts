import { CURRENT_SESSION_VERSION, parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Cache, Effect, Exit, Schema } from "effect";
import { decodeArtifactPointer } from "../../../contracts/artifacts/artifact-contract";

export interface DurableArtifactReferences {
  readonly sessionIds: ReadonlyArray<string>;
  readonly lineageIds: ReadonlyArray<string>;
}

export class DurableArtifactScanError extends Schema.TaggedError<DurableArtifactScanError>()(
  "DurableArtifactScanError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

const scanError = (cause: unknown) =>
  new DurableArtifactScanError({
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

interface FileReferences {
  readonly sessionId: string;
  readonly lineageIds: ReadonlyArray<string>;
}

interface TranscriptRead {
  readonly path: string;
  readonly bytesRead: number;
}

const statPath = (path: string) => lstat(path, { bigint: true });
const fingerprint = (info: BigIntStats) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;

/** Discover the current namespace even on a cache hit. In particular, no absent
 * root, inaccessible directory, or symlink may be treated as an empty scan. */
async function discover(sessionRoots: ReadonlyArray<string>, signal: AbortSignal) {
  if (sessionRoots.length === 0) throw new Error("No Pi session roots to verify");
  const directories = new Map<string, string>();
  const files = new Map<string, string>();
  const pending = sessionRoots.map((root) => resolve(root));
  for (const directory of pending) {
    signal.throwIfAborted();
    if (directories.has(directory)) continue;
    const info = await statPath(directory);
    if (!info.isDirectory()) throw new Error(`Expected a Pi session directory: ${directory}`);
    directories.set(directory, fingerprint(info));
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink())
        throw new Error(`Cannot verify durable artifact reachability through symlink: ${path}`);
      if (entry.isDirectory()) pending.push(path);
      if (!entry.name.endsWith(".jsonl")) continue;
      const file = await statPath(path);
      if (!file.isFile()) throw new Error(`Cannot verify non-regular Pi session file: ${path}`);
      files.set(path, fingerprint(file));
    }
  }
  return { directories, files };
}

async function verifyUnchanged(
  { directories, files }: Awaited<ReturnType<typeof discover>>,
  signal: AbortSignal,
) {
  for (const entries of [files, directories]) {
    for (const [path, version] of entries) {
      signal.throwIfAborted();
      if (fingerprint(await statPath(path)) !== version)
        throw new Error(`Pi session discovery changed during artifact reachability scan: ${path}`);
    }
  }
}

async function readReferences(
  path: string,
  version: string,
  signal: AbortSignal,
  measured?: (read: TranscriptRead) => void,
): Promise<FileReferences> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytesRead = 0;
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || fingerprint(info) !== version)
      throw new Error(`Pi session changed before artifact reachability read: ${path}`);
    let sessionId: string | undefined;
    const lineageIds = new Set<string>();
    const accept = (line: string) => {
      if (!line.trim()) return;
      // Pi's parser skips malformed lines for recovery. That is not evidence
      // of absence for GC: require a parsed entry for every nonblank line.
      const [entry] = parseSessionEntries(line);
      if (!entry || typeof entry.type !== "string")
        throw new Error(`Cannot verify malformed Pi session entry: ${path}`);
      if (sessionId === undefined) {
        if (
          entry.type !== "session" ||
          typeof entry.id !== "string" ||
          entry.id.length === 0 ||
          (entry.version !== undefined &&
            (!Number.isInteger(entry.version) ||
              entry.version < 1 ||
              entry.version > CURRENT_SESSION_VERSION))
        )
          throw new Error(`Cannot verify Pi session header: ${path}`);
        sessionId = entry.id;
        return;
      }
      if (entry.type === "session") throw new Error(`Duplicate Pi session header: ${path}`);
      if (entry.type !== "custom") return;
      if (typeof entry.customType !== "string")
        throw new Error(`Cannot verify malformed Pi custom entry: ${path}`);
      if (entry.customType !== "cake.artifact/v1") return;
      const pointer = decodeArtifactPointer(entry.data);
      if (!pointer) throw new Error(`Malformed durable cake.artifact/v1 Pi entry: ${path}`);
      lineageIds.add(pointer.lineageId);
    };

    // Frame physical records without constructing a transcript, message index,
    // or search text. Use Pi's parser for records, including noncanonical key
    // order and escaping; a prefix heuristic could miss a durable reference.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "";
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) {
      bytesRead += chunk.length;
      const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) accept(line);
    }
    accept(pending + decoder.decode());
    if (sessionId === undefined) throw new Error(`Missing Pi session header: ${path}`);
    if (
      BigInt(bytesRead) !== info.size ||
      fingerprint(await file.stat({ bigint: true })) !== version
    )
      throw new Error(`Pi session changed during artifact reachability read: ${path}`);
    return { sessionId, lineageIds: [...lineageIds] };
  } finally {
    await file.close();
    measured?.({ path, bytesRead });
  }
}

/** Process-owned, disposable file projections. Cache hits save body I/O, not
 * directory discovery or identity checks. Only complete file reads are reused;
 * a changed file is read from the beginning, even when it grew. */
export const makeDurableArtifactReferenceReader = Effect.fn(
  "Pi.makeDurableArtifactReferenceReader",
)(function* (options: { readonly measured?: (read: TranscriptRead) => void } = {}) {
  const cache = yield* Cache.makeWith(
    (key: string) => {
      const separator = key.indexOf("\0");
      return Effect.tryPromise({
        try: (signal) =>
          readReferences(
            key.slice(0, separator),
            key.slice(separator + 1),
            signal,
            options.measured,
          ),
        catch: scanError,
      });
    },
    { capacity: 4_096, timeToLive: (exit) => (Exit.isSuccess(exit) ? Infinity : 0) },
  );
  return Effect.fn("Pi.loadDurableArtifactReferences")(function* (
    sessionRoots: ReadonlyArray<string>,
  ): Effect.fn.Return<DurableArtifactReferences, DurableArtifactScanError> {
    const snapshot = yield* Effect.tryPromise({
      try: (signal) => discover(sessionRoots, signal),
      catch: scanError,
    });
    const sessionIds = new Set<string>();
    const lineageIds = new Set<string>();
    for (const [path, version] of snapshot.files) {
      const references = yield* Cache.get(cache, `${path}\0${version}`);
      if (sessionIds.has(references.sessionId))
        return yield* scanError(
          `Pi Session ID collision detected while scanning artifact pointers: ${references.sessionId}`,
        );
      sessionIds.add(references.sessionId);
      for (const id of references.lineageIds) lineageIds.add(id);
    }
    yield* Effect.tryPromise({
      try: (signal) => verifyUnchanged(snapshot, signal),
      catch: scanError,
    });
    return { sessionIds: [...sessionIds], lineageIds: [...lineageIds] };
  });
});
