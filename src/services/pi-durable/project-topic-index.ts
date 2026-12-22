import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { messageReference } from "../../contracts/conversations/message-reference";

export interface TopicSource {
  sessionId: string;
  entryId: string;
}

export interface TopicOriginal extends TopicSource {
  role: "user" | "assistant";
  timestamp: string;
  /** Original Pi entry order, independent of timestamps and link/index order. */
  position: number;
  text: string;
}

export interface TopicPage {
  role: TopicOriginal["role"];
  timestamp: string;
  position: number;
  text: string;
  offset: number;
  totalChars: number;
  nextOffset: number | null;
  /** Fingerprint of the entire visible original, not just this page. */
  fingerprint: string;
}

/** The adapter must only return visible, explicitly addressable dialogue. No attachment grants. */
export interface ProjectTopicSources {
  accessible(sessionIds: readonly string[], signal: AbortSignal): Promise<readonly string[]>;
  read(
    source: TopicSource,
    offset: number,
    maxChars: number,
    signal: AbortSignal,
  ): Promise<TopicPage | undefined>;
}

/** Existing links only. The inspector must never initialize, synchronize or repair the FTS index. */
export function readIndexedTopicLinks(path: string, topicId: string, exact?: TopicSource) {
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const hasOrder = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'source_order'").get();
    const query = db.prepare(`
      SELECT s.session_id AS sessionId, s.entry_id AS entryId,
        ${hasOrder ? "o.position" : "NULL"} AS position
      FROM topic_links l JOIN sources s ON s.id = l.source_id
      ${hasOrder ? "LEFT JOIN source_order o ON o.source_id = s.id" : ""}
      WHERE l.topic_id = ? ${exact ? "AND s.session_id = ? AND s.entry_id = ?" : ""}
    `);
    return query.all(topicId, ...(exact ? [exact.sessionId, exact.entryId] : [])).flatMap((row) =>
      typeof row.sessionId === "string" && typeof row.entryId === "string"
        ? [
            {
              sessionId: row.sessionId,
              entryId: row.entryId,
              position: typeof row.position === "number" ? row.position : null,
            },
          ]
        : [],
    );
  } finally {
    db.close();
  }
}

export const topicIndexChars = 32_000;
const chunkChars = 540;
const stride = 420;
const passageFingerprint = (text: string) => createHash("sha256").update(text).digest("hex");
const stopwords = new Set(
  "a an and are as at be by did do does for from had has have how i in is it me of on or our the to use was we were what when where which who why will with would you".split(
    " ",
  ),
);

function matchExpression(query: string) {
  const tokens = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])];
  const keywords = tokens.filter((word) => !stopwords.has(word));
  // Never accept FTS syntax from callers. BM25 rewards passages matching several terms.
  return (keywords.length ? keywords : tokens)
    .slice(0, 24)
    .map((word) => `"${word}"`)
    .join(" OR ");
}

/** App-owned links and derived token postings, never a second readable transcript.
 * Keep the original identity separate from topic membership: one posting can belong to many topics. */
