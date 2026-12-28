import { Predicate } from "effect";
import type { JsonObject, JsonValue } from "../serialization/json-contract";
import { parseCakeLink, todoLink, type CakeLink } from "../conversations/cake-link";
import { sessionLink } from "../conversations/message-reference";
import { subagentLink } from "../subagents/subagent-reference";
import { isShortId, sessionReference, shortId } from "../project-sessions/session-reference";

/**
 * The IDs that agents read and write by their last 8 characters. One table serves both ways:
 * a field that a result shortens is a field whose short form a command accepts.
 */
export type AgentIdKind = "session" | "todo" | "subagent" | "subject" | "link";

/** These carry a widget's or a page's own data, in which a field name says nothing. */
const foreignData =
  /^(artifacts\.(call|command|source|selection|state|schedules|runtime)|browser|html|interview|plugins)(\.|$)/;

/** What a field holds, or undefined if it holds none of these IDs. */
export function agentIdKind(command: string, key: string, parent = ""): AgentIdKind | undefined {
  if (foreignData.test(command)) return undefined;
  if (key === "ids") return command === "todos.read" ? "todo" : undefined;
  if (key === "id")
    // `todo` is the one that Cake filed new work under.
    return command.startsWith("todos.") || parent === "todo"
      ? "todo"
      : command.startsWith("memory.")
        ? "subject"
        : undefined;
  if (key === "reference")
    return /^sessions\.(compact|compact-batch|tool-prune)$/.test(command) ? "session" : undefined;
  // `result` is a row's last message, in the list of launches.
  if (key === "result") return command === "sessions.list" ? "link" : undefined;
  // A native ID belongs to Claude Code or another agent, not to Cake.
  if (
    /^(?!native).*Session(Id|Ids)$|^session(Id|Ids)$|^projectChatId$|^audience$|^sessions$/.test(
      key,
    )
  )
    return "session";
  if (/^(todoIds?|selectedId)$/.test(key)) return "todo";
  if (/^handleIds?$/.test(key)) return "subagent";
  if (key === "subjectId") return "subject";
  if (/(^r|R)efs?$|(^l|L)inks?$|^href$/.test(key)) return "link";
  return undefined;
}

type MapId = (value: string, kind: AgentIdKind) => string;

function mapIds(command: string, value: JsonValue, map: MapId, key = "", parent = ""): JsonValue {
  if (Predicate.isString(value)) {
    const kind = agentIdKind(command, key, parent);
    return kind ? map(value, kind) : value;
  }
  if (Array.isArray(value)) return value.map((item) => mapIds(command, item, map, key, parent));
  return isObject(value) ? mapFields(command, value, map, key) : value;
}
const isObject = (value: JsonValue): value is JsonObject => Predicate.isObject(value);
const mapFields = (command: string, value: JsonObject, map: MapId, parent = ""): JsonObject =>
  Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, mapIds(command, item, map, key, parent)]),
  );

const linkTo = (link: CakeLink) =>
  link.type === "session"
    ? sessionLink(link.sessionId, link.messageId, link.attachmentId)
    : link.type === "subagent"
      ? subagentLink(link.parentSessionId, link.handleId, link.messageId)
      : link.type === "todo"
        ? todoLink(link.todoId)
        : link.reference;

/** The same link with short IDs. Anything else, such as a web address, stays as it is. */
export function shortenLink(href: string): string {
  const link = parseCakeLink(href);
  switch (link?.type) {
    case "session":
      return linkTo({ ...link, sessionId: sessionReference(link.sessionId) });
    case "subagent":
      return linkTo({
        ...link,
        parentSessionId: sessionReference(link.parentSessionId),
        handleId: shortId(link.handleId),
      });
    case "todo":
      return linkTo({ ...link, todoId: shortId(link.todoId) });
    default:
      return href;
  }
}

/** A result as agents read it. Only text goes through this: JSON for programs stays full. */
export function shortenIds(command: string, result: JsonValue): JsonValue {
  const shortened = mapIds(command, result, (value, kind) =>
    kind === "link"
      ? shortenLink(value)
      : kind === "session"
        ? sessionReference(value)
        : shortId(value),
  );
  return command === "memory.query" ? shortenRows(shortened) : shortened;
}

const rowIds = new Set(["id", "subject_id", "ref", "agent_link"]);
/** `memory.query` names its columns once, apart from the values. */
function shortenRows(result: JsonValue): JsonValue {
  if (!isObject(result) || !Array.isArray(result.columns) || !Array.isArray(result.rows))
    return result;
  const { columns, rows } = result;
  return {
    ...result,
    rows: rows.map((row) =>
      Array.isArray(row)
        ? row.map((value, index) => {
            const column = columns[index];
            return Predicate.isString(value) && Predicate.isString(column) && rowIds.has(column)
              ? shortenLink(shortId(value))
              : value;
          })
        : row,
    ),
  };
}

const hasShortId = (link: CakeLink) =>
  link.type === "session"
    ? isShortId(link.sessionId)
    : link.type === "subagent"
      ? isShortId(link.parentSessionId) || isShortId(link.handleId)
      : link.type === "todo" && isShortId(link.todoId);

/** Whether a link needs a lookup before anything can compare or open it. */
export function isShortLink(href: string): boolean {
  const link = parseCakeLink(href);
  return link !== undefined && hasShortId(link);
}

export interface ShortIdUse {
  readonly kind: AgentIdKind;
  readonly value: string;
}
const useKey = ({ kind, value }: ShortIdUse) => `${kind} ${value}`;

/** The short IDs in a command's input, each once. Empty for almost every command. */
export function shortIdsIn(command: string, input: JsonObject): readonly ShortIdUse[] {
  const found = new Map<string, ShortIdUse>();
  mapFields(command, input, (value, kind) => {
    if (kind === "link" ? isShortLink(value) : isShortId(value))
      found.set(useKey({ kind, value }), { kind, value });
    return value;
  });
  return [...found.values()];
}

/** The input with its short IDs replaced by the full ones that were found for them. */
export function withFullIds(
  command: string,
  input: JsonObject,
  found: readonly (ShortIdUse & { readonly full: string })[],
): JsonObject {
  const full = new Map(found.map((use) => [useKey(use), use.full]));
  return mapFields(command, input, (value, kind) => full.get(useKey({ kind, value })) ?? value);
}

export const shortIdGuidance =
  "IDs of sessions, to-dos and subagents, also in cake:// links, can be the last 8 characters or the full ID.";

/** The input schema to show an agent, without the length and format that only full IDs have. */
export function schemaWithShortIds(command: string, schema: JsonObject) {
  let accepts = false;
  const visit = (value: JsonValue, key = ""): JsonValue => {
    if (Array.isArray(value)) return value.map((item) => visit(item, key));
    if (!isObject(value)) return value;
    if (key && agentIdKind(command, key)) {
      accepts = true;
      const { format: _format, pattern: _pattern, allOf: _allOf, ...rest } = value;
      return Object.fromEntries(
        Object.entries(rest).map(([name, item]) => [
          name,
          name === "anyOf" || name === "items" ? visit(item, key) : item,
        ]),
      );
    }
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        name === "properties" && isObject(item)
          ? Object.fromEntries(
              Object.entries(item).map(([field, definition]) => [field, visit(definition, field)]),
            )
          : visit(item),
      ]),
    );
  };
  const shown = visit(schema);
  return { schema: isObject(shown) ? shown : schema, accepts };
}
