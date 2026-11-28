import { jsonObjectSchema, jsonValueSchema } from "../../contracts/serialization/json-contract";
import {
  TutorDiagnosticStart,
  TutorDiagnosticStatus,
  TutorItemId,
  TutorLesson,
  TutorPdfChunk,
  TutorSelection,
  TutorState,
} from "../../contracts/tutor/tutor-state";
import { AssistantContext } from "../../contracts/cake-chats/assistant-context";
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
import { RequestInspectionResult } from "../../contracts/conversations/request-inspection";
import {
  CakeChatCatalogUpdate,
  DiscussionCatalogUpdate,
} from "../../contracts/application/catalog-data";
import {
  CakeChatSideChatStartInput,
  DiscussionSessionAcceptedTurn,
  DiscussionThreadMetadata,
} from "../../contracts/discussion-sessions/discussion-session-data";
import { TurnId } from "../../contracts/conversations/conversation-data";
import { RendererConnectionMiddleware } from "./RendererConnectionMiddleware";

export const CakeChatRpc = RpcGroup.make(
  Rpc.make("cakeChats.tutorImportPdf", {
    payload: {},
    success: Schema.NullOr(TutorState),
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.tutorPdfChunk", {
    payload: { bookId: TutorItemId, offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) },
    success: TutorPdfChunk,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.tutorSelect", {
    payload: TutorSelection,
    success: TutorState,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.tutorDiagnosticStatus", {
    payload: TutorLesson,
    success: TutorDiagnosticStatus,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.tutorStartDiagnostic", {
    payload: TutorDiagnosticStart,
    success: Schema.Boolean,
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.observeTutor", {
    payload: {},
    success: TutorState,
    error: CakeChatError,
    stream: true,
  }),
  Rpc.make("cakeChats.assistantContext", {
    payload: { context: Schema.NullOr(AssistantContext) },
    error: CakeChatError,
  }),
  Rpc.make("cakeChats.requestInspection", {
    payload: {
      sessionId: CakeChatTarget.fields.sessionId,
      action: Schema.Literals(["history", "payload", "clear"]),
      id: Schema.optionalKey(Schema.String),
    },
    success: RequestInspectionResult,
    error: CakeChatError,
  }),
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
  Rpc.make("cakeChats.respondControl", {
    payload: {
      controlRequestId: Schema.String.check(Schema.isUUID(4)),
      result: Schema.Json,
    },
    error: CakeChatError,
  }),
).middleware(RendererConnectionMiddleware);