export function openProjectTopicIndex(path: string, rootSessionId: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sources (
        id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, entry_id TEXT NOT NULL,
        UNIQUE (session_id, entry_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS source_order (
        source_id INTEGER PRIMARY KEY REFERENCES sources(id), position INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS topic_links (
        topic_id TEXT NOT NULL REFERENCES topics(id), source_id INTEGER NOT NULL REFERENCES sources(id),
        PRIMARY KEY (topic_id, source_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS topics_by_source ON topic_links(source_id, topic_id);
      CREATE TABLE IF NOT EXISTS passages (
        id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL REFERENCES sources(id), start INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS passage_proofs (
        id INTEGER PRIMARY KEY REFERENCES passages(id), chars INTEGER NOT NULL, fingerprint TEXT NOT NULL
      ) STRICT;
      CREATE VIRTUAL TABLE IF NOT EXISTS topic_fts USING fts5(body, content='', tokenize='unicode61');
      CREATE TABLE IF NOT EXISTS progress (
        id INTEGER PRIMARY KEY CHECK (id = 1), through INTEGER NOT NULL
      ) STRICT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  const transaction = (write: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      write();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const putTopic = db.prepare("INSERT OR IGNORE INTO topics (id) VALUES (?)");
  const putSource = db.prepare(
    "INSERT INTO sources(session_id, entry_id) VALUES (?, ?) RETURNING id",
  );
  const getSource = db.prepare("SELECT id FROM sources WHERE session_id = ? AND entry_id = ?");
  const putOrder = db.prepare(`
    INSERT INTO source_order(source_id, position) VALUES (?, ?)
    ON CONFLICT(source_id) DO UPDATE SET position = excluded.position
  `);
  const putPassage = db.prepare(
    "INSERT INTO passages(source_id, start) VALUES (?, ?) RETURNING id",
  );
  const putText = db.prepare("INSERT INTO topic_fts(rowid, body) VALUES (?, ?)");
  const putProof = db.prepare(
    "INSERT INTO passage_proofs(id, chars, fingerprint) VALUES (?, ?, ?)",
  );
  const putLink = db.prepare(
    "INSERT OR IGNORE INTO topic_links(topic_id, source_id) VALUES (?, ?)",
  );
  const hasLinks = db.prepare("SELECT 1 FROM topic_links WHERE topic_id = ? LIMIT 1");
  const copyLinks = db.prepare(
    "INSERT OR IGNORE INTO topic_links(topic_id, source_id) SELECT ?, source_id FROM topic_links WHERE topic_id = ?",
  );
  const dropLinks = db.prepare("DELETE FROM topic_links WHERE topic_id = ?");
  const getThrough = db.prepare("SELECT through FROM progress WHERE id = 1");
  const putThrough = db.prepare(`
    INSERT INTO progress (id, through) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET through = max(through, excluded.through)
  `);
  const scope = `s.session_id IN (SELECT value FROM json_each(?))`;
  const resolveTopics = db.prepare(
    "SELECT topic_id FROM topic_links WHERE source_id = ? ORDER BY topic_id",
  );
  const allowedSessionIds = db.prepare(
    "SELECT DISTINCT session_id FROM sources ORDER BY session_id",
  );
  const sessionsByTopic = db.prepare(`
    SELECT DISTINCT s.session_id AS sessionId FROM topic_links l JOIN sources s ON s.id = l.source_id
    WHERE l.topic_id = ? AND ${scope} AND s.session_id > ? ORDER BY s.session_id LIMIT ?
  `);
  const unorderedExternal = db.prepare(`
    SELECT s.id, s.session_id AS sessionId, s.entry_id AS entryId
    FROM topic_links l JOIN sources s ON s.id = l.source_id LEFT JOIN source_order o ON o.source_id = s.id
    WHERE o.source_id IS NULL AND s.session_id <> ? AND l.topic_id = ? AND ${scope}
      AND (? IS NULL OR s.session_id = ?)
    ORDER BY s.id
  `);
  const history = db.prepare(`
    WITH eligible AS (
      SELECT s.id, s.session_id AS sessionId, s.entry_id AS entryId,
        coalesce(o.position, cast(s.entry_id AS INTEGER)) AS position
      FROM topic_links l JOIN sources s ON s.id = l.source_id LEFT JOIN source_order o ON o.source_id = s.id
      WHERE (o.source_id IS NOT NULL OR s.session_id = ?) AND l.topic_id = ? AND ${scope}
        AND (? IS NULL OR s.session_id = ?)
    ), anchor AS (
      SELECT sessionId, position, entryId FROM eligible WHERE id = ?
    )
    SELECT id, sessionId, entryId FROM eligible e
    WHERE ? = 0 OR EXISTS (
      SELECT 1 FROM anchor a WHERE (e.sessionId, e.position, e.entryId) > (a.sessionId, a.position, a.entryId)
    )
    ORDER BY sessionId, position, entryId LIMIT ?
  `);
  const linked = db.prepare(`
    SELECT 1 FROM topic_links l JOIN sources s ON s.id = l.source_id
    WHERE l.topic_id = ? AND s.session_id = ? AND s.entry_id = ?
  `);
  const search = db.prepare(`
    WITH ranked AS MATERIALIZED (
      SELECT s.id, s.session_id AS sessionId, s.entry_id AS entryId, p.start, proof.chars, proof.fingerprint, bm25(topic_fts) AS rank
      FROM topic_fts JOIN passages p ON p.id = topic_fts.rowid JOIN sources s ON s.id = p.source_id
        LEFT JOIN passage_proofs proof ON proof.id = p.id
      WHERE topic_fts MATCH ? AND ${scope}
        AND (? IS NULL OR EXISTS(
          SELECT 1 FROM topic_links WHERE source_id = s.id AND topic_id IN (SELECT value FROM json_each(?))
        ))
    ), best AS (
      SELECT *, row_number() OVER (PARTITION BY id ORDER BY rank, start) AS passage FROM ranked
    )
    SELECT id, sessionId, entryId, start, chars, fingerprint FROM best WHERE passage = 1
    ORDER BY rank, id DESC LIMIT ?
  `);
  const sourceId = (record: Record<string, SQLOutputValue> | undefined) => {
    if (typeof record?.id !== "number") throw new Error("Invalid topic index row ID");
    return record.id;
  };
  const addOriginal = (topicId: string, original: TopicOriginal) => {
    const { sessionId, entryId, text } = original;
    const existing = getSource.get(sessionId, entryId);
    const id = sourceId(existing ?? putSource.get(sessionId, entryId));
    putOrder.run(id, original.position);
    if (!existing) {
      const bounded = text.slice(0, topicIndexChars);
      for (let start = 0; start < bounded.length; start += stride) {
        const row = sourceId(putPassage.get(id, start));
        const passage = bounded.slice(start, start + chunkChars);
        putText.run(row, passage);
        putProof.run(row, passage.length, passageFingerprint(passage));
        if (start + chunkChars >= bounded.length) break;
      }
    }
    putLink.run(topicId, id);
  };
  const sources = (rows: Record<string, SQLOutputValue>[]) =>
    rows.flatMap((row) =>
      typeof row.id === "number" &&
      typeof row.sessionId === "string" &&
      typeof row.entryId === "string"
        ? [
            {
              id: row.id,
              sessionId: row.sessionId,
              entryId: row.entryId,
              ref: messageReference(row.sessionId, row.entryId),
            },
          ]
        : [],
    );
  return {
    close: () => db.close(),
    through() {
      const value = getThrough.get()?.through;
      return typeof value === "number" ? value : 0;
    },
    sync(
      topicIds: readonly string[],
      links: readonly { topicId: string; original: TopicOriginal }[],
      through: number,
    ) {
      transaction(() => {
        for (const id of topicIds) putTopic.run(id);
        for (const { topicId, original } of links) addOriginal(topicId, original);
        putThrough.run(through);
      });
    },
    /** An untitled topic was only a waiting place. Its links follow its messages. */
    move(from: string, to: string | undefined) {
      if (!hasLinks.get(from)) return;
      transaction(() => {
        if (to) {
          putTopic.run(to);
          copyLinks.run(to, from);
        }
        dropLinks.run(from);
      });
    },
    link(topicId: string, original: TopicOriginal) {
      transaction(() => addOriginal(topicId, original));
    },
    sessions() {
      return allowedSessionIds
        .all()
        .flatMap((row) => (typeof row.session_id === "string" ? [row.session_id] : []));
    },
    topicSessions(topicId: string, allowed: readonly string[], after: string, limit: number) {
      return sessionsByTopic
        .all(topicId, JSON.stringify(allowed), after, limit)
        .flatMap((row) => (typeof row.sessionId === "string" ? [row.sessionId] : []));
    },
    unorderedExternal(topicId: string, allowed: readonly string[], sessionId: string | null) {
      return sources(
        unorderedExternal.all(
          rootSessionId,
          topicId,
          JSON.stringify(allowed),
          sessionId,
          sessionId,
        ),
      );
    },
    recordOrder(sourceRow: number, position: number) {
      putOrder.run(sourceRow, position);
    },
    history(
      topicId: string,
      allowed: readonly string[],
      sessionId: string | null,
      after: number,
      limit: number,
    ) {
      return sources(
        history.all(
          rootSessionId,
          topicId,
          JSON.stringify(allowed),
          sessionId,
          sessionId,
          after,
          after,
          limit,
        ),
      );
    },
    linked(topicId: string, source: TopicSource) {
      return linked.get(topicId, source.sessionId, source.entryId) !== undefined;
    },
    /** `topicIds` limits matches to originals linked to at least one of them; null means any. */
    search(
      query: string,
      topicIds: readonly string[] | null,
      allowed: readonly string[],
      limit: number,
    ) {
      const expression = matchExpression(query);
      if (!expression) return [];
      const scope = topicIds && JSON.stringify(topicIds);
      return search.all(expression, JSON.stringify(allowed), scope, scope, limit).flatMap((row) => {
        const [source] = sources([row]);
        return source && typeof row.start === "number"
          ? [
              {
                ...source,
                offset: row.start,
                maxChars: typeof row.chars === "number" ? row.chars : chunkChars,
                agreesWithOriginal: (text: string) =>
                  typeof row.fingerprint !== "string" ||
                  passageFingerprint(text) === row.fingerprint,
                topicIds: resolveTopics
                  .all(source.id)
                  .flatMap((link) => (typeof link.topic_id === "string" ? [link.topic_id] : [])),
              },
            ]
          : [];
      });
    },
  };
}
