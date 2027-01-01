import { jsonObjectSchema, jsonValueSchema } from "../../contracts/serialization/json-contract";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  CakeChatCatalogQuery,
  CakeChatError,
  CakeChatPreview,
  CakeChatSummary,
  CakeChatStartInput,
  CakeChatTarget,
  CakeChatControlUpdate,
} from "../../contracts/cake-chats/cake-chat-data";
import {
  CakeChatCatalogUpdate,
  DiscussionCatalogUpdate,
} from "../../contracts/application/catalog-data";
import {
  CakeChatSideChatStartInput,
  DiscussionSessionAcceptedTurn,
  DiscussionThreadMetadata,
} from "../../contracts/discussion-sessions/discussion-session-data";
import {
  EphemeralInstruction,
  EphemeralInstructionChange,
} from "../../contracts/cake-chats/ephemeral-instructions";
import { TurnId } from "../../contracts/conversations/conversation-data";
import { RendererConnectionMiddleware } from "./RendererConnectionMiddleware";

export const CakeChatRpc = RpcGroup.make(
  Rpc.make("cakeChats.observeCatalog", {
    payload: CakeChatCatalogQuery,
    success: CakeChatCatalogUpdate,
    error: CakeChatError,
    stream: true,
  }),
  Rpc.make("cakeChats.lookup", {
    payload: { sessionId: CakeChatTarget.fields.sessionId },
    success: CakeChatSummary,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.inspect", {
    payload: { sessionId: CakeChatTarget.fields.sessionId },
    success: CakeChatPreview,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.callCakeOperation", {
    payload: {
      sessionId: CakeChatTarget.fields.sessionId,
      command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      input: jsonObjectSchema,
    },
    success: jsonValueSchema,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.open", {
    payload: CakeChatTarget,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.observeControls", {
    payload: CakeChatTarget,
    success: CakeChatControlUpdate,
    error: CakeChatError,
    stream: true,
  }),
  /** What is active in a permanent chat or in one of its side chats. */
  Rpc.make("cakeChats.observeEphemeralInstructions", {
    payload: { sessionId: CakeChatTarget.fields.sessionId },
    success: Schema.Array(EphemeralInstruction),
    error: CakeChatError,
    stream: true,
  }),
  Rpc.make("cakeChats.changeEphemeralInstructions", {
    payload: {
      sessionId: CakeChatTarget.fields.sessionId,
      change: EphemeralInstructionChange,
    },
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.start", {
    payload: CakeChatStartInput,
    success: TurnId,
    error: CakeChatError,
  }),
  /**
   * Side chats are Discussion Sessions branched from Cake Chat messages. Their
   * sidecar conversations and resolution use the shared `discussionSessions`
   * and `sessionChats` operations once they exist.
   */
  Rpc.make("cakeChats.observeSideChatMetadata", {
    payload: { sessionId: Schema.optionalKey(Schema.String) },
    success: Schema.Array(DiscussionThreadMetadata),
    error: CakeChatError,
    stream: true,
  }),
  Rpc.make("cakeChats.observeSideChats", {
    payload: { sessionId: Schema.optionalKey(Schema.String) },
    success: DiscussionCatalogUpdate,
    error: CakeChatError,
    stream: true,
  }),
  Rpc.make("cakeChats.startSideChat", {
    payload: CakeChatSideChatStartInput,
    success: DiscussionSessionAcceptedTurn,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.setUnread", {
    payload: { unread: Schema.Boolean, sessionId: Schema.optionalKey(Schema.String) },
    error: CakeChatError,
  }),
  /** Advisory: while the composer holds unsent text, interrupt-policy session results wait. */
  Rpc.make("cakeChats.setComposing", {
    payload: { composing: Schema.Boolean, sessionId: Schema.optionalKey(Schema.String) },
  }),
  /** Sent again while voice mode is on, because a window that is gone says nothing. */
  Rpc.make("cakeChats.reportVoice", {
    payload: {
      sessionId: Schema.String,
      /** One run of voice mode. */
      voiceId: Schema.String.check(Schema.isMaxLength(64)),
      /** `talking` also while an answer is due or plays. */
      report: Schema.Literals(["off", "quiet", "talking"]),
    },
  }),
  Rpc.make("cakeChats.respondControl", {
    payload: {
      controlRequestId: Schema.String.check(Schema.isUUID(4)),
      result: Schema.Json,
    },
    error: CakeChatError,
  }),
).middleware(RendererConnectionMiddleware);
