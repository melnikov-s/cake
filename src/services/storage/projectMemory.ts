import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import type {
  AgentMessageSave,
  ChatMessage,
  ChatSubjectTarget,
} from "../../contracts/cake-chats/chat-memory";
import {
  messageReference,
  parseSessionLink,
} from "../../contracts/conversations/message-reference";
import type { ChatScope } from "./ChatMemoryStorage";

const SessionHealth = Schema.Struct({
  chatId: Schema.String,
  sessionId: Schema.String,
  integration: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["unknown", "gap", "verified"]),
  checkpoint: Schema.String,
  fingerprint: Schema.String,
});
export interface SessionHealth extends Schema.Schema.Type<typeof SessionHealth> {}
export interface SessionCapture extends Pick<
  SessionHealth,
  "sessionId" | "chatId" | "integration" | "title"
> {
  readonly parentSessionId?: string;
  readonly sideChatId?: string;
  readonly subject?: ChatSubjectTarget;
  readonly todoIds?: readonly string[];
  readonly health?: Pick<SessionHealth, "status" | "checkpoint" | "fingerprint">;
  readonly messages: readonly (Pick<
    ChatMessage,
    "role" | "text" | "original" | "createdAt" | "turnId" | "interim"
  > & { readonly messageId: string })[];
  readonly agents?: readonly Omit<AgentMessageSave, "chatId" | "sourceSessionId" | "otherwise">[];
}

// Both kinds of message reference sources. Only permanent chats use sources for runtime
// configuration. A project source has an immutable owner and starts at its originating subject.
export const projectMemorySchema = `
CREATE TABLE IF NOT EXISTS project_sources(
 session_id TEXT PRIMARY KEY REFERENCES sources(session_id),project TEXT NOT NULL,title TEXT NOT NULL,
 origin TEXT NOT NULL,erased_through INTEGER NOT NULL DEFAULT -1,status TEXT NOT NULL DEFAULT 'unknown',checkpoint TEXT NOT NULL DEFAULT '',fingerprint TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS project_sessions ON project_sources(project);
CREATE INDEX IF NOT EXISTS origins ON project_sources(origin);
CREATE TABLE IF NOT EXISTS record_links(record TEXT NOT NULL,subject_id TEXT NOT NULL REFERENCES subjects(id),PRIMARY KEY(record,subject_id)) STRICT;
CREATE INDEX IF NOT EXISTS links_by_subject ON record_links(subject_id);
CREATE TABLE IF NOT EXISTS retired_todos(id TEXT PRIMARY KEY,replacement TEXT) STRICT;
CREATE TABLE IF NOT EXISTS retired_sources(project TEXT NOT NULL,session_id TEXT NOT NULL,todo_id TEXT NOT NULL,retired_at INTEGER NOT NULL,PRIMARY KEY(project,session_id)) STRICT;
CREATE TABLE IF NOT EXISTS erased_records(kind TEXT NOT NULL,chat_id TEXT NOT NULL,key TEXT NOT NULL,id INTEGER NOT NULL,PRIMARY KEY(kind,chat_id,key)) STRICT;
CREATE INDEX IF NOT EXISTS erased_ids ON erased_records(kind,id);
CREATE TABLE IF NOT EXISTS dialogue_aliases(
 id INTEGER PRIMARY KEY,agent_id INTEGER NOT NULL REFERENCES agent_messages(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,turn_id TEXT,interim INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS aliases_by_agent ON dialogue_aliases(agent_id);
CREATE INDEX IF NOT EXISTS agent_refs ON agent_messages(ref);
CREATE INDEX IF NOT EXISTS agent_keys ON agent_messages(key,agent);
CREATE TRIGGER IF NOT EXISTS agent_messages_removed AFTER DELETE ON agent_messages BEGIN
 INSERT INTO agent_message_text(agent_message_text,rowid,text) VALUES ('delete',old.id,old.text);
 DELETE FROM record_links WHERE record='a'||old.id;
END;
CREATE TRIGGER IF NOT EXISTS clean_links AFTER DELETE ON messages BEGIN DELETE FROM record_links WHERE record='m'||old.id; END;`;

