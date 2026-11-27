import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Predicate, Schema } from "effect";
import type { CakePaths } from "../../config/CakePaths";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { PROJECT_CHAT_PREFIX } from "../../contracts/cake-chats/cake-chat-identity";
import { cakeChatSessionDirectory } from "../pi-durable/cake-chat-directories";
import { piProjectSessionDirectory } from "../pi/PiPaths";

/**
 * Moves every Cake- and Pi-owned record keyed by a registered Project's path to a new path.
 *
 * Project identity is the path itself: the Project Chat ID is `sha256(path)`, Pi stores
 * root-cwd transcripts in a directory encoded from the path, and dozens of stores record the
 * path or chat ID. The migration therefore runs while no backend service holds that state
 * (backend startup), from a journal written by `projects.repoint`:
 *
 * 1. plan: list every file to replace, create, move or remove (no writes);
 * 2. stage: write each replacement beside its target (`*.cake-repoint-staged`);
 * 3. apply: swap each staged file in with `rename`, keeping the original as a backup;
 * 4. commit: mark the journal committed, then delete backups and superseded originals.
 *
 * A failure, or a crash before the commit mark, rolls every applied step back from the
 * journal on the next start, so state is either fully at the old path or fully at the new one.
 */

const STAGED_SUFFIX = ".cake-repoint-staged";
const BACKUP_SUFFIX = ".cake-repoint-backup";
const JOURNAL_FILE = "project-repoint.json";
const FAILURE_FILE = "project-repoint.failed.json";

export type ProjectRepointPaths = Pick<
  CakePaths,
  | "home"
  | "state"
  | "cakeChat"
  | "piSessions"
  | "piResolvedSessions"
  | "piSubagentSessions"
  | "piReviewSessions"
  | "worktrees"
>;

const Transform = Schema.Literals(["json", "jsonl-header", "activity-sqlite"]);
type Transform = typeof Transform.Type;

const RepointOperation = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("replace"), target: Schema.String, transform: Transform }),
  Schema.Struct({
    kind: Schema.Literal("create"),
    source: Schema.String,
    target: Schema.String,
    transform: Transform,
  }),
  Schema.Struct({ kind: Schema.Literal("move"), from: Schema.String, to: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("remove"), target: Schema.String }),
]);
type RepointOperation = typeof RepointOperation.Type;

const ProjectRepointJournal = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  oldPath: Schema.String,
  newPath: Schema.String,
  requestedAt: Schema.String,
  phase: Schema.Literals(["requested", "staging", "applying", "committed"]),
  operations: Schema.optionalKey(Schema.Array(RepointOperation)),
  createdDirectories: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ProjectRepointJournal = typeof ProjectRepointJournal.Type;

const ProjectRepointFailure = Schema.Struct({
  oldPath: Schema.String,
  newPath: Schema.String,
  message: Schema.String,
  failedAt: Schema.String,
});

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const parseJournal = Schema.decodeUnknownSync(Schema.fromJsonString(ProjectRepointJournal));
const parseFailure = Schema.decodeUnknownSync(Schema.fromJsonString(ProjectRepointFailure));
/** Only the fields the migration reads; other fields pass through untouched. */
const parseWorktrees = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      records: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            worktreePath: Schema.optionalKey(Schema.String),
            checkoutPath: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
);
const parseSessionHeader = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.optionalKey(Schema.String) })),
);
const parseRegistry = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Struct({ projects: Schema.Array(Schema.Struct({ path: Schema.String })) }),
    }),
  ),
);
const parseMatchCount = Schema.decodeUnknownSync(Schema.Struct({ count: Schema.Number }));
const parseActivityRows = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      projectPath: Schema.NullOr(Schema.String),
      entry: Schema.String,
    }),
  ),
);

export type ProjectRepointOutcome =
  | { readonly status: "none" }
  | {
      readonly status: "applied" | "failed" | "rolled-back";
      readonly oldPath: string;
      readonly newPath: string;
      readonly message?: string;
    };

