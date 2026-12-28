import { Effect, Option, Schema } from "effect";
import {
  isShortLink,
  shortIdsIn,
  withFullIds,
  type ShortIdUse,
} from "../../contracts/agent/agent-ids";
import { parseCakeLink, todoLink } from "../../contracts/conversations/cake-link";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import { ProjectTodo } from "../../contracts/projects/project-todos";
import { isShortId, resolveShortId } from "../../contracts/project-sessions/session-reference";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { todoIdsEndingWith } from "../projects/projectTodos";
import * as sessionReferences from "./sessionReferences";

const lookupError = (cause: unknown) =>
  cause instanceof ProjectSessionError
    ? cause
    : new ProjectSessionError({
        operation: "resolveAgentId",
        message: cause instanceof Error ? cause.message : String(cause),
      });

const only = (reference: string, ids: readonly string[], noun: string) => {
  const found = resolveShortId(reference, ids, noun);
  return found.ok
    ? Effect.succeed(found.id)
    : Effect.fail(new ProjectSessionError({ operation: "resolveAgentId", message: found.error }));
};

/** Released subagents too. A link names the parent, so only that parent's subagents can match. */
const findSubagent = Effect.fn("AgentIds.findSubagent")(function* (
  reference: string,
  parentSessionId?: string,
) {
  const storage = yield* Effect.serviceOption(SubagentStorage);
  const records = Option.isSome(storage)
    ? [...(yield* storage.value.list()), ...(yield* storage.value.history.list())]
    : [];
  const ids = records
    .filter((item) => parentSessionId === undefined || item.parentSessionId === parentSessionId)
    .map((item) => item.handleId);
  return yield* only(reference, ids, "subagent");
});

const isTodoId = Schema.is(ProjectTodo.fields.id);
const suffixOf = (reference: string) => reference.slice(-8).toLowerCase();

const findTodo = Effect.fn("AgentIds.findTodo")(function* (reference: string) {
  return yield* only(reference, yield* todoIdsEndingWith([suffixOf(reference)]), "to-do");
});

/** The to-do that each reference names, or why it names none. Reads each list at most once. */
export const findTodos = Effect.fn("AgentIds.findTodos")(function* (references: readonly string[]) {
  const short = references.filter(isShortId);
  const ids = short.length ? yield* todoIdsEndingWith(short.map(suffixOf)) : [];
  return references.map((reference) =>
    isTodoId(reference)
      ? { ok: true as const, id: reference }
      : resolveShortId(reference, ids, "to-do"),
  );
});

/** Finds what short IDs name. It reads each list at most once, and only if one is asked for. */
const makeLookup = Effect.fn("AgentIds.makeLookup")(function* () {
  const roster = yield* Effect.cached(sessionReferences.catalog());
  const session = Effect.fn("AgentIds.session")(function* (reference: string) {
    return isShortId(reference)
      ? yield* sessionReferences.resolveIn(reference, yield* roster)
      : reference;
  });
  const link = Effect.fn("AgentIds.link")(function* (href: string) {
    const target = parseCakeLink(href);
    switch (target?.type) {
      case "session":
        return sessionLink(yield* session(target.sessionId), target.messageId, target.attachmentId);
      case "subagent": {
        const parent = yield* session(target.parentSessionId);
        const handleId = isShortId(target.handleId)
          ? yield* findSubagent(target.handleId, parent)
          : target.handleId;
        return subagentLink(parent, handleId, target.messageId);
      }
      case "todo":
        return todoLink(isShortId(target.todoId) ? yield* findTodo(target.todoId) : target.todoId);
      default:
        return href;
    }
  });
  const find = Effect.fn("AgentIds.find")(function* ({ kind, value }: ShortIdUse) {
    switch (kind) {
      case "session":
        return yield* session(value);
      case "subagent":
        return yield* findSubagent(value);
      case "link":
        return yield* link(value);
      // Memory files messages under to-dos and topics. A topic's ID is never short.
      case "todo":
      case "subject":
        return yield* findTodo(value);
    }
  });
  return { find, link };
});

/**
 * Replaces the short IDs in a command's input, before the command checks or does anything. It
 * fails if one names nothing, or more than one item. Input without short IDs costs no lookup.
 */
export const expand = Effect.fn("AgentIds.expand")(function* (command: string, input: JsonObject) {
  // `todos.read` looks up its `ids` itself, so that a wrong one does not fail the whole call.
  const uses = shortIdsIn(command, command === "todos.read" ? { ...input, ids: [] } : input);
  if (!uses.length) return input;
  const { find } = yield* makeLookup();
  const found = yield* Effect.forEach(uses, (use) =>
    Effect.map(find(use), (full) => ({ ...use, full })),
  );
  return withFullIds(command, input, found);
}, Effect.mapError(lookupError));

/** For the agent that answers `memory.recall`. Of these IDs, its lookups take only those of to-dos. */
export const expandTodoIds = Effect.fn("AgentIds.expandTodoIds")(function* (
  command: string,
  input: JsonObject,
) {
  const found = yield* Effect.forEach(shortIdsIn(command, input), (use) =>
    Effect.map(findTodo(use.value), (full) => ({ ...use, full })),
  );
  return withFullIds(command, input, found);
}, Effect.mapError(lookupError));

/** The same link with full IDs, to open it, compare it or keep it. */
export const fullLink = Effect.fn("AgentIds.fullLink")(function* (href: string) {
  return isShortLink(href) ? yield* (yield* makeLookup()).link(href) : href;
}, Effect.mapError(lookupError));
