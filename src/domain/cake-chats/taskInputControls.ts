import { Effect, Schema } from "effect";
import { messageRefsSchema } from "../../contracts/conversations/message-reference";
import { appendMessageReferences } from "../../contracts/conversations/message-reference-forwarding";
import { inputRefsSchema } from "../../contracts/conversations/task-input";
import { SessionMessageDeliveryOptions } from "../../contracts/conversations/session-message-delivery";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { jsonObjectSchema, type JsonValue } from "../../contracts/serialization/json-contract";

const ForwardArguments = Schema.Struct({
  messageRefs: messageRefsSchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  inputRefs: inputRefsSchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  sessionId: Schema.optionalKey(Schema.String),
});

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
