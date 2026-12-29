import type { DatabaseSync } from "node:sqlite";

/**
 * To-dos whose conversation has a message, also one that a session captured for them. This is
 * whether `ChatMemoryStorage.subjectMessages` finds one outside unmerged side chats, without
 * reading or counting messages.
 */
export const discussedTodosSql = (some: boolean) => `SELECT s.id FROM subjects s
  WHERE s.kind = 'todo' ${some ? "AND s.id IN (SELECT value FROM json_each(?))" : ""} AND (
    EXISTS (SELECT 1 FROM messages m WHERE m.subject_id = s.id AND m.side_chat_id IS NULL)
    OR EXISTS (SELECT 1 FROM record_links l
      JOIN messages m ON m.id = CAST(substr(l.record, 2) AS INTEGER)
      WHERE l.subject_id = s.id AND substr(l.record, 1, 1) = 'm' AND m.side_chat_id IS NULL))`;

/** Every write goes through these, whichever operation makes it. */
const triggers = `
  CREATE TEMP TRIGGER discussed_message_added AFTER INSERT ON messages
    WHEN new.side_chat_id IS NULL BEGIN SELECT todo_gained(new.subject_id); END;
  CREATE TEMP TRIGGER discussed_message_moved AFTER UPDATE OF subject_id, side_chat_id ON messages
    WHEN old.subject_id IS NOT new.subject_id OR old.side_chat_id IS NOT new.side_chat_id
    BEGIN SELECT todo_lost(old.subject_id), todo_gained(new.subject_id); END;
  CREATE TEMP TRIGGER discussed_message_removed AFTER DELETE ON messages
    BEGIN SELECT todo_lost(old.subject_id); END;
  CREATE TEMP TRIGGER discussed_link_added AFTER INSERT ON record_links
    BEGIN SELECT todo_gained(new.subject_id); END;
  CREATE TEMP TRIGGER discussed_link_moved AFTER UPDATE ON record_links
    BEGIN SELECT todo_lost(old.subject_id), todo_gained(new.subject_id); END;
  CREATE TEMP TRIGGER discussed_link_removed AFTER DELETE ON record_links
    BEGIN SELECT todo_lost(old.subject_id); END;`;

/**
 * Remembers which to-dos have messages. One query reads them all, when something first asks.
 * After that a message for a to-do that already has one costs a lookup in this set, and only a
 * to-do that can have got its first message or lost its last one is queried again.
 */
export function makeDiscussedTodos(db: DatabaseSync) {
  let known: ReadonlySet<string> | undefined;
  const unsure = new Set<string>();
  const read = (some?: ReadonlySet<string>) =>
    db
      .prepare(discussedTodosSql(some !== undefined))
      .all(...(some ? [JSON.stringify([...some])] : []))
      .map(({ id }) => String(id));
  const watch = (name: string, matters: (id: string) => boolean) =>
    db.function(name, (id) => {
      if (matters(String(id))) unsure.add(String(id));
      return null;
    });
  return {
    /** Whether a write since the last call can have changed the answer. */
    changed: () => known !== undefined && unsure.size > 0,
    /** The same set until the answer changes. */
    current(): ReadonlySet<string> {
      if (!known) {
        watch("todo_gained", (id) => !known?.has(id) && !id.startsWith("topic-"));
        watch("todo_lost", (id) => known?.has(id) === true);
        db.exec(triggers);
        known = new Set(read());
        return known;
      }
      if (!unsure.size) return known;
      const found = new Set(read(unsure));
      const next = new Set(known);
      for (const id of unsure)
        if (found.has(id)) next.add(id);
        else next.delete(id);
      unsure.clear();
      if (next.size !== known.size || [...found].some((id) => !known?.has(id))) known = next;
      return known;
    },
  };
}
