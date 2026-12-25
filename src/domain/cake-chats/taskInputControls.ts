import { Effect, Option, Schema } from "effect";
import { AppWorkspaceView } from "../../contracts/application/app-workspace-view";
import { SessionModelSwitchOutput } from "../../contracts/conversations/session-model-switch";
import { LandingHold } from "../../contracts/project-sessions/session-reporting";
import { SessionCompactionOutput } from "../../contracts/project-sessions/session-compaction";
import { messageRefsSchema } from "../../contracts/conversations/message-reference";
import { appendMessageReferences } from "../../contracts/conversations/message-reference-forwarding";
import { inputRefsSchema } from "../../contracts/conversations/task-input";
import { SessionMessageDeliveryOptions } from "../../contracts/conversations/session-message-delivery";
import { SessionContextMetadata } from "../../contracts/conversations/session-context-metadata";
import { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { WorkflowRosterRow } from "../../contracts/project-sessions/workflow-roster";
import { cakeChatSideChatParentId } from "../../contracts/cake-chats/cake-chat-identity";
import { SESSION_TITLE_MAX_LENGTH } from "../../contracts/conversations/session-contract";
import type { SessionFamilyDocument } from "../../contracts/session-families/session-family-document";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { jsonObjectSchema, type JsonValue } from "../../contracts/serialization/json-contract";
import type { AttachmentUploadError } from "../../contracts/filesystem/attachment-uploads-errors";

const ForwardArguments = Schema.Struct({
  messageRefs: messageRefsSchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  inputRefs: inputRefsSchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  sessionId: Schema.optionalKey(Schema.String),
});
const SessionPointer = Schema.Struct({ sessionId: Schema.String.check(Schema.isUUID(4)) });
const SafeSessionMetadata = Schema.Struct({
  ...SessionPointer.fields,
  ok: Schema.optionalKey(Schema.Boolean),
  command: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(
    Schema.Literals([
      "started",
      "accepted",
      "queued",
      "stopping",
      "renamed",
      "resolved",
      "running",
      "idle",
      "stopped",
      "done",
      "failed",
      "interrupted",
      "needs-you",
      "unread",
      "draft",
    ]),
  ),
  workspacePath: Schema.optionalKey(Schema.String),
  projectPath: Schema.optionalKey(Schema.String),
  purpose: Schema.optionalKey(SessionPurpose),
  contextMetadata: Schema.optionalKey(SessionContextMetadata),
  resolved: Schema.optionalKey(Schema.Boolean),
  landingHold: Schema.optionalKey(LandingHold),
  deepLink: Schema.optionalKey(Schema.String),
  lifecycle: Schema.optionalKey(Schema.Literals(["active", "resolved", "draft"])),
  outcome: Schema.optionalKey(
    Schema.Literals([
      "complete",
      "completed",
      "failed",
      "aborted",
      "done",
      "stopped",
      "blocked",
      "interrupted",
      "ready",
      "investigation",
    ]),
  ),
  draft: Schema.optionalKey(Schema.Boolean),
  familyId: Schema.optionalKey(Schema.String),
  familyParentSessionId: Schema.optionalKey(Schema.String),
  familyRootSessionId: Schema.optionalKey(Schema.String),
  // Where the transcript is. Reading it stays a deliberate act, as with sessions.read.
  integration: Schema.optionalKey(Schema.String),
  nativeId: Schema.optionalKey(Schema.String),
  transcriptFile: Schema.optionalKey(Schema.String),
});

/** Stands in for a title that may derive from attachments. */
export const protectedTitle = "Task session";

/**
 * Whether this chat, or a side chat of it, named the session when it created it. That name comes
 * from the chat's own context, so showing it reveals nothing about the session's inputs. A name
 * from anyone else can, such as one generated from them.
 */
export function namedByChat(
  { spawnedSessions, sessionParents }: SessionFamilyDocument,
  chatId: string,
  sessionId: string,
  title: string,
): boolean {
  const given = spawnedSessions.find(
    (spawn) => spawn.sessionId === sessionId && spawn.requester.sessionId === chatId,
  )?.title;
  // A chat that adopted a session was given its title, and is not its recorded parent.
  const parent = sessionParents?.find((item) => item.sessionId === sessionId)?.parentSessionId;
  return (
    given?.slice(0, SESSION_TITLE_MAX_LENGTH) === title.slice(0, SESSION_TITLE_MAX_LENGTH) &&
    parent !== undefined &&
    (parent === chatId || cakeChatSideChatParentId(parent) === chatId)
  );
}

/** The global model sees IDs. Only this trusted boundary can mint recipient grants. */
export const forwardTaskInputControl = Effect.fn("CakeChats.forwardTaskInputControl")(function* (
  ownerSessionId: string,
  invocation: {
    readonly name: string;
    readonly arguments: JsonValue;
    readonly sourceEntryId?: string;
    readonly toolCallId?: string;
  },
) {
  if (invocation.name === "sessions.send" || invocation.name === "sessions.reply")
    yield* Schema.decodeUnknownEffect(SessionMessageDeliveryOptions)(invocation.arguments);
  if (invocation.name !== "sessions.create" && invocation.name !== "sessions.send")
    return invocation;
  const args = yield* Schema.decodeUnknownEffect(jsonObjectSchema)(invocation.arguments);
  const selection = yield* Schema.decodeUnknownEffect(ForwardArguments)(args);
  const inputs = yield* TaskInputStorage;
  const inputRefs = yield* inputs.authorizeForward(
    ownerSessionId,
    selection.inputRefs,
    invocation.name === "sessions.send" ? selection.sessionId : undefined,
  );
  const field = invocation.name === "sessions.create" ? "initialPrompt" : "text";
  const text = args[field];
  const argumentsValue = { ...args, inputRefs: [...inputRefs] };
  if (selection.messageRefs.length) {
    const original = yield* Schema.decodeUnknownEffect(Schema.String)(text);
    return {
      ...invocation,
      arguments: {
        ...argumentsValue,
        [field]: appendMessageReferences(original, selection.messageRefs),
      },
    };
  }
  return { ...invocation, arguments: argumentsValue };
});

const hidden = (text: string, absent: string) => (text === absent ? absent : "hidden");

/**
 * Drop content-bearing projections and generated names before tool results reach the chat.
 */
export const safeCoordinatorProjection = Effect.fn("CakeChats.safeCoordinatorProjection")(
  function* (
    value: JsonValue,
    /** Keeps the title of a protected session. Without it, every one is replaced. */
    keepsTitle: (sessionId: string, title: string) => Effect.Effect<boolean> = () =>
      Effect.succeed(false),
  ): Effect.fn.Return<JsonValue, AttachmentUploadError, TaskInputStorage> {
    if (Array.isArray(value))
      return yield* Effect.forEach(value, (item) => safeCoordinatorProjection(item, keepsTitle));
    if (!Schema.is(jsonObjectSchema)(value)) return value;
    // Explicit window orientation is visible UI metadata, not task transcript content.
    // Preserve only its closed metadata contract while applying existing protection to
    // selection/layout and all other fields. Never exempt arbitrary session records.
    if (
      value.ok === true &&
      value.command === "app.state" &&
      Schema.is(jsonObjectSchema)(value.state)
    ) {
      const { workspaceView, ...state } = Schema.decodeUnknownSync(jsonObjectSchema)(value.state);
      const safe = yield* safeCoordinatorProjection(state, keepsTitle);
      const view = Schema.decodeUnknownOption(AppWorkspaceView)(workspaceView);
      return {
        ok: true,
        command: "app.state",
        state: {
          ...Schema.decodeUnknownSync(jsonObjectSchema)(safe),
          ...(Option.isSome(view) ? { workspaceView: view.value } : null),
        },
      };
    }
    // Compaction receipts are closed maintenance metadata, not transcript content.
    // Generic recipient redaction would erase their outcome and add an invalid title.
    const compaction = Schema.decodeUnknownOption(SessionCompactionOutput)(value);
    if (Option.isSome(compaction)) return compaction.value;
    const modelSwitch = Schema.decodeUnknownOption(SessionModelSwitchOutput)(value);
    if (Option.isSome(modelSwitch)) return modelSwitch.value;
    const inputs = yield* TaskInputStorage;
    const pointer = Schema.decodeUnknownOption(SessionPointer)(value);
    if (Option.isSome(pointer) && (yield* inputs.isRecipient(pointer.value.sessionId))) {
      const title =
        Schema.is(Schema.String)(value.title) &&
        (yield* keepsTitle(pointer.value.sessionId, value.title))
          ? value.title
          : protectedTitle;
      // Cake writes every other cell itself. These three can quote the session.
      const workflow = Schema.decodeUnknownOption(WorkflowRosterRow)(value);
      if (Option.isSome(workflow))
        return {
          ...workflow.value,
          title,
          reason: hidden(workflow.value.reason, "-"),
          result: hidden(workflow.value.result, "-"),
          outcome: hidden(workflow.value.outcome, "unknown"),
        };
      // Validate each allowed metadata field independently: one content-derived/invalid
      // field must not discard an otherwise valid identity, deep link or lifecycle.
      const metadata = Object.fromEntries(
        Object.entries(SafeSessionMetadata.fields).flatMap(([key, schema]) => {
          // Decoding also drops fields that the schema of a nested record does not know.
          const field = Schema.decodeUnknownOption(schema)(value[key]);
          return Option.isSome(field) && field.value !== undefined ? [[key, field.value]] : [];
        }),
      );
      return { ...metadata, title };
    }
    let fields = Object.entries(value);
    const target = Schema.decodeUnknownOption(SessionPointer)(value.target);
    if (Option.isSome(target) && (yield* inputs.isRecipient(target.value.sessionId)))
      fields = fields.filter(([key]) => key !== "targetTitle");
    const entries = yield* Effect.forEach(fields, ([key, item]) =>
      safeCoordinatorProjection(item, keepsTitle).pipe(Effect.map((safe) => [key, safe] as const)),
    );
    return Object.fromEntries(entries);
  },
);
