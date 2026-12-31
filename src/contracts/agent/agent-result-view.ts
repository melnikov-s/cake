import { Option, Schema } from "effect";
import { artifactStateForAgent, ArtifactStateReadResult } from "../artifacts/artifact-state-parts";
import {
  jsonObjectSchema,
  jsonValueSchema,
  type JsonObject,
  type JsonValue,
} from "../serialization/json-contract";

/*
 * What an agent reads of a result. Permanent chats reread it at every later step, so it leaves
 * out what repeats the call or another field, what is empty, and what is rarely needed.
 *
 * Views only remove or merge fields, so a warning or a field added later still reaches the
 * agent. Programmatic callers, output schemas and Cake's own bookkeeping keep the full result.
 */

const decodeStateRead = Schema.decodeUnknownOption(ArtifactStateReadResult, {
  onExcessProperty: "error",
});
const decodeJson = Schema.decodeUnknownSync(jsonValueSchema);
const isObject = Schema.is(jsonObjectSchema);
const objects = (value: JsonValue | undefined): readonly JsonObject[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

function without(value: JsonObject, fields: readonly string[]): JsonObject {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
}

const attentionFields = ["attentionReason", "attentionRequestId"] as const;

/** A reason can outlive its request, so beside one the flag says whether it still applies. */
const quietAttention = (item: JsonObject) =>
  item.needsAttention === false && item.attentionReason === undefined ? ["needsAttention"] : [];

/** Session links say whether their session is resolved, instead of listing the sessions again. */
function todoRead(item: JsonObject, input: JsonObject): JsonObject {
  if (input.detail === true) return item;
  const states = new Map(objects(item.sessions).map((session) => [session.sessionId, session]));
  const associations = objects(item.associations).map((link) => {
    const state = link.kind === "session" ? states.get(link.sessionId) : undefined;
    if (!state) return link;
    states.delete(link.sessionId);
    return { ...link, ...without(state, ["sessionId"]) };
  });
  return {
    ...without(item, [
      "deepLink",
      "sessions",
      "createdAt",
      "modifiedAt",
      "describedAt",
      "completionReviews",
      "attentionSequence",
      "responses",
      ...(item.status === "" ? ["status"] : []),
      ...quietAttention(item),
    ]),
    associations,
    ...(states.size ? { sessions: [...states.values()] } : null),
  };
}

/** Confirms the save and names only what differs from the request. */
function todoReceipt(receipt: JsonObject, input: JsonObject): JsonObject {
  return without(receipt, [
    "deepLink",
    ...(receipt.needsAttention === false && input.needsAttention !== true
      ? ["needsAttention"]
      : []),
    ...attentionFields.filter(
      (field) => input[field] === undefined || input[field] === receipt[field],
    ),
  ]);
}

function sessionCreated(receipt: JsonObject, input: JsonObject): JsonObject {
  const { managedWorktree, todo } = receipt;
  return {
    ...without(receipt, [
      "ok",
      "command",
      "deepLink",
      ...(receipt.title === input.name ? ["title"] : []),
      ...(isObject(todo) && todo.id === receipt.todoId ? ["todoId"] : []),
    ]),
    ...(isObject(managedWorktree)
      ? {
          managedWorktree: without(managedWorktree, [
            "projectPath",
            "baseCommit",
            "contributionRef",
            "createdAt",
            ...(managedWorktree.worktreePath === receipt.workspacePath ? ["worktreePath"] : []),
            ...(managedWorktree.state === "active" ? ["state"] : []),
          ]),
        }
      : null),
  };
}

function messageSent(receipt: JsonObject): JsonObject {
  const { target } = receipt;
  return {
    ...without(receipt, [
      "ok",
      "command",
      "messageId",
      "turnId",
      "recipientContext",
      "execution",
      ...(receipt.maxMessages === undefined ? ["messageNumber"] : []),
      ...(receipt.resultDelivery === undefined ? [] : ["expectsResponse"]),
    ]),
    ...(isObject(target) ? { target: without(target, ["workspacePath"]) } : null),
  };
}

function sessionInfo(result: JsonObject): JsonObject {
  const { session } = result;
  if (!isObject(session)) return result;
  const { contextMetadata, nativeId, transcriptFile } = session;
  const named =
    nativeId === session.sessionId ||
    (Schema.is(Schema.String)(nativeId) &&
      Schema.is(Schema.String)(transcriptFile) &&
      transcriptFile.includes(nativeId));
  return {
    ...without(result, ["ok", "command"]),
    session: {
      ...without(session, [
        "deepLink",
        ...(session.lifecycle === undefined ? [] : ["resolved"]),
        ...(named ? ["nativeId"] : []),
      ]),
      ...(isObject(contextMetadata)
        ? { contextMetadata: without(contextMetadata, ["cacheObservation"]) }
        : null),
    },
  };
}

function messageRead(result: JsonObject): JsonObject {
  const { message } = result;
  if (!isObject(message)) return result;
  return {
    ...result,
    message: without(message, [
      ...(message.link === message.ref ? ["link"] : []),
      ...(message.parentId === null ? ["parentId"] : []),
      ...(Array.isArray(message.inputRefs) && !message.inputRefs.length ? ["inputRefs"] : []),
      ...(message.hasImages === false ? ["hasImages"] : []),
    ]),
  };
}

/** `input` is the call as the agent wrote it: only what it holds itself can be left out. */
export function agentResultView(command: string, value: JsonValue, input: JsonObject): JsonValue {
  const result = Option.getOrUndefined(Schema.decodeUnknownOption(jsonObjectSchema)(value));
  if (!result || result.ok === false) return value;
  switch (command) {
    case "subagents.start":
      // The interface labels the worker by the call's task, so another spelling keeps it here.
      return result.task === input.task ? without(result, ["task"]) : value;
    case "subagents.follow-up":
      return without(result, ["task"]);
    case "todos.read":
      return Array.isArray(result.items)
        ? { ...result, items: objects(result.items).map((item) => todoRead(item, input)) }
        : todoRead(result, input);
    case "todos.create":
    case "todos.update":
    case "todos.snooze":
    case "todos.unsnooze":
      return todoReceipt(result, input);
    case "todos.update-many": {
      const updates = objects(input.updates);
      return {
        ...result,
        receipts: objects(result.receipts).map((receipt, index) =>
          todoReceipt(receipt, updates[index] ?? {}),
        ),
      };
    }
    case "session.create":
    case "sessions.create":
      return sessionCreated(result, input);
    case "sessions.send":
    case "sessions.reply":
      return messageSent(result);
    case "sessions.info":
      return sessionInfo(result);
    case "artifacts.state.read":
      return Option.match(decodeStateRead(value), {
        onNone: () => value,
        onSome: (read) => decodeJson(artifactStateForAgent(read)),
      });
    case "messages.read":
      return messageRead(result);
    default:
      return value;
  }
}
