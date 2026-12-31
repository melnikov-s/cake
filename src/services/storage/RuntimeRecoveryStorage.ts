import { Context, Effect, Layer, Path, Schema } from "effect";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { InternalInput } from "../../contracts/conversations/internal-input";
import { attachmentSchema } from "../../contracts/conversations/session-contract";
import { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import { makeRecoveryRecordFiles } from "./internal/recoveryRecordFiles";

/** A mode Cake no longer has must not make every recovery record unreadable. */
const SavedPresentationMode = ProjectSessionPresentationMode.pipe(
  Schema.catchDecoding(() => Effect.succeedSome("normal" as const)),
);

/** Durable handoff intent for an unconsumed or active input, not transcript history. */
export const RuntimeRecoveryInput = Schema.Struct({
  turnId: Schema.String,
  text: Schema.String,
  delivery: Schema.Literals(["prompt", "steer", "follow-up"]),
  attachments: Schema.Array(attachmentSchema),
  markdown: Schema.Boolean,
  internal: Schema.optionalKey(InternalInput),
  presentationMode: Schema.optionalKey(SavedPresentationMode),
  responseMode: Schema.optionalKey(ConversationResponseMode),
  automaticTitle: Schema.optionalKey(Schema.Boolean),
});
export interface RuntimeRecoveryInput extends Schema.Schema.Type<typeof RuntimeRecoveryInput> {}

export const RuntimeRecoveryRecord = Schema.Struct({
  sessionId: Schema.String,
  workingDirectory: Schema.String,
  sessionDirectory: Schema.String,
  profile: Schema.Literals([
    "ProjectSession",
    "CakeChatSession",
    "ChatSourceSession",
    "SubagentSession",
    "AutomationSession",
  ]),
  /** Custom integration that owns these inputs; absent for local Pi handoffs. */
  integration: Schema.optionalKey(Schema.String),
  transcriptPersisted: Schema.Boolean,
  inputs: Schema.Array(RuntimeRecoveryInput),
  state: Schema.Literals(["active", "blocked", "complete", "failed", "stopped"]),
  issue: Schema.optionalKey(Schema.String),
  /** The user paused Pi's queue while it worked. What had not started by then waits after a restart. */
  queuePaused: Schema.optionalKey(Schema.Literal(true)),
  /** What the agent left running after its turn. It is lost if the program ended first. */
  background: Schema.optionalKey(Schema.Literals(["running", "lost"])),
  lastCompletedAt: Schema.optionalKey(Schema.Number),
  deliveredDigestIds: Schema.optionalKey(Schema.Array(Schema.String)),
  canceledInputIds: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Message identity retained after Stop consumes the executing input. No transcript text. */
  canceledRequests: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        turnId: Schema.String,
        messageId: Schema.String,
        threadId: Schema.String,
        senderSessionId: Schema.String,
      }),
    ),
  ),
  /** Unconsumed drafts withdrawn by human Resolve. Never a source for restart or admission. */
  withdrawnInputs: Schema.optionalKey(Schema.Array(RuntimeRecoveryInput)),
});
export interface RuntimeRecoveryRecord extends Schema.Schema.Type<typeof RuntimeRecoveryRecord> {}

/** How the last turn ended, as far as the record still tells after a restart. */
export const savedTurnOutcome = ({ state }: RuntimeRecoveryRecord) =>
  state === "complete" || state === "failed"
    ? state
    : state === "stopped"
      ? ("aborted" as const)
      : undefined;

export function canceledRequests(
  record: RuntimeRecoveryRecord,
  inputs: readonly RuntimeRecoveryInput[],
) {
  const receipts = inputs.flatMap(({ text, turnId }) => {
    const message = parseCrossSessionMessage(text)?.metadata;
    return message?.expectsResponse && !message.generatedNotice && !message.replyToMessageId
      ? [
          {
            turnId,
            messageId: message.messageId,
            threadId: message.threadId,
            senderSessionId: message.sender.sessionId,
          },
        ]
      : [];
  });
  return receipts.length
    ? { canceledRequests: [...(record.canceledRequests ?? []), ...receipts] }
    : {};
}

export class RuntimeRecoveryStorageError extends Schema.TaggedError<RuntimeRecoveryStorageError>()(
  "RuntimeRecoveryStorageError",
  { operation: Schema.String, message: Schema.String },
) {}

export class RuntimeRecoveryStorage extends Context.Service<
  RuntimeRecoveryStorage,
  {
    readonly list: () => Effect.Effect<
      ReadonlyArray<RuntimeRecoveryRecord>,
      RuntimeRecoveryStorageError
    >;
    readonly get: (
      sessionId: string,
    ) => Effect.Effect<RuntimeRecoveryRecord | undefined, RuntimeRecoveryStorageError>;
    readonly update: (
      record: RuntimeRecoveryRecord,
    ) => Effect.Effect<void, RuntimeRecoveryStorageError>;
    readonly remove: (sessionId: string) => Effect.Effect<void, RuntimeRecoveryStorageError>;
  }
>()("cake/services/storage/RuntimeRecoveryStorage") {}

const Document = Schema.Struct({ version: Schema.Literal(1), data: RuntimeRecoveryRecord });
const JsonDocument = Schema.fromJsonString(Document);

/** Pi remains transcript authority. One session's admission never rewrites another's journal. */
export const makeRuntimeRecoveryStorageLive = (stateDirectory: string) =>
  Layer.effect(
    RuntimeRecoveryStorage,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const records = yield* makeRecoveryRecordFiles({
        directory: path.join(stateDirectory, "recovery-intents"),
        idOf: (record: RuntimeRecoveryRecord) => record.sessionId,
        decode: (content) =>
          Schema.decodeUnknownEffect(JsonDocument)(content).pipe(
            Effect.map((document) => document.data),
          ),
        encode: (record) => Schema.encodeEffect(JsonDocument)({ version: 1, data: record }),
        onError: (operation, file, cause) =>
          new RuntimeRecoveryStorageError({
            operation,
            message: `Cannot ${operation} recovery metadata at ${file}: ${String(cause)}. ${
              operation === "encode"
                ? "The proposed recovery metadata is invalid; existing recovery metadata has not been replaced. Report this application error with its schema path; restoring the file will not fix it."
                : operation === "decode"
                  ? "The saved recovery metadata could not be decoded. Preserve this file and repair it or restore a valid backup before retrying."
                  : "Check filesystem access and available disk space before trying to save recovery metadata again."
            } The saved Pi transcript has not been replaced.`,
          }),
      });
      return RuntimeRecoveryStorage.of(records);
    }),
  );
