import { Schema } from "effect";
import {
  MessageListInput,
  MessageReadInput,
  messageReadPresentation,
  ReadableMessageReference,
} from "./message-reference";

const entryId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

/** Read-only, bounded queries about one session. */
export const SessionInspectionQuery = Schema.Struct({
  /** Exact public source for user-opened session/worker originals. */
  ref: Schema.optionalKey(ReadableMessageReference),
  presentation: messageReadPresentation,
  kind: Schema.Literals([
    "context",
    "context-outline",
    "memory-detail",
    "usage",
    "commands",
    "pending",
    "messages-list",
    "messages-read",
  ]),
  entryId: Schema.optionalKey(entryId),
  branch: MessageListInput.fields.branch,
  roles: MessageListInput.fields.roles,
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: MessageListInput.fields.limit,
  maxChars: MessageReadInput.fields.maxChars,
});
export interface SessionInspectionQuery extends Schema.Schema.Type<typeof SessionInspectionQuery> {}

export const QueuedSessionCommand = Schema.Struct({
  command: Schema.String.check(
    Schema.isPattern(/^\/[a-zA-Z][a-zA-Z0-9:_-]*(?:[ \t][^\r\n]*)?$/),
    Schema.isMaxLength(262_144),
  ),
});
export interface QueuedSessionCommand extends Schema.Schema.Type<typeof QueuedSessionCommand> {}

export const QueuedSessionCommandReceipt = Schema.Struct({
  itemId: Schema.String.check(Schema.isUUID(4)),
  status: Schema.Literals(["queued"]),
});
export interface QueuedSessionCommandReceipt extends Schema.Schema.Type<
  typeof QueuedSessionCommandReceipt
> {}
