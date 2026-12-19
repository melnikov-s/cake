import { Effect, Option, Schema } from "effect";
import { parseSubagentLink } from "../../contracts/subagents/subagent-reference";
import { describeSubagentOriginal } from "./messageReferences";
import {
  MessageListResult,
  messageNavigationTarget,
  messageRefsSchema,
} from "../../contracts/conversations/message-reference";
import * as discussionSessionReferences from "../discussion-sessions/discussionSessionReferences";
import {
  isCakeChatSessionId,
  cakeChatSideChatConversationId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import { listOriginals } from "../../services/integrations/history-sources";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import { jsonObjectSchema, type JsonValue } from "../../contracts/serialization/json-contract";

export const describeMessageReferences = Effect.fn("MessageReferences.describeForwarded")(
  function* (references: readonly string[]) {
    const refs = yield* Schema.decodeUnknownEffect(messageRefsSchema)(references);
    return yield* Effect.forEach(refs, (ref) =>
      Effect.gen(function* () {
        if (parseSubagentLink(ref)?.messageId) return yield* describeSubagentOriginal(ref);
        const target = messageNavigationTarget(ref);
        const query = {
          kind: "messages-list",
          branch: "all",
          entryId: target.messageId,
          limit: 1,
        } as const;
        const page = yield* Schema.decodeUnknownEffect(MessageListResult)(
          yield* Effect.gen(function* () {
            if (cakeChatSideChatConversationId(target.sessionId) !== undefined)
              return yield* discussionSessionReferences.inspectMessages(target.sessionId, query);
            const sessions = yield* CakeSessionRuntimes;
            if (isCakeChatSessionId(target.sessionId))
              return yield* (yield* sessions.acquireSession(target.sessionId)).inspectSession(
                query,
              );
            const location = yield* findLocation({ sessionId: target.sessionId });
            const source = {
              sessionId: target.sessionId,
              workingDirectory: location.workingDirectory,
              sessionDirectory: location.sessionDirectory,
            };
            // An active unbound session can contain live entries not yet flushed. Otherwise
            // use the owner's metadata API without bringing up a runtime to forward a link.
            const storage = yield* Effect.serviceOption(SessionBindingStorage);
            const bound = Option.isSome(storage) && (yield* storage.value.get(target.sessionId));
            if (!bound && (yield* sessions.hasCurrent(source)))
              return yield* (yield* sessions.acquireCurrent(source)).inspectSession(query);
            return yield* listOriginals(source, {
              sessionId: target.sessionId,
              branch: query.branch,
              entryId: query.entryId,
              limit: query.limit,
            });
          }),
        );
        const metadata = page.messages.find((message) => message.entryId === target.messageId);
        if (!metadata)
          return yield* new SessionChatError({
            operation: "messages.forward",
            message: "The referenced message does not exist",
          });
        return metadata;
      }),
    );
  },
);

/** Forwarding validates selected identities against source metadata, without opening message bodies. */
export const validateMessageReferenceControl = Effect.fn("MessageReferences.validateForward")(
  function* (invocation: { readonly name: string; readonly arguments: JsonValue }) {
    if (invocation.name !== "sessions.create" && invocation.name !== "sessions.send") return;
    const args = yield* Schema.decodeUnknownEffect(jsonObjectSchema)(invocation.arguments);
    const selected = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ messageRefs: Schema.optionalKey(messageRefsSchema) }),
    )(args);
    if (selected.messageRefs?.length) yield* describeMessageReferences(selected.messageRefs);
  },
);
