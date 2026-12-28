import { chmodSync, existsSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { Effect, Result, Schema } from "effect";
import {
  alternateReference,
  sessionReference,
} from "../../contracts/project-sessions/session-reference";
import {
  ProjectTodo,
  projectTodoResultKeys,
  projectTodoSessionIds,
} from "../../contracts/projects/project-todos";
import type { ApplicationDecodeError } from "./ApplicationStorage";

/** Direct storage reads see the latest rename. Snapshot consumers must pin the
 * revision from their open list until ApplicationState publishes the next one. */
type ArchiveScope = string | { readonly scope: string; readonly revision: string };

export interface TodoArchive {
  readonly get: (
    scope: ArchiveScope,
    ids: readonly string[],
  ) => Effect.Effect<readonly ProjectTodo[], ApplicationDecodeError>;
  readonly bySession: (
    scope: ArchiveScope,
    sessionId: string,
  ) => Effect.Effect<readonly ProjectTodo[], ApplicationDecodeError>;
  /** The IDs that end with one of these, each 8 characters. */
  readonly idsEndingWith: (
    scope: ArchiveScope,
    suffixes: readonly string[],
  ) => Effect.Effect<readonly string[], ApplicationDecodeError>;
  readonly byTargets: (
    scope: ArchiveScope,
    keys: readonly string[],
    limit: number,
  ) => Effect.Effect<readonly ProjectTodo[], ApplicationDecodeError>;
  readonly page: (
    scope: ArchiveScope,
    query: string | undefined,
    offset: number,
    limit: number,
    includeDetails?: boolean,
  ) => Effect.Effect<{ items: readonly ProjectTodo[]; total: number }, ApplicationDecodeError>;
}

export interface TodoArchiveChanges {
  readonly scope: string;
  readonly items: readonly ProjectTodo[];
}

export const TODO_ARCHIVE_NAME = "todo-archive.sqlite";

// application.json is the commit record. Each revision names a list incarnation (not a
// reusable project path) and a generation. A SQLite commit prepares the next generation
// without invalidating the old one. Either side of a failed/interrupted save of that file
// is immediately readable, including after restart. Subsequent cleanup is gated by
// syncing the selected application.json and its directory.
const schema = `
  CREATE TABLE IF NOT EXISTS revisions (
    revision TEXT PRIMARY KEY, scope TEXT NOT NULL, list TEXT NOT NULL, generation INTEGER NOT NULL,
    position INTEGER NOT NULL, total INTEGER NOT NULL, UNIQUE (list, generation)
  );
  CREATE TABLE IF NOT EXISTS items (
    row INTEGER PRIMARY KEY, list TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
    added INTEGER NOT NULL, retired INTEGER, title TEXT NOT NULL, description TEXT NOT NULL, reason TEXT, body TEXT NOT NULL,
    UNIQUE (list, id, added)
  );
  CREATE INDEX IF NOT EXISTS archive_order ON items(list, position);
  CREATE INDEX IF NOT EXISTS archive_added ON items(list, added);
  CREATE INDEX IF NOT EXISTS archive_retired ON items(list, retired) WHERE retired IS NOT NULL;
  CREATE TABLE IF NOT EXISTS links (
    list TEXT NOT NULL, target TEXT NOT NULL, item INTEGER NOT NULL REFERENCES items(row) ON DELETE CASCADE,
    PRIMARY KEY (list, target, item)
  );
  CREATE INDEX IF NOT EXISTS archive_link_item ON links(item);`;

const decodeRevision = Schema.decodeUnknownResult(
  Schema.Struct({
    list: Schema.String,
    generation: Schema.Int,
    position: Schema.Int,
    total: Schema.Int,
  }),
);
const decodeItem = Schema.decodeUnknownResult(
  Schema.Struct({ body: Schema.fromJsonString(ProjectTodo) }),
);

function revisionOf(db: DatabaseSync, scope: string, revision: string) {
  const result = decodeRevision(
    db
      .prepare(
        "SELECT list, generation, position, total FROM revisions WHERE revision = ? AND scope = ?",
      )
      .get(revision, scope),
  );
  if (Result.isFailure(result))
    throw new Error(`Missing to-do archive revision ${revision} for ${scope}`);
  return result.success;
}

function itemOf(row: Record<string, SQLOutputValue>) {
  const result = decodeItem(row);
  if (Result.isFailure(result)) throw result.failure;
  if (result.success.body.state !== "done") throw new Error("Expected a completed archived to-do");
  return result.success.body;
}

// Canonical IDs, older 8..64-digit suffixes and collision aliases can be on either
// side of a lookup. The domain rechecks the bounded bucket with resolveSessionReference.
function sessionKeys(id: string) {
  const ref = sessionReference(id);
  const suffix = /^[0-9a-f]{8,64}$/i.test(ref) ? ref.slice(-8).toLowerCase() : ref;
  return [`owner:${suffix}`, `owner:${alternateReference(id)}`];
}

function stageList(
  db: DatabaseSync,
  change: TodoArchiveChanges,
  previous: string | undefined,
  revision: string,
) {
  const { scope, items } = change;
  const base = previous
    ? revisionOf(db, scope, previous)
    : { list: revision, generation: 0, position: 0, total: 0 };
  const { list, generation } = base;
  // Only the previous delta can be obsolete. Use indexed ranges (including cascading
  // link cleanup), never replay history or copy all rows to produce a new revision.
  if (previous) {
    db.prepare("DELETE FROM items WHERE list = ? AND added > ?").run(list, generation);
    db.prepare("UPDATE items SET retired = NULL WHERE list = ? AND retired > ?").run(
      list,
      generation,
    );
    db.prepare("DELETE FROM items WHERE list = ? AND retired <= ?").run(list, generation);
    db.prepare("DELETE FROM revisions WHERE list = ? AND generation <> ?").run(list, generation);
  }
  const next = generation + 1;
  let position = base.position;
  let total = base.total;
  const retire = db.prepare(
    "UPDATE items SET retired = ? WHERE list = ? AND id = ? AND retired IS NULL RETURNING position",
  );
  const insert = db.prepare(
    "INSERT INTO items(list, id, position, added, title, description, reason, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const link = db.prepare("INSERT OR IGNORE INTO links VALUES (?, ?, ?)");
  for (const item of items) {
    const prior = retire.get(next, list, item.id);
    if (prior) total--;
    if (item.state === "open") continue;
    total++;
    const row = insert.run(
      list,
      item.id,
      prior?.position ?? ++position,
      next,
      item.title.toLowerCase(),
      item.description.toLowerCase(),
      item.attentionReason?.toLowerCase() ?? null,
      JSON.stringify(item),
    );
    for (const key of projectTodoSessionIds(item).flatMap(sessionKeys))
      link.run(list, key, row.lastInsertRowid);
    for (const key of projectTodoResultKeys(item))
      link.run(list, `result:${key}`, row.lastInsertRowid);
  }
  db.prepare("INSERT INTO revisions VALUES (?, ?, ?, ?, ?, ?)").run(
    revision,
    scope,
    list,
    next,
    position,
    total,
  );
  if (!previous) db.prepare("INSERT INTO provisional_lists VALUES (?)").run(list);
}

// A first generation has no predecessor to identify it on retry. Only the last
// SQLite transaction can still have provisional lists. Protect every selected one
// before a subsequent archive edit OR project removal can drop its first pointer.
// A failed JSON rename leaves only unselected staging rows, never valid history,
// in the remainder. All three steps roll back together with the next batch.
function reconcileInitialLists(db: DatabaseSync, base: Revisions) {
  db.exec(`CREATE TABLE IF NOT EXISTS provisional_lists (
    list TEXT PRIMARY KEY REFERENCES revisions(revision) ON DELETE CASCADE
  )`);
  const protect = db.prepare("DELETE FROM provisional_lists WHERE list = ?");
  for (const revision of base.values()) protect.run(revision);
  db.exec(`DELETE FROM items WHERE list IN (SELECT list FROM provisional_lists);
           DELETE FROM revisions WHERE revision IN (SELECT list FROM provisional_lists);`);
}

const visible = "i.list = ? AND i.added <= ? AND (i.retired IS NULL OR i.retired > ?)";

const placeholders = (values: readonly string[]) => values.map(() => "?").join(",");

type Revisions = ReadonlyMap<string, string>;

/** The owning ApplicationStorage serializes stage/publish. Reads capture one committed
 * revision and finish synchronously, even while the JSON write is suspended. */
export function makeTodoArchive(
  database: string | DatabaseSync,
  decodeError: (cause: unknown) => ApplicationDecodeError,
) {
  let active: Revisions = new Map();

  // Keep idle history off the working set. A borrowed connection is for isolated
  // in-memory filesystems; disk connections live only for one synchronous operation.
  function withDb<A>(create: boolean, use: (db: DatabaseSync) => A) {
    if (database instanceof DatabaseSync) return use(database);
    const exists = existsSync(database);
    if (!exists && !create) throw new Error(`Missing to-do archive: ${database}`);
    const db = new DatabaseSync(database);
    try {
      if (!exists) chmodSync(database, 0o600);
      return use(db);
    } finally {
      db.close();
    }
  }

  function read<A>(
    address: ArchiveScope,
    empty: A,
    query: (db: DatabaseSync, list: string, generation: number, total: number) => A,
  ) {
    return Effect.try({
      try: () => {
        const { scope, revision } = Schema.is(Schema.String)(address)
          ? { scope: address, revision: active.get(address) }
          : address;
        if (!revision) return empty;
        return withDb(false, (db) => {
          const { list, generation, total } = revisionOf(db, scope, revision);
          return query(db, list, generation, total);
        });
      },
      catch: decodeError,
    });
  }

  function linked(scope: ArchiveScope, keys: readonly string[], limit: number) {
    if (!keys.length) return Effect.succeed([]);
    return read<readonly ProjectTodo[]>(scope, [], (db, list, generation) =>
      db
        .prepare(`
      SELECT i.body FROM links l CROSS JOIN items i ON i.row = l.item
      WHERE l.list = ? AND l.target IN (${placeholders(keys)}) AND ${visible}
      GROUP BY i.row ORDER BY i.position LIMIT ?`)
        .all(list, ...keys, list, generation, generation, limit)
        .map(itemOf),
    );
  }

  const reader: TodoArchive = {
    get: Effect.fn("TodoArchive.get")((scope: ArchiveScope, ids: readonly string[]) =>
      read<readonly ProjectTodo[]>(scope, [], (db, list, generation) =>
        db
          .prepare(`SELECT i.body FROM items i WHERE i.id IN (${placeholders(ids)}) AND ${visible}`)
          .all(...ids, list, generation, generation)
          .map(itemOf),
      ),
    ),
    bySession: Effect.fn("TodoArchive.bySession")((scope: ArchiveScope, id: string) =>
      linked(scope, sessionKeys(id), -1),
    ),
    idsEndingWith: Effect.fn("TodoArchive.idsEndingWith")(
      (scope: ArchiveScope, suffixes: readonly string[]) =>
        read<readonly string[]>(scope, [], (db, list, generation) =>
          db
            .prepare(
              `SELECT i.id FROM items i WHERE substr(i.id, -8) IN (${placeholders(suffixes)}) AND ${visible}`,
            )
            .all(...suffixes, list, generation, generation)
            .map(({ id }) => String(id)),
        ),
    ),
    byTargets: Effect.fn("TodoArchive.byTargets")(
      (scope: ArchiveScope, keys: readonly string[], limit: number) =>
        linked(
          scope,
          keys.map((key) => `result:${key}`),
          limit,
        ),
    ),
    page: Effect.fn("TodoArchive.page")(
      (
        scope: ArchiveScope,
        query: string | undefined,
        offset: number,
        limit: number,
        includeDetails?: boolean,
      ) =>
        read<{ items: readonly ProjectTodo[]; total: number }>(
          scope,
          { items: [], total: 0 },
          (db, list, generation, count) => {
            const fields = includeDetails ? ["title", "description", "reason"] : ["title"];
            const match = fields.map((field) => `instr(i.${field}, ?) > 0`).join(" OR ");
            const where = `${visible}${query ? ` AND (${match})` : ""}`;
            const params = [
              list,
              generation,
              generation,
              ...(query ? fields.map(() => query.toLowerCase()) : []),
            ];
            const total = query
              ? db.prepare(`SELECT COUNT(*) AS total FROM items i WHERE ${where}`).get(...params)
                  ?.total
              : count;
            if (!Schema.is(Schema.Int)(total)) throw new Error("Invalid archived to-do count");
            // Without an explicit order index SQLite prefers archive_added and sorts
            // every matching payload before returning even the first page.
            const items =
              limit === 0 || offset >= total
                ? []
                : db
                    .prepare(
                      `SELECT i.body FROM items i INDEXED BY archive_order WHERE ${where} ORDER BY i.position LIMIT ? OFFSET ?`,
                    )
                    .all(...params, limit, offset)
                    .map(itemOf);
            return { items, total };
          },
        ),
    ),
  };

  function verify(revisions: Revisions) {
    if (revisions.size)
      withDb(false, (db) => {
        // Verify the payload and association tables exist without fetching history.
        db.prepare("SELECT i.body, l.target FROM items i JOIN links l ON i.row = l.item LIMIT 0");
        for (const [scope, revision] of revisions) revisionOf(db, scope, revision);
      });
  }

  function plan(revisions: Revisions, changes: readonly TodoArchiveChanges[], base: Revisions) {
    const changed = new Set(changes.map((change) => change.scope));
    for (const [scope, revision] of revisions) {
      if (changed.has(scope) !== (base.get(scope) !== revision))
        throw new Error(`Inconsistent to-do archive revision for ${scope}`);
    }
    if (!changes.length && base.size === revisions.size) return;
    return () =>
      withDb(!base.size, (db) => {
        // In rollback-journal mode EXTRA also syncs the directory after journal removal.
        db.exec("PRAGMA synchronous = EXTRA; BEGIN IMMEDIATE");
        try {
          if (!base.size) db.exec(schema);
          reconcileInitialLists(db, base);
          for (const change of changes) {
            const revision = revisions.get(change.scope);
            if (!revision) throw new Error(`Missing to-do archive revision for ${change.scope}`);
            stageList(db, change, base.get(change.scope), revision);
          }
          db.exec("COMMIT");
        } catch (error) {
          if (db.isTransaction) db.exec("ROLLBACK");
          throw error;
        }
      });
  }

  return {
    reader,
    revisions: () => active,
    verify,
    plan,
    publish: (revisions: Revisions) => {
      active = revisions;
    },
  };
}