// SQLite can reuse the last deleted rowid. An erased public ID must never point at new speech.
export const nextId = (table: "messages" | "agent_messages") =>
  `max(coalesce((SELECT max(id) FROM ${table}),0),coalesce((SELECT max(id) FROM erased_records WHERE kind='${table}'),0))+1`;
export const belongsTo = (kind: "m" | "a", id = "?") =>
  `(m.subject_id=${id} OR m.id IN (SELECT CAST(substr(record,2) AS INTEGER) FROM record_links WHERE subject_id=${id} AND substr(record,1,1)='${kind}'))`;
export const projectFilter = `(? IS NULL OR coalesce((SELECT project FROM project_sources WHERE session_id=m.source_session_id),m.chat_id)=?)`;
const decodeHealth = Schema.decodeUnknownSync(SessionHealth);
const records = [
  ["messages", "m"],
  ["agent_messages", "a"],
] as const;

export function makeProjectMemory(
  db: DatabaseSync,
  ops: {
    transaction: <T>(fn: () => T) => T;
    resolveTarget: (chat: string, target: ChatSubjectTarget) => string;
    currentId: (scope: ChatScope) => string | undefined;
    turnSubject: (scope: ChatScope, turnId: string | undefined) => string | undefined;
    saveAgents: (messages: readonly AgentMessageSave[]) => void;
    topic: (...identity: string[]) => string;
    /** The text column of a message, with what belongs to it. */
    savedText: (message: Pick<ChatMessage, "role" | "text" | "original">) => string;
  },
) {
  const { transaction, resolveTarget, currentId, turnSubject, saveAgents, savedText } = ops;
  const latestTurn = ({ chatId, sideChatId }: ChatScope) => {
    const row = db
      .prepare(
        "SELECT turn_id FROM messages WHERE chat_id=? AND side_chat_id IS ? AND role='user' ORDER BY created_at DESC,id DESC LIMIT 1",
      )
      .get(chatId, sideChatId ?? null);
    return row?.turn_id ? String(row.turn_id) : undefined;
  };
  const getOrigin = (sessionId: string, project: string) => {
    const known = db
      .prepare("SELECT project,origin FROM project_sources WHERE session_id=?")
      .get(sessionId);
    if (known && known.project !== project) throw new Error("Session outside this project");
    return known ? String(known.origin) : undefined;
  };
  const retired = (id: string) =>
    db.prepare("SELECT replacement FROM retired_todos WHERE id=?").get(id);
  const capture = (batch: SessionCapture) =>
    transaction(() => {
      const {
        sessionId,
        chatId: project,
        health,
        title,
        integration,
        parentSessionId,
        sideChatId,
      } = batch;
      const scope = { chatId: sessionId, ...(sideChatId ? { sideChatId } : null) };
      const source = db
        .prepare("SELECT reason,side_chat_id FROM sources WHERE session_id=?")
        .get(sessionId);
      if (source && (source.reason !== "project" || source.side_chat_id !== (sideChatId ?? null)))
        throw new Error("Source already belongs to another chat");
      const origin = getOrigin(sessionId, project);
      // Discovery can be behind deletion. Keep the same boundary even for a worker
      // not yet visited, including children whose parent is still pending.
      const previous = db
        .prepare(`SELECT r.replacement,rs.retired_at FROM retired_sources rs JOIN retired_todos r ON r.id=rs.todo_id
        WHERE project=? AND session_id IN (?,?) ORDER BY retired_at DESC LIMIT 1`)
        .get(project, sessionId, parentSessionId ?? null);
      const erasedThrough = Math.max(
        previous?.replacement === null ? Number(previous.retired_at) : -1,
        Number(
          db.prepare("SELECT erased_through FROM project_sources WHERE session_id=?").get(sessionId)
            ?.erased_through ?? -1,
        ),
      );
      // Erasure applies to the old history, not to future turns in a still-live session.
      const messages = batch.messages.filter((message) => message.createdAt > erasedThrough);
      const agents = batch.agents?.filter((message) => message.createdAt > erasedThrough);
      if (batch.subject?._tag === "Todo" && retired(batch.subject.id)?.replacement === null) return;
      if (batch.subject?._tag === "Todo" && batch.subject.chatId !== project)
        throw new Error("To-do outside this project");
      let target = origin ?? (previous?.replacement ? String(previous.replacement) : undefined);
      if (batch.subject) {
        target = resolveTarget(project, batch.subject);
        // A fast worker can accept its first turn before the creation operation
        // finishes associating the to-do. Only move rows still at its inherited origin.
        if (origin && origin !== target) {
          for (const table of ["messages", "agent_messages", "turn_subjects"])
            db.prepare(`UPDATE ${table} SET subject_id=? WHERE chat_id=? AND subject_id=?`).run(
              target,
              sessionId,
              origin,
            );
          db.prepare("UPDATE project_sources SET origin=? WHERE session_id=?").run(
            target,
            sessionId,
          );
        }
      }
      if (!target && parentSessionId) {
        const parent = getOrigin(parentSessionId, project);
        if (parent || parentSessionId === project)
          target =
            currentId({ chatId: parentSessionId, ...(sideChatId ? { sideChatId } : null) }) ??
            parent;
        if (target && retired(target)) return;
      }
      const root = parentSessionId ?? sessionId;
      target ??= resolveTarget(project, {
        _tag: "NewTopic",
        id: ops.topic("session", project, root),
        title: title.trim() || "Session",
      });
      db.prepare(
        "INSERT OR IGNORE INTO sources(session_id,chat_id,side_chat_id,integration,started_at,reason) VALUES(?,?,?,?,?,'project')",
      ).run(
        sessionId,
        sessionId,
        sideChatId ?? null,
        integration,
        batch.messages[0]?.createdAt ?? 0,
      );
      db.prepare(
        `INSERT INTO project_sources(session_id,project,title,origin) VALUES(?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET title=excluded.title WHERE excluded.title<>''`,
      ).run(sessionId, project, title, target);
      const links = (batch.todoIds ?? [])
        .filter((id) => !retired(id))
        .map((id) => resolveTarget(project, { _tag: "Todo", id, chatId: project }));
      let subject = currentId(scope) ?? target;
      let turn = latestTurn(scope);
      const save =
        db.prepare(`INSERT INTO messages(id,key,chat_id,side_chat_id,role,text,created_at,turn_id,source_session_id,message_id,interim,subject_id) VALUES(${nextId("messages")},?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(chat_id,key) DO UPDATE SET text=excluded.text,interim=excluded.interim RETURNING id,subject_id,turn_id`);
      for (const message of messages) {
        const { messageId, role, text, createdAt } = message;
        if (!text.trim() || erased(db, "messages", sessionId, messageId)) continue;
        if (role === "user") turn = message.turnId ?? messageId;
        const turnId = message.turnId ?? turn ?? messageId;
        const placed = turnSubject(scope, turnId) ?? subject;
        if (role === "assistant") {
          const ref = messageReference(sessionId, messageId);
          if (erased(db, "report", project, ref)) continue;
          const delivered = db
            .prepare(
              `SELECT id,missing,subject_id FROM agent_messages m WHERE ref=? AND direction='received' AND m.side_chat_id IS ? AND ${projectFilter}`,
            )
            .get(ref, sideChatId ?? null, project, project);
          if (delivered) {
            if (delivered.missing)
              db.prepare("UPDATE agent_messages SET text=?,missing=NULL WHERE id=?").run(
                text,
                Number(delivered.id),
              );
            // The report owns the row, not the native turn's filing. Keep both
            // primary subjects even when the session has no additional to-do links.
            for (const id of [placed, ...links])
              if (id !== delivered.subject_id)
                db.prepare("INSERT OR IGNORE INTO record_links VALUES(?,?)").run(
                  `a${delivered.id}`,
                  id,
                );
            continue;
          }
        }
        const row = save.get(
          messageId,
          sessionId,
          sideChatId ?? null,
          role,
          savedText(message),
          createdAt,
          turnId,
          sessionId,
          messageId,
          message.interim ? 1 : null,
          placed,
        );
        if (!row) throw new Error("Missing captured row");
        if (role === "user") {
          turn = String(row.turn_id);
          subject = String(row.subject_id);
        }
        for (const id of links)
          if (id !== row.subject_id)
            db.prepare("INSERT OR IGNORE INTO record_links VALUES(?,?)").run(`m${row.id}`, id);
      }
      saveAgents(
        (agents ?? []).map((agent) => ({
          ...agent,
          ...scope,
          sourceSessionId: sessionId,
          otherwise: subject.startsWith("topic-")
            ? { _tag: "Topic", id: subject }
            : { _tag: "Todo", chatId: project, id: subject },
        })),
      );
      if (health)
        db.prepare(
          "UPDATE project_sources SET status=?,checkpoint=?,fingerprint=? WHERE session_id=?",
        ).run(health.status, health.checkpoint, health.fingerprint, sessionId);
      else if (batch.messages.length || batch.agents?.length)
        db.prepare("UPDATE project_sources SET status='unknown' WHERE session_id=?").run(sessionId);
    });
  const health = ({ chatId, sideChatId }: ChatScope, sessionId?: string) =>
    db
      .prepare(
        `SELECT p.project AS chatId,p.session_id AS sessionId,s.integration,p.title,p.checkpoint,p.fingerprint,p.status FROM project_sources p JOIN sources s USING(session_id) WHERE p.project=? AND (s.side_chat_id IS NULL OR s.side_chat_id=?) AND (? IS NULL OR p.session_id=?)`,
      )
      .all(chatId, sideChatId ?? null, sessionId ?? null, sessionId ?? null)
      .map((row) => decodeHealth(row));

  const moveLinks = (from: string, to: string) => {
    db.prepare("UPDATE OR IGNORE record_links SET subject_id=? WHERE subject_id=?").run(to, from);
    db.prepare("DELETE FROM record_links WHERE subject_id=?").run(from);
    db.prepare("UPDATE project_sources SET origin=? WHERE origin=?").run(to, from);
    db.prepare("UPDATE retired_todos SET replacement=? WHERE replacement=?").run(to, from);
    db.prepare("UPDATE converted_topics SET target=? WHERE target=?").run(to, from);
  };
  const deleteTodo = (
    chatId: string,
    id: string,
    erase: boolean,
    title: string,
    at: number,
    delegated: readonly string[] = [],
  ) =>
    transaction(() => {
      if (retired(id)) return;
      const owner = db.prepare("SELECT chat_id FROM subjects WHERE id=? AND kind='todo'").get(id);
      if (owner && owner.chat_id !== chatId) throw new Error("Outside this project");
      const replacement = erase ? null : resolveTarget(chatId, { _tag: "NewTopic", title });
      db.prepare("INSERT INTO retired_todos VALUES(?,?)").run(id, replacement);
      for (const session of delegated)
        db.prepare("INSERT OR REPLACE INTO retired_sources VALUES(?,?,?,?)").run(
          chatId,
          session,
          id,
          at,
        );
      if (replacement) {
        moveLinks(id, replacement);
        for (const table of ["messages", "agent_messages", "turn_subjects"])
          db.prepare(`UPDATE ${table} SET subject_id=? WHERE subject_id=?`).run(replacement, id);
      } else {
        for (const { session_id } of db
          .prepare("SELECT session_id FROM project_sources WHERE origin=?")
          .all(id)) {
          const topic = resolveTarget(chatId, { _tag: "NewTopic", title: "Session" });
          db.prepare(
            "UPDATE project_sources SET origin=?,erased_through=?,title='Session' WHERE session_id=?",
          ).run(topic, at, String(session_id));
        }
        db.prepare("DELETE FROM record_links WHERE subject_id=?").run(id);
        db.prepare("DELETE FROM turn_subjects WHERE subject_id=?").run(id);
        for (const [table, kind] of records) {
          const shared = `(SELECT min(subject_id) FROM record_links WHERE record='${kind}'||${table}.id)`;
          db.prepare(
            `UPDATE ${table} SET subject_id=${shared} WHERE subject_id=? AND ${shared} IS NOT NULL`,
          ).run(id);
          db.prepare(
            `INSERT INTO erased_records SELECT '${table}',chat_id,key,id FROM ${table} WHERE subject_id=?`,
          ).run(id);
          if (table === "agent_messages")
            db.prepare(
              `INSERT OR IGNORE INTO erased_records SELECT 'report',?,ref,id FROM agent_messages WHERE subject_id=? AND direction='received' AND instr(ref,'?message=')>0`,
            ).run(chatId, id);
          db.prepare(`DELETE FROM ${table} WHERE subject_id=?`).run(id);
        }
      }
      db.prepare("DELETE FROM subjects WHERE id=?").run(id);
    });
  const outline = ({ chatId, sideChatId, projectChatId }: ChatScope, subjectId?: string) =>
    records.flatMap(([table, kind]) =>
      db
        .prepare(
          `SELECT DISTINCT s.id AS subjectId,${kind === "a" ? "m.agent" : "m.chat_id"} AS source FROM ${table} m JOIN subjects s ON ${belongsTo(kind, "s.id")} WHERE s.chat_id=? AND (m.side_chat_id IS NULL OR m.side_chat_id=?) AND ${projectFilter} AND (? IS NULL OR s.id=?)`,
        )
        .all(
          chatId,
          sideChatId ?? null,
          projectChatId ?? null,
          projectChatId ?? null,
          subjectId ?? null,
          subjectId ?? null,
        )
        .map((row) => ({ subjectId: String(row.subjectId), source: String(row.source) })),
    );
  // Authorize the canonical record, never the alias by itself.
  const canonical = (id: string) => {
    if (!/^m\d+$/.test(id)) return id;
    const alias = db
      .prepare("SELECT agent_id FROM dialogue_aliases WHERE id=?")
      .get(Number(id.slice(1)));
    return alias ? "a" + alias.agent_id : id;
  };
  const related = ({ chatId, sideChatId, projectChatId }: ChatScope, messageId: string) => {
    messageId = canonical(messageId);
    if (!/^[ma]\d+$/.test(messageId)) throw new Error("Unknown message");
    const [table, kind] = messageId.startsWith("m") ? records[0] : records[1];
    const ids = db
      .prepare(
        `SELECT s.id FROM ${table} m JOIN subjects s ON ${belongsTo(kind, "s.id")} WHERE m.id=? AND s.chat_id=? AND (m.side_chat_id IS NULL OR m.side_chat_id=?) AND ${projectFilter}`,
      )
      .all(
        Number(messageId.slice(1)),
        chatId,
        sideChatId ?? null,
        projectChatId ?? null,
        projectChatId ?? null,
      )
      .map((row) => String(row.id));
    if (!ids.length) throw new Error("Unknown message in this project");
    return ids;
  };
  const link = (scope: ChatScope, messageId: string, subjectId: string, todoChatId?: string) =>
    transaction(() => {
      messageId = canonical(messageId);
      const known = related(scope, messageId);
      if (known.includes(subjectId)) return;
      if (todoChatId === scope.chatId)
        resolveTarget(scope.chatId, { _tag: "Todo", id: subjectId, chatId: todoChatId });
      else if (!outline(scope, subjectId).length)
        throw new Error("Unknown subject in this project");
      db.prepare("INSERT OR IGNORE INTO record_links VALUES(?,?)").run(messageId, subjectId);
    });
  // Deletion can precede a source's first append (including a handoff with
  // no transcript). Reserve its fresh origin and replay cutoff before relinking.
  const retiredSessionSubject = (
    chatId: string,
    id: string,
    sessionId: string,
    integration: string,
    at: number,
  ) => {
    const row = retired(id);
    if (!row) throw new Error("Expected a retired to-do");
    if (row.replacement)
      return resolveTarget(chatId, { _tag: "Topic", id: String(row.replacement) });
    if (!getOrigin(sessionId, chatId)) {
      db.prepare("INSERT OR REPLACE INTO retired_sources VALUES(?,?,?,?)").run(
        chatId,
        sessionId,
        id,
        at,
      );
      capture({ chatId, sessionId, integration, title: "Session", messages: [] });
    }
    const origin = getOrigin(sessionId, chatId);
    if (!origin) throw new Error("Missing session origin after deletion");
    return resolveTarget(chatId, { _tag: "Topic", id: origin });
  };
  return {
    capture,
    health,
    latestTurn,
    moveLinks,
    deleteTodo,
    retiredSessionSubject,
    outline,
    related,
    link,
  };
}
export const erased = (db: DatabaseSync, kind: string, chatId: string, key: string) =>
  db
    .prepare("SELECT 1 FROM erased_records WHERE kind=? AND chat_id=? AND key=?")
    .get(kind, chatId, key);

