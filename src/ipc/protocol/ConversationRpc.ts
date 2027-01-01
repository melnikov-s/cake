import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import {
  ConversationLifecycleUpdate,
  ConversationUpdate,
  SessionChatConfiguration,
  SessionChatError,
  SessionChatTarget,
} from "../../contracts/conversations/conversation-data";
import { CakeChatTarget } from "../../contracts/cake-chats/cake-chat-data";
import { ProjectSessionTarget } from "../../contracts/project-sessions/project-session-data";

/** Validated target needed to assemble the owning Cake Session runtime profile. */
const ConversationObservationTarget = Schema.TaggedUnion({
  AutomationSession: SessionChatTarget.fields,
  ProjectSession: {
    ...ProjectSessionTarget.fields,
    /** A renderer-known new identity may not have a Pi transcript yet. */
    allowCreate: Schema.optionalKey(Schema.Boolean),
    /** The configuration chosen for a new identity; Pi needs a model to start it. */
    configuration: Schema.optionalKey(SessionChatConfiguration),
  },
  CakeChatSession: CakeChatTarget.fields,
});

export const ConversationRpc = RpcGroup.make(
  Rpc.make("conversations.observeLifecycle", {
    payload: ConversationObservationTarget,
    success: ConversationLifecycleUpdate,
    error: SessionChatError,
    stream: true,
  }),
  Rpc.make("conversations.observe", {
    payload: ConversationObservationTarget,
    success: ConversationUpdate,
    error: SessionChatError,
    stream: true,
  }),
);