/** Test seam: runs before each staged write and each swap; a rejection aborts the migration. */
export interface ProjectRepointHooks {
  readonly beforeStep?: (
    step: { readonly phase: "stage" | "apply"; readonly index: number },
    operation: RepointOperation,
  ) => void | Promise<void>;
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const journalPath = (paths: ProjectRepointPaths) => join(paths.state, JOURNAL_FILE);
const failurePath = (paths: ProjectRepointPaths) => join(paths.state, FAILURE_FILE);
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const exists = async (path: string) => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
};
const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** Writes durably beside the target, then renames over it. */
async function writeDurably(target: string, content: string | Uint8Array) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  await mkdir(dirname(target), { recursive: true });
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, target);
}

async function writeJournal(paths: ProjectRepointPaths, journal: ProjectRepointJournal) {
  await writeDurably(journalPath(paths), `${JSON.stringify(journal, null, 2)}\n`);
}

export async function readProjectRepointJournal(
  paths: ProjectRepointPaths,
): Promise<ProjectRepointJournal | undefined> {
  let text: string;
  try {
    text = await readFile(journalPath(paths), "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  return parseJournal(text);
}

/** The last migration that did not apply, kept for diagnosis until the next request. */
export async function readProjectRepointFailure(paths: ProjectRepointPaths) {
  try {
    return parseFailure(await readFile(failurePath(paths), "utf8"));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Durably records one pending repoint; the next backend start applies it. */
export async function requestProjectRepoint(
  paths: ProjectRepointPaths,
  request: { readonly oldPath: string; readonly newPath: string },
) {
  const pending = await readProjectRepointJournal(paths);
  if (pending)
    throw new Error(
      `A folder change for ${pending.oldPath} → ${pending.newPath} is already waiting for Cake to restart.`,
    );
  await rm(failurePath(paths), { force: true });
  const journal: ProjectRepointJournal = {
    version: 1,
    id: randomUUID(),
    oldPath: request.oldPath,
    newPath: request.newPath,
    requestedAt: new Date().toISOString(),
    phase: "requested",
  };
  await writeJournal(paths, journal);
  return journal;
}

// ---------------------------------------------------------------------------------------------
// Rewriting

interface ProjectRepointRewriter {
  /** Rewrites one string: exact/descendant paths and embedded Project Chat digests. */
  readonly text: (value: string) => string;
  /** Renames digest-keyed relative path segments, including two-character shard directories. */
  readonly segments: (segments: ReadonlyArray<string>) => string[];
  /** Deeply rewrites JSON values and object keys; merges array values on key collision. */
  readonly value: (value: JsonValue) => JsonValue;
  /** Cheap prefilter over raw (JSON-encoded) text. */
  readonly mayChange: (text: string) => boolean;
}

function makeProjectRepointRewriter(input: {
  readonly oldPath: string;
  readonly newPath: string;
  /** Additional directory renames, e.g. Pi's encoded transcript directories. */
  readonly directories?: ReadonlyArray<readonly [string, string]>;
  /** Paths (and descendants) that keep their value, e.g. managed worktrees nested in the old path. */
  readonly preserve?: ReadonlyArray<string>;
}): ProjectRepointRewriter {
  const oldHash = digest(input.oldPath);
  const newHash = digest(input.newPath);
  const prefixes = [[input.oldPath, input.newPath] as const, ...(input.directories ?? [])].sort(
    (left, right) => right[0].length - left[0].length,
  );
  const tokens = [
    [oldHash, newHash],
    [digest(PROJECT_CHAT_PREFIX + oldHash), digest(PROJECT_CHAT_PREFIX + newHash)],
  ] as const;
  const preserve = input.preserve ?? [];
  const within = (value: string, root: string) => value === root || value.startsWith(`${root}/`);
  const segment = (value: string) => {
    let next = value;
    for (const [from, to] of tokens) if (next.includes(from)) next = next.replaceAll(from, to);
    return next;
  };
  const text = (value: string) => {
    if (preserve.some((root) => within(value, root))) return value;
    let next = value;
    for (const [from, to] of prefixes)
      if (within(next, from)) {
        next = to + next.slice(from.length);
        break;
      }
    return segment(next);
  };
  const same = (left: JsonValue, right: JsonValue) =>
    JSON.stringify(left) === JSON.stringify(right);
  const merge = (key: string, left: JsonValue, right: JsonValue) => {
    if (same(left, right)) return left;
    if (Array.isArray(left) && Array.isArray(right))
      return [...left, ...right.filter((item) => !left.some((existing) => same(existing, item)))];
    throw new Error(`Both the old and new Project paths already have state for "${key}".`);
  };
  const value = (current: JsonValue): JsonValue => {
    if (Predicate.isString(current)) return text(current);
    if (Array.isArray(current)) return current.map(value);
    if (current === null || Predicate.isNumber(current) || Predicate.isBoolean(current))
      return current;
    const result = new Map<string, JsonValue>();
    for (const [key, child] of Object.entries(current)) {
      const nextKey = text(key);
      const nextValue = value(child);
      const existing = result.get(nextKey);
      result.set(nextKey, existing === undefined ? nextValue : merge(nextKey, existing, nextValue));
    }
    return Object.fromEntries(result);
  };
  const needles = [...prefixes.map(([from]) => from), ...tokens.map(([from]) => from)].map(
    (needle) => JSON.stringify(needle).slice(1, -1),
  );
  const segments = (current: ReadonlyArray<string>) =>
    current.map((item, index) => {
      const next = current[index + 1];
      if (item.length === 2 && next)
        for (const [from, to] of tokens)
          if (from.startsWith(item) && next.startsWith(from)) return to.slice(0, 2);
      return segment(item);
    });
  return {
    text,
    segments,
    value,
    mayChange: (raw) => needles.some((needle) => raw.includes(needle)),
  };
}

const rewriteJsonText = (rewriter: ProjectRepointRewriter, text: string) => {
  const indentation = /^[[{]\s*\n(\s+)/.exec(text)?.[1]?.length ?? 0;
  const result = JSON.stringify(rewriter.value(parseJson(text)), null, indentation || undefined);
  return text.endsWith("\n") ? `${result}\n` : result;
};

/** Pi transcripts: only the session header (first line) carries the cwd/parent pointer. */
const rewriteJsonlHeader = (rewriter: ProjectRepointRewriter, content: Buffer) => {
  const end = content.indexOf(10);
  const header = content.subarray(0, end < 0 ? content.length : end).toString("utf8");
  const rest = end < 0 ? Buffer.alloc(0) : content.subarray(end);
  if (!header.trim()) return content;
  return Buffer.concat([
    Buffer.from(JSON.stringify(rewriter.value(parseJson(header))), "utf8"),
    rest,
  ]);
};

const readHeader = async (path: string) => {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const end = text.indexOf("\n");
    return end < 0 ? text : text.slice(0, end);
  } finally {
    await handle.close();
  }
};

// ---------------------------------------------------------------------------------------------
// Planning

interface Plan {
  readonly operations: RepointOperation[];
  readonly createdDirectories: string[];
  readonly rewriter: ProjectRepointRewriter;
}

async function* walkFiles(root: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* walkFiles(path);
    else if (entry.isFile()) yield path;
  }
}

const readWorktreePaths = async (file: string) => {
  try {
    const parsed = parseWorktrees(await readFile(file, "utf8"));
    return (parsed.records ?? []).flatMap((record) => [
      ...(record.worktreePath ? [record.worktreePath] : []),
      ...(record.checkoutPath ? [record.checkoutPath] : []),
    ]);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
};

const isIgnored = (path: string) =>
  path.endsWith(STAGED_SUFFIX) ||
  path.endsWith(BACKUP_SUFFIX) ||
  path.endsWith(".tmp") ||
  /\.sqlite(-wal|-shm|-journal)?$/.test(path);

async function planProjectRepoint(
  paths: ProjectRepointPaths,
  oldPath: string,
  newPath: string,
): Promise<Plan> {
  const operations: RepointOperation[] = [];
  const createdDirectories: string[] = [];
  const createdSet = new Set<string>();
  const claimed = new Set<string>();
  const ensureDirectory = async (directory: string) => {
    const missing: string[] = [];
    for (let current = directory; !createdSet.has(current); current = dirname(current)) {
      if (await exists(current)) break;
      missing.unshift(current);
      if (dirname(current) === current) break;
    }
    for (const item of missing) {
      createdSet.add(item);
      createdDirectories.push(item);
    }
  };
  const claim = async (target: string) => {
    if (claimed.has(target) || (await exists(target)))
      throw new Error(`Cake already has state at ${target}; the folder change would overwrite it.`);
    claimed.add(target);
    await ensureDirectory(dirname(target));
  };

  // Pi's transcript directories for the old working directory.
  const directories: Array<readonly [string, string]> = [];
  const sharedDirectories: string[] = [];
  for (const root of [paths.piSessions, paths.piResolvedSessions, paths.piSubagentSessions]) {
    const from = piProjectSessionDirectory(oldPath, root);
    const to = piProjectSessionDirectory(newPath, root);
    if (from.shared || to.shared) {
      if (from.directory !== to.directory)
        throw new Error(
          "The old and new folders use different custom Pi session directories; Cake cannot move transcripts between them.",
        );
      sharedDirectories.push(from.directory);
    } else directories.push([from.directory, to.directory]);
  }
  // Managed worktrees nested inside the old folder keep their own paths.
  const preserve = (await readWorktreePaths(paths.worktrees)).filter(
    (path) => path === oldPath || path.startsWith(`${oldPath}/`),
  );
  const rewriter = makeProjectRepointRewriter({ oldPath, newPath, directories, preserve });

  // The Project Chat's durable store is addressed by sha256(path); move it whole.
  const oldChat = cakeChatSessionDirectory(paths.cakeChat, PROJECT_CHAT_PREFIX + digest(oldPath));
  const newChat = cakeChatSessionDirectory(paths.cakeChat, PROJECT_CHAT_PREFIX + digest(newPath));
  if (oldChat && newChat && (await exists(oldChat))) {
    await claim(newChat);
    operations.push({ kind: "move", from: oldChat, to: newChat });
  }

  // Root-cwd transcripts: rewrite each header into the new encoded directory.
  for (const [from, to] of directories) {
    if (!(await exists(from))) continue;
    for await (const file of walkFiles(from)) {
      const target = join(to, relative(from, file));
      await claim(target);
      operations.push(
        file.endsWith(".jsonl")
          ? { kind: "create", source: file, target, transform: "jsonl-header" }
          : { kind: "move", from: file, to: target },
      );
    }
    operations.push({ kind: "remove", target: from });
  }
  // Other transcripts (e.g. managed-worktree sessions forked from a root session) point at
  // moved files through their header's parentSession.
  const moved = new Set(directories.map(([from]) => from));
  for (const root of [paths.piSessions, paths.piResolvedSessions, paths.piSubagentSessions]) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    for (const entry of entries) {
      const directory = join(root, entry.name);
      if (!entry.isDirectory() || moved.has(directory) || sharedDirectories.includes(directory))
        continue;
      for await (const file of walkFiles(directory))
        if (file.endsWith(".jsonl") && rewriter.mayChange(await readHeader(file)))
          operations.push({ kind: "replace", target: file, transform: "jsonl-header" });
    }
  }
  for (const directory of sharedDirectories) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const file = join(directory, entry.name);
      try {
        const header = parseSessionHeader(await readHeader(file));
        if (!header.cwd || resolve(header.cwd) !== oldPath) continue;
      } catch {
        continue;
      }
      operations.push({ kind: "replace", target: file, transform: "jsonl-header" });
    }
  }

  // Cake state: rewrite any JSON naming the path, chat ID or transcript directory, and rename
  // files whose names embed the path's digest (project metadata, reviews, canvases, recovery).
  const removedDirectories = new Set<string>();
  for (const root of [paths.state, paths.piReviewSessions]) {
    for await (const file of walkFiles(root)) {
      const relativePath = relative(root, file);
      if (
        isIgnored(file) ||
        file === journalPath(paths) ||
        file === failurePath(paths) ||
        relativePath.startsWith(join("artifacts", "blobs") + sep)
      )
        continue;
      const segments = relativePath.split(sep);
      const renamed = rewriter.segments(segments);
      const target = join(root, ...renamed);
      const transform: Transform | undefined = file.endsWith(".json")
        ? "json"
        : file.endsWith(".jsonl")
          ? "jsonl-header"
          : undefined;
      const changes =
        transform === "json"
          ? rewriter.mayChange(await readFile(file, "utf8"))
          : transform === "jsonl-header"
            ? rewriter.mayChange(await readHeader(file))
            : false;
      if (target === file) {
        if (changes && transform) operations.push({ kind: "replace", target: file, transform });
        continue;
      }
      await claim(target);
      if (changes && transform) {
        operations.push({ kind: "create", source: file, target, transform });
        operations.push({ kind: "remove", target: file });
      } else operations.push({ kind: "move", from: file, to: target });
      const directoryIndex = segments.findIndex(
        (segment, index) => index < segments.length - 1 && renamed[index] !== segment,
      );
      if (directoryIndex >= 0) {
        const directory = join(root, ...segments.slice(0, directoryIndex + 1));
        if (!removedDirectories.has(directory)) {
          removedDirectories.add(directory);
          operations.push({ kind: "remove", target: directory });
        }
      }
    }
  }

  // Activity history is SQLite; rewrite a vacuumed copy and swap it like any other file.
  const activity = join(paths.state, "activity.sqlite");
  if (await exists(activity)) {
    const database = new DatabaseSync(activity);
    try {
      database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      const table = database
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'activity'")
        .get();
      const row =
        table &&
        parseMatchCount(
          database
            .prepare(
              "SELECT count(*) AS count FROM activity WHERE project_path = ? OR instr(entry, ?) > 0 OR instr(entry, ?) > 0",
            )
            .get(oldPath, oldPath, digest(oldPath)),
        );
      if (row && row.count > 0)
        operations.push({ kind: "replace", target: activity, transform: "activity-sqlite" });
    } finally {
      database.close();
    }
  }
  return { operations, createdDirectories, rewriter };
}

// ---------------------------------------------------------------------------------------------
// Stage / apply / rollback / commit

const staged = (target: string) => `${target}${STAGED_SUFFIX}`;
const backup = (target: string) => `${target}${BACKUP_SUFFIX}`;

async function stageActivity(
  rewriter: ProjectRepointRewriter,
  source: string,
  target: string,
  oldPath: string,
  newPath: string,
) {
  await rm(target, { force: true });
  const database = new DatabaseSync(source);
  try {
    database.prepare("VACUUM INTO ?").run(target);
  } finally {
    database.close();
  }
  const copy = new DatabaseSync(target);
  try {
    const rows = parseActivityRows(
      copy
        .prepare(
          "SELECT id, project_path AS projectPath, entry FROM activity WHERE project_path = ? OR instr(entry, ?) > 0 OR instr(entry, ?) > 0",
        )
        .all(oldPath, oldPath, digest(oldPath)),
    );
    const update = copy.prepare("UPDATE activity SET project_path = ?, entry = ? WHERE id = ?");
    copy.exec("BEGIN IMMEDIATE");
    for (const row of rows)
      update.run(
        row.projectPath === oldPath ? newPath : row.projectPath,
        rewriteJsonText(rewriter, row.entry),
        row.id,
      );
    copy.exec("COMMIT");
    copy.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    copy.close();
  }
  const wal = `${target}-wal`;
  if ((await exists(wal)) && (await stat(wal)).size > 0)
    throw new Error("Cake could not finish rewriting activity history.");
}

async function stageOperation(
  rewriter: ProjectRepointRewriter,
  operation: RepointOperation,
  journal: ProjectRepointJournal,
) {
  if (operation.kind !== "replace" && operation.kind !== "create") return;
  const source = operation.kind === "replace" ? operation.target : operation.source;
  const target = staged(operation.target);
  try {
    if (operation.transform === "activity-sqlite")
      return await stageActivity(rewriter, source, target, journal.oldPath, journal.newPath);
    if (operation.transform === "json")
      return await writeDurably(target, rewriteJsonText(rewriter, await readFile(source, "utf8")));
    return await writeDurably(target, rewriteJsonlHeader(rewriter, await readFile(source)));
  } catch (cause) {
    throw new Error(`Could not rewrite ${source}: ${messageOf(cause)}`, { cause });
  }
}

async function applyOperation(operation: RepointOperation) {
  switch (operation.kind) {
    case "replace":
      if (operation.transform === "activity-sqlite") {
        const wal = `${operation.target}-wal`;
        if ((await exists(wal)) && (await stat(wal)).size > 0)
          throw new Error("Activity history has unsaved changes; restart Cake and try again.");
      }
      await rename(operation.target, backup(operation.target));
      await rename(staged(operation.target), operation.target);
      return;
    case "create":
      await rename(staged(operation.target), operation.target);
      return;
    case "move":
      await rename(operation.from, operation.to);
      return;
    case "remove":
      return;
  }
}

/** Idempotent: inspects disk, so it is safe after a crash at any point before commit. */
async function rollback(journal: ProjectRepointJournal) {
  const operations = journal.operations ?? [];
  for (const operation of operations.toReversed()) {
    switch (operation.kind) {
      case "replace":
        if (await exists(backup(operation.target)))
          await rename(backup(operation.target), operation.target);
        await rm(staged(operation.target), { force: true });
        break;
      case "create":
        if (await exists(staged(operation.target)))
          await rm(staged(operation.target), { force: true });
        else await rm(operation.target, { force: true });
        break;
      case "move":
        if (!(await exists(operation.from)) && (await exists(operation.to)))
          await rename(operation.to, operation.from);
        break;
      case "remove":
        break;
    }
  }
  for (const directory of (journal.createdDirectories ?? []).toReversed()) {
    try {
      await rmdir(directory);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
}

/** Idempotent cleanup after the commit mark; never touches the migrated state. */
async function finishCommit(paths: ProjectRepointPaths, journal: ProjectRepointJournal) {
  for (const operation of journal.operations ?? []) {
    if (operation.kind === "replace") await rm(backup(operation.target), { force: true });
    if (operation.kind === "remove") await rm(operation.target, { recursive: true, force: true });
  }
  await rm(journalPath(paths), { force: true });
}

async function recordFailure(
  paths: ProjectRepointPaths,
  journal: ProjectRepointJournal,
  message: string,
) {
  await writeDurably(
    failurePath(paths),
    `${JSON.stringify(
      {
        oldPath: journal.oldPath,
        newPath: journal.newPath,
        message,
        failedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  await rm(journalPath(paths), { force: true });
}

/** Re-checks the request against the now-quiescent registry before touching anything. */
async function validateRequest(paths: ProjectRepointPaths, journal: ProjectRepointJournal) {
  const info = await stat(journal.newPath).catch(() => undefined);
  if (!info?.isDirectory()) throw new Error(`${journal.newPath} is no longer a directory.`);
  const application = parseRegistry(await readFile(join(paths.state, "application.json"), "utf8"));
  const registered = new Set(application.data.projects.map((project) => project.path));
  if (!registered.has(journal.oldPath))
    throw new Error(`${journal.oldPath} is no longer a registered Project.`);
  if (registered.has(journal.newPath))
    throw new Error(`${journal.newPath} is already a registered Project.`);
}

/**
 * Applies, finishes or rolls back the pending repoint. Call only while no Cake service holds
 * Project state (backend startup); never throws for an ordinary migration failure.
 */
export async function applyPendingProjectRepoint(
  paths: ProjectRepointPaths,
  hooks: ProjectRepointHooks = {},
): Promise<ProjectRepointOutcome> {
  const journal = await readProjectRepointJournal(paths);
  if (!journal) return { status: "none" };
  const { oldPath, newPath } = journal;
  if (journal.phase === "committed") {
    await finishCommit(paths, journal);
    return { status: "applied", oldPath, newPath };
  }
  if (journal.phase !== "requested") {
    await rollback(journal);
    const message =
      "Cake stopped while changing the Project folder; everything was restored to the previous folder.";
    await recordFailure(paths, journal, message);
    return { status: "rolled-back", oldPath, newPath, message };
  }
  let plan: Plan;
  try {
    await validateRequest(paths, journal);
    plan = await planProjectRepoint(paths, oldPath, newPath);
  } catch (cause) {
    await recordFailure(paths, journal, messageOf(cause));
    return { status: "failed", oldPath, newPath, message: messageOf(cause) };
  }
  const staging: ProjectRepointJournal = {
    ...journal,
    phase: "staging",
    operations: plan.operations,
    createdDirectories: plan.createdDirectories,
  };
  try {
    await writeJournal(paths, staging);
    for (const directory of plan.createdDirectories) await mkdir(directory);
    for (const [index, operation] of plan.operations.entries()) {
      await hooks.beforeStep?.({ phase: "stage", index }, operation);
      await stageOperation(plan.rewriter, operation, staging);
    }
    await writeJournal(paths, { ...staging, phase: "applying" });
    for (const [index, operation] of plan.operations.entries()) {
      await hooks.beforeStep?.({ phase: "apply", index }, operation);
      await applyOperation(operation);
    }
  } catch (cause) {
    await rollback(staging);
    await recordFailure(paths, staging, messageOf(cause));
    return { status: "rolled-back", oldPath, newPath, message: messageOf(cause) };
  }
  await writeJournal(paths, { ...staging, phase: "committed" });
  await finishCommit(paths, staging);
  return { status: "applied", oldPath, newPath };
}