/** A delivered report and the original assistant entry share one exact native reference.
 * Never compare speech: separate requests can be byte-for-byte identical. */
export function alreadyCaptured(db: DatabaseSync, message: AgentMessageSave) {
  const { chatId, sideChatId, direction, key, agent, ref } = message;
  if (erased(db, "agent_messages", chatId, key)) return true;
  const project = String(
    db.prepare("SELECT project FROM project_sources WHERE session_id=?").get(chatId)?.project ??
      chatId,
  );
  if (direction === "received" && erased(db, "report", project, ref)) return true;
  const known = db
    .prepare(
      `SELECT 1 FROM agent_messages m WHERE m.side_chat_id IS ? AND m.direction=? AND ((m.chat_id<>? AND m.key=? AND m.agent=?) OR (m.direction='received' AND m.ref=? AND instr(m.ref,'?message=')>0 AND (m.chat_id<>? OR (m.key<>? AND m.missing IS NOT 'withheld')))) AND ${projectFilter}`,
    )
    .get(sideChatId ?? null, direction, chatId, key, agent, ref, chatId, key, project, project);
  if (known) return true;
  const entry = parseSessionLink(ref);
  // A new delivery key must not revive an erased report.
  return (
    direction === "received" &&
    !!entry?.messageId &&
    !!erased(db, "messages", entry.sessionId, entry.messageId)
  );
}

