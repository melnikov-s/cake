import { randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { Data, Effect, Option, Result, Schema, type FileSystem, type Path } from "effect";
import type { JsonValue } from "../../../contracts/serialization/json-contract";
import { countDiskWrite } from "../../diagnostics/disk-write-ledger";
import { atomicWriteFile } from "./atomicFile";
import { applyPatch, diffJson, isObject, sameJson } from "./jsonPatch";

/** Up to this size, replacing the file costs the drive about as much as a synced append. */
const WHOLE_FILE_LIMIT = 32 * 1024;
/** A small snapshot still collects this many bytes of changes before it is rewritten. */
const MIN_JOURNAL_LIMIT = 1024 * 1024;

export class JournaledDocumentError extends Data.TaggedError("JournaledDocumentError")<{
  readonly stage: "read" | "json" | "journal" | "encode" | "write" | "rename";
  readonly cause: unknown;
}> {
  override readonly message = this.cause instanceof Error ? this.cause.message : String(this.cause);
}

interface Journal {
  readonly file: string;
  /** Bytes of saved changes. */
  readonly bytes: number;
  /** Checksum over the snapshot and every change so far, so a change only fits its own history. */
  readonly chain: number;
  /** Bytes after the saved changes may be on disk. Nothing may confirm them. */
  readonly torn: boolean;
}

/** What is on disk, as this process last read or wrote it. */
interface Stored {
  readonly identity: string | undefined;
  readonly envelope: JsonValue;
  readonly version: JsonValue | undefined;
  readonly data: JsonValue | undefined;
  readonly snapshotBytes: number;
  readonly journal: Journal | undefined;
}

const failure = (stage: JournaledDocumentError["stage"]) => (cause: unknown) =>
  new JournaledDocumentError({ stage, cause });
const fail = (stage: JournaledDocumentError["stage"]) => Effect.mapError(failure(stage));

const isJournalId = Schema.is(Schema.String.check(Schema.isUUID(4)));
const parse = (text: string): JsonValue => JSON.parse(text);
const checksum = (chain: number) => chain.toString(16).padStart(8, "0");

function parses(text: string) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Each line is `<checksum> <patch>`. Only the last one can be the rest of an interrupted append. */
function replay(file: string, text: string, snapshot: string, data: JsonValue) {
  const lines = text.split("\n");
  const unfinished = lines.pop() !== "";
  let chain = crc32(snapshot);
  let bytes = 0;
  let current = data;
  for (const [index, line] of lines.entries()) {
    const patch = line.slice(9);
    const next = crc32(patch, chain);
    if (line.slice(0, 9) !== `${checksum(next)} `) {
      if (index === lines.length - 1 && !unfinished && !parses(patch))
        return { data: current, journal: { file, bytes, chain, torn: true } };
      throw new Error(`Saved change ${index + 1} of ${lines.length} is damaged`);
    }
    current = applyPatch(current, parse(patch));
    chain = next;
    bytes += Buffer.byteLength(line) + 1;
  }
  return { data: current, journal: { file, bytes, chain, torn: unfinished } };
}

/**
 * One JSON document that costs only its changes to update.
 *
 * The document is a snapshot, `{ version, data }`. Once it is large, the snapshot also names a
 * journal, `<name>.<journal>.journal`, and each update appends one checksummed line to that instead
 * of replacing the snapshot. When the journal has grown as large as its snapshot, both are replaced.
 *
 * - An append is synced before it counts as saved. A line that a crash cut off is dropped; damage
 *   anywhere else, or a missing journal, is an error and never a silent return to older data.
 * - A new snapshot names a new journal, so an old change can never be applied to it. The old journal
 *   is deleted only once the new snapshot is confirmed on disk.
 * - A change whose save failed is removed, and the removal synced, before anything else is saved or
 *   confirmed.
 * - If the files are not as this process left them, the next write replaces the snapshot.
 * - A snapshot with a journal has its own version, so that a build without journals refuses it. A
 *   snapshot without one stays readable for that build.
 *
 * The owner serializes all calls, and no other process may write the document.
 */
export const makeJournaledDocument = (options: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly documentPath: string;
  readonly version: number;
  /** Absent for isolated in-memory filesystems, which cannot sync. */
  readonly journal?: {
    /** The version of a snapshot with a journal. Its data is that of `version`. */
    readonly version: number;
    /** False while a build that cannot read a journal may have to take over. */
    readonly mayStart: () => boolean;
  };
}) => {
  const { fileSystem, path, documentPath, version } = options;
  const journaled = options.journal !== undefined;
  // Node cannot open Windows directory handles with the flags needed for fsync, so there a new
  // journal and the rename that names it cannot be confirmed.
  const syncsDirectories = journaled && process.platform !== "win32";
  const directory = path.dirname(documentPath);
  const name = path.basename(documentPath, ".json");
  const journalFile = (id: string) => path.join(directory, `${name}.${id}.journal`);
  let stored: Stored | undefined;

  const syncFile = (target: string, flag: "r" | "r+") =>
    Effect.scoped(Effect.flatMap(fileSystem.open(target, { flag }), (handle) => handle.sync));
  const syncDirectory = () => (syncsDirectories ? syncFile(directory, "r") : Effect.void);

  const stamp = Effect.fnUntraced(function* (file: string) {
    const info = yield* fileSystem.stat(file).pipe(Effect.option);
    if (Option.isNone(info)) return undefined;
    const { ino, size, mtime } = info.value;
    return [Option.getOrUndefined(ino), size, Option.getOrUndefined(mtime)?.getTime()].join(":");
  });
  /** Nothing when a file cannot be examined, which then never counts as unchanged. */
  const combine = (...stamps: readonly (string | undefined)[]) =>
    stamps.includes(undefined) ? undefined : stamps.join("|");
  const identify = Effect.fnUntraced(function* (journal: string | undefined) {
    const document = yield* stamp(documentPath);
    return journal ? combine(document, yield* stamp(journal)) : document;
  });
  /** The last known state, if nothing else changed the files since. */
  const unchanged = Effect.fnUntraced(function* () {
    if (!stored?.identity) return undefined;
    return (yield* identify(stored.journal?.file)) === stored.identity ? stored : undefined;
  });

  /** The parsed document with every saved change, or nothing when there is none. It is the same
   * object until the document changes. */
  const read = Effect.fn("JournaledDocument.read")(function* () {
    if (!(yield* fileSystem.exists(documentPath).pipe(fail("read")))) {
      stored = undefined;
      return undefined;
    }
    const known = yield* unchanged();
    if (known) return known.envelope;
    stored = undefined;
    // Taken before reading, so that a replacement in between is noticed by the next read.
    let identity = yield* stamp(documentPath);
    const text = yield* fileSystem.readFileString(documentPath).pipe(fail("read"));
    const envelope = yield* Effect.try({ try: () => parse(text), catch: failure("json") });
    const header = isObject(envelope) ? envelope : {};
    let result: Omit<Stored, "identity"> = {
      envelope,
      version: header.version,
      data: header.data,
      snapshotBytes: Buffer.byteLength(text),
      journal: undefined,
    };
    if (header.journal !== undefined) {
      const id = header.journal;
      const { version: savedVersion = null, data = null } = header;
      if (!isJournalId(id))
        return yield* failure("journal")(`Invalid journal name in ${path.basename(documentPath)}`);
      const file = journalFile(id);
      identity = combine(identity, yield* stamp(file));
      const changes = yield* fileSystem.readFileString(file).pipe(fail("journal"));
      const replayed = yield* Effect.try({
        try: () => replay(file, changes, text, data),
        catch: failure("journal"),
      });
      if (replayed.journal.torn)
        yield* Effect.logWarning("Dropped an unfinished change at the end of a journal", {
          document: name,
          bytes: Buffer.byteLength(changes) - replayed.journal.bytes,
        });
      result = {
        ...result,
        ...replayed,
        envelope: { version: savedVersion, data: replayed.data },
      };
    }
    stored = { ...result, identity };
    return result.envelope;
  });

  /** Runs right after the rename, so it must not fail. */
  const retireJournals = Effect.fnUntraced(
    function* (current: string | undefined) {
      const files = yield* fileSystem.readDirectory(directory);
      yield* Effect.forEach(
        files.filter(
          (file) =>
            file.startsWith(`${name}.`) &&
            file.endsWith(".journal") &&
            isJournalId(file.slice(name.length + 1, -".journal".length)) &&
            path.join(directory, file) !== current,
        ),
        (file) => fileSystem.remove(path.join(directory, file), { force: true }),
        { discard: true },
      );
    },
    (effect) => Effect.ignore(effect),
  );

  /** Both the empty journal and its directory entry must be on disk before a snapshot names it. */
  const createJournal = Effect.fnUntraced(function* (file: string) {
    yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* fileSystem.writeFileString(file, "", { mode: 0o600, flag: "wx" });
    yield* syncFile(file, "r+");
    yield* syncDirectory();
  });

  const replaceSnapshot = Effect.fnUntraced(function* (
    data: JsonValue,
    write: { readonly sync: boolean; readonly onCommitted: () => Effect.Effect<void> },
  ) {
    const body = yield* Effect.try({ try: () => JSON.stringify(data), catch: failure("encode") });
    // The build that wrote an existing journal can read the next one too.
    const mayJournal =
      syncsDirectories && (stored?.journal !== undefined || options.journal?.mayStart());
    if (!mayJournal || Buffer.byteLength(body) <= WHOLE_FILE_LIMIT)
      return yield* commitSnapshot(body, undefined, write);
    const id = randomUUID();
    let used = false;
    yield* createJournal(journalFile(id)).pipe(
      Effect.as(id),
      // Some filesystems cannot sync a directory. Replacing the whole file still works there.
      Effect.catch((cause) =>
        Effect.logWarning(
          `${name} is saved as a whole: its journal could not be made`,
          cause.message,
        ).pipe(Effect.as(undefined)),
      ),
      Effect.flatMap((journal) =>
        commitSnapshot(body, journal, {
          ...write,
          onCommitted: () => {
            used = journal === id;
            return write.onCommitted();
          },
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() =>
          used
            ? Effect.void
            : fileSystem.remove(journalFile(id), { force: true }).pipe(Effect.ignore),
        ),
      ),
    );
  });

  const commitSnapshot = Effect.fnUntraced(function* (
    body: string,
    id: string | undefined,
    write: { readonly sync: boolean; readonly onCommitted: () => Effect.Effect<void> },
  ) {
    const savedVersion = id ? options.journal?.version : version;
    const content = `{"version":${savedVersion},${id ? `"journal":"${id}",` : ""}"data":${body}}\n`;
    const file = id && journalFile(id);
    // A journal may only be deleted once the snapshot that replaces it cannot be lost.
    const sync = write.sync || id !== undefined || (journaled && stored?.journal !== undefined);
    yield* atomicWriteFile(
      fileSystem,
      path,
      documentPath,
      content,
      (stage, cause) => new JournaledDocumentError({ stage, cause }),
      {
        sync,
        onCommitted: Effect.fnUntraced(function* () {
          const saved = parse(body);
          stored = {
            identity: yield* identify(file),
            envelope: { version, data: saved },
            version: savedVersion,
            data: saved,
            snapshotBytes: Buffer.byteLength(content),
            journal: file ? { file, bytes: 0, chain: crc32(content), torn: false } : undefined,
          };
          yield* write.onCommitted();
          // The rename already happened. A failure here would put the owner on the wrong side of it.
          // Where it cannot be confirmed, the replaced journal stays.
          if (sync && syncsDirectories)
            yield* syncDirectory().pipe(
              Effect.andThen(retireJournals(file)),
              Effect.catch((cause) =>
                Effect.logWarning(
                  `${name} was saved but its directory could not be synced; durability unconfirmed`,
                  cause.message,
                ),
              ),
            );
        }),
      },
    );
  });

  /** Removes what a failed save left behind the saved changes. Until the removal is synced too, a
   * crash could bring the failed change back. */
  const repair = Effect.fnUntraced(function* (current: Stored, journal: Journal) {
    const repaired = yield* fileSystem
      .truncate(journal.file, journal.bytes)
      .pipe(Effect.andThen(syncFile(journal.file, "r+")), Effect.result);
    stored = {
      ...current,
      identity: yield* identify(journal.file),
      journal: { ...journal, torn: Result.isFailure(repaired) },
    };
    return yield* Effect.fromResult(repaired);
  }, Effect.uninterruptible);

  const append = Effect.fnUntraced(function* (
    current: Stored,
    journal: Journal,
    line: { readonly text: string; readonly chain: number; readonly data: JsonValue },
    onCommitted: () => Effect.Effect<void>,
  ) {
    if (journal.torn) yield* repair(current, journal).pipe(fail("write"));
    yield* Effect.scoped(
      Effect.flatMap(fileSystem.open(journal.file, { flag: "a" }), (handle) =>
        handle.writeAll(Buffer.from(line.text)).pipe(
          Effect.tap(() => Effect.sync(() => countDiskWrite(journal.file, line.text))),
          Effect.andThen(handle.sync),
        ),
      ),
    ).pipe(
      // The caller is told that nothing was saved, so nothing of it may be found after a restart.
      Effect.tapError(() => repair(current, journal).pipe(Effect.ignore)),
      fail("write"),
    );
    stored = {
      ...current,
      identity: yield* identify(journal.file),
      envelope: { version, data: line.data },
      data: line.data,
      journal: {
        file: journal.file,
        bytes: journal.bytes + Buffer.byteLength(line.text),
        chain: line.chain,
        torn: false,
      },
    };
    yield* onCommitted();
  }, Effect.uninterruptible);

  /** Saves the document. `onCommitted` runs once the change is visible to a later read, and not at
   * all when there was nothing to write. */
  const write = Effect.fn("JournaledDocument.write")(function* <A>(
    encoded: A,
    {
      sync = false,
      onCommitted = () => Effect.void,
    }: {
      /** Also sync a document that is too small for a journal. */
      readonly sync?: boolean;
      readonly onCommitted?: () => Effect.Effect<void>;
    } = {},
  ) {
    // SAFETY: owners pass what their Schema encoded for JSON. Members that are undefined are skipped.
    const data = encoded as JsonValue;
    const current = yield* unchanged();
    if (current && current.version === (current.journal ? options.journal?.version : version)) {
      const patch = yield* Effect.try({
        try: () => diffJson(current.data, data),
        catch: failure("encode"),
      });
      if (!patch) return;
      const { journal } = current;
      if (journal) {
        const line = yield* Effect.try({
          try: () => {
            const body = JSON.stringify(patch);
            const chain = crc32(body, journal.chain);
            const text = `${checksum(chain)} ${body}\n`;
            const limit = Math.max(MIN_JOURNAL_LIMIT, current.snapshotBytes);
            const fits = journal.bytes + Buffer.byteLength(text) <= limit;
            // Read the change back as a restart would, before anything depends on it.
            return { text, chain, fits, data: applyPatch(current.data, parse(body)) };
          },
          catch: failure("encode"),
        });
        const correct = sameJson(line.data, data);
        if (line.fits && correct) return yield* append(current, journal, line, onCommitted);
        if (!correct)
          yield* Effect.logWarning(
            "A change could not be expressed as a patch; saving it in full",
            {
              document: name,
            },
          );
      }
    }
    yield* replaceSnapshot(data, { sync, onCommitted });
  });

  /** Confirms that what was saved has reached the disk, and nothing else. */
  const sync = Effect.fn("JournaledDocument.sync")(function* () {
    if (!journaled) return;
    if (stored?.journal?.torn) yield* repair(stored, stored.journal).pipe(fail("write"));
    yield* syncFile(documentPath, "r+").pipe(
      Effect.andThen(stored?.journal ? syncFile(stored.journal.file, "r+") : Effect.void),
      Effect.andThen(syncDirectory()),
      fail("write"),
    );
  });

  return { read, write, sync };
};
