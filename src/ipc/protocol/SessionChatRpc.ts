import {
  ChatMessagePage,
  ChatSubjectId,
  ChatSubjects,
} from "../../contracts/cake-chats/chat-memory";
import {
  AttachmentReadInput,
  AttachmentDisplayContent,
} from "../../contracts/conversations/attachment-reference-control";
import { Schema } from "effect";
import { ChatSectionIndex } from "../../contracts/cake-chats/chat-sections";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  QueuedSessionCommand,
  QueuedSessionCommandReceipt,
  SessionInspectionQuery,
} from "../../contracts/conversations/session-query-data";
import { BackgroundWork, stopWorkField } from "../../contracts/conversations/background-work";
import { confirmSharedRunField } from "../../contracts/conversations/shared-run";
import { TurnStop } from "../../contracts/conversations/turn-stop";
import { jsonValueSchema } from "../../contracts/serialization/json-contract";
import {
  ConversationFilePage,
  ConversationFileSearch,
  ConversationHistoryPage,
  MessageDelivery,
  QueuedConversationMessages,
  SessionChatConfiguration,
  SessionChatError,
  SessionChatPromptInput,
  SessionChatTarget,
  TurnId,
} from "../../contracts/conversations/conversation-data";

/** Conversation behavior shared by every primary Project Session and Cake Chat. */
export const SessionChatRpc = RpcGroup.make(
  Rpc.make("sessionChats.prompt", {
    payload: SessionChatPromptInput,
    success: TurnId,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.steer", {
    payload: SessionChatPromptInput,
    success: TurnId,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.followUp", {
    payload: SessionChatPromptInput,
    success: TurnId,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.checkMessage", {
    payload: {
      ...SessionChatTarget.fields,
      messageId: Schema.String.check(Schema.isUUID(4)),
    },
    success: MessageDelivery,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.withdrawMessage", {
    payload: {
      ...SessionChatTarget.fields,
      messageId: Schema.String.check(Schema.isUUID(4)),
    },
    success: MessageDelivery,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.abort", {
    payload: { ...SessionChatTarget.fields, stop: TurnStop, ...confirmSharedRunField },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.stopAfterStep", {
    payload: { ...SessionChatTarget.fields, stop: Schema.Boolean, ...confirmSharedRunField },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.history", {
    payload: {
      ...SessionChatTarget.fields,
      cursor: Schema.String.check(Schema.isMaxLength(8_192)),
    },
    success: ConversationHistoryPage,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.findFiles", {
    payload: ConversationFileSearch,
    success: ConversationFilePage,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.chatSections", {
    payload: SessionChatTarget,
    success: ChatSectionIndex,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.chatSubjects", {
    payload: {
      ...SessionChatTarget.fields,
      limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
    },
    success: ChatSubjects,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.subjectMessages", {
    payload: {
      ...SessionChatTarget.fields,
      subjectId: ChatSubjectId,
      linkedSessionId: Schema.optionalKey(SessionChatTarget.fields.sessionId),
      before: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
    },
    success: ChatMessagePage,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.setQueuePaused", {
    payload: { ...SessionChatTarget.fields, paused: Schema.Boolean },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.listQueuedMessages", {
    payload: SessionChatTarget,
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.reorderQueuedMessage", {
    payload: {
      ...SessionChatTarget.fields,
      itemId: Schema.String.check(Schema.isUUID(4)),
      position: Schema.Int.check(Schema.isGreaterThan(0)),
    },
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.clearQueue", {
    payload: SessionChatTarget,
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.cancelSteering", {
    payload: SessionChatTarget,
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.updateQueuedMessage", {
    payload: { ...SessionChatTarget.fields, partId: Schema.String, text: Schema.String },
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.removeQueuedMessage", {
    payload: { ...SessionChatTarget.fields, partId: Schema.String },
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.steerQueuedMessage", {
    payload: { ...SessionChatTarget.fields, partId: Schema.String },
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.sendQueuedMessageNow", {
    payload: {
      ...SessionChatTarget.fields,
      partId: Schema.optionalKey(Schema.String),
      ...confirmSharedRunField,
    },
    success: QueuedConversationMessages,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.queueCommand", {
    payload: { ...SessionChatTarget.fields, ...QueuedSessionCommand.fields },
    success: QueuedSessionCommandReceipt,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.readAttachment", {
    payload: { ...SessionChatTarget.fields, ...AttachmentReadInput.fields },
    success: AttachmentDisplayContent,
    error: SessionChatError,
  }),
  /** A Cake link that has short IDs, with full ones. Only the backend knows every session. */
  Rpc.make("sessionChats.fullLink", {
    payload: { href: Schema.String.check(Schema.isMaxLength(4_096)) },
    success: Schema.String,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.inspect", {
    payload: { ...SessionChatTarget.fields, ...SessionInspectionQuery.fields },
    success: jsonValueSchema,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.compact", {
    payload: { ...SessionChatTarget.fields, instructions: Schema.optional(Schema.String) },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.editMessage", {
    payload: { ...SessionChatPromptInput.fields, entryId: Schema.String },
    success: TurnId,
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.setUserMessageMarkdown", {
    payload: {
      ...SessionChatTarget.fields,
      entryId: Schema.String,
      renderAsMarkdown: Schema.Boolean,
    },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.applyConfiguration", {
    payload: {
      ...SessionChatTarget.fields,
      ...stopWorkField,
      configuration: SessionChatConfiguration,
    },
    success: Schema.UndefinedOr(BackgroundWork),
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.setModel", {
    payload: {
      ...SessionChatTarget.fields,
      ...stopWorkField,
      provider: Schema.String,
      modelId: Schema.String,
    },
    success: Schema.UndefinedOr(BackgroundWork),
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.setThinkingLevel", {
    payload: { ...SessionChatTarget.fields, level: SessionChatConfiguration.fields.thinkingLevel },
    error: SessionChatError,
  }),
  Rpc.make("sessionChats.setFastMode", {
    payload: { ...SessionChatTarget.fields, enabled: Schema.Boolean },
    error: SessionChatError,
  }),
);