/** Move membership only after the canonical insert succeeded. Keep issued dialogue
 * IDs usable for reads and linking without indexing the speech a second time. */
export function aliasDelivered(
  db: DatabaseSync,
  message: AgentMessageSave,
  agentId: number | bigint,
  subjectId: string,
) {
  if (message.direction !== "received") return;
  const entry = parseSessionLink(message.ref);
  if (!entry?.messageId) return;
  const original = db
    .prepare(`SELECT m.id,m.key,m.subject_id,m.created_at,m.turn_id,m.interim,m.text FROM messages m
    JOIN project_sources p ON p.session_id=m.source_session_id
    WHERE m.chat_id=? AND m.message_id=? AND m.side_chat_id IS ? AND m.role='assistant'
    AND p.project=coalesce((SELECT project FROM project_sources WHERE session_id=?),?)`)
    .get(
      entry.sessionId,
      entry.messageId,
      message.sideChatId ?? null,
      message.chatId,
      message.chatId,
    );
  if (!original) return;
  if (message.missing)
    db.prepare("UPDATE agent_messages SET text=?,missing=NULL WHERE id=?").run(
      String(original.text),
      agentId,
    );
  const id = Number(original.id);
  db.prepare("INSERT INTO erased_records VALUES('messages',?,?,?)").run(
    entry.sessionId,
    String(original.key),
    id,
  );
  db.prepare("INSERT INTO dialogue_aliases VALUES(?,?,?,?,?)").run(
    id,
    agentId,
    Number(original.created_at),
    original.turn_id ?? null,
    original.interim ?? null,
  );
  const record = "a" + agentId;
  db.prepare("UPDATE record_links SET record=? WHERE record=?").run(record, "m" + id);
  if (original.subject_id !== subjectId)
    db.prepare("INSERT OR IGNORE INTO record_links VALUES(?,?)").run(
      record,
      String(original.subject_id),
    );
  db.prepare("DELETE FROM messages WHERE id=?").run(id);
}
