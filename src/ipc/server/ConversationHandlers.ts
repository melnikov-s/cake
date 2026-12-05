import { Stream } from "effect";
import * as cakeChatOperations from "../../domain/cake-chats/cakeChatOperations";
import type { CakeChatRuntimeConfiguration } from "../../services/pi-durable/CakeChatConfiguration";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import * as projectSessionOperations from "../../domain/project-sessions/projectSessionOperations";
import * as automationRuns from "../../domain/automations/automationRuns";
import { ConversationRpc } from "../protocol/ConversationRpc";

const asError = (operation: string) =>
  Stream.mapError(
    (cause: unknown) =>
      new SessionChatError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  );

export const makeConversationHandlers = (configuration: CakeChatRuntimeConfiguration) =>
  ConversationRpc.of({
    "conversations.observeLifecycle": (target) =>
      (target._tag === "AutomationSession"
        ? Stream.unwrap(automationRuns.observeLifecycle(target.sessionId))
        : target._tag === "ProjectSession"
          ? Stream.unwrap(
              projectSessionOperations.observeLifecycle(
                target,
                target.allowCreate,
                target.configuration,
              ),
            )
          : Stream.unwrap(cakeChatOperations.observeLifecycle(target, configuration))
      ).pipe(asError("observeLifecycle")),
    "conversations.observe": (target) =>
      target._tag === "AutomationSession"
        ? Stream.unwrap(automationRuns.observeConversation(target.sessionId)).pipe(
            asError("observeAutomationSession"),
          )
        : target._tag === "ProjectSession"
          ? Stream.unwrap(
              projectSessionOperations.observeConversation(
                target,
                target.allowCreate,
                target.configuration,
              ),
            ).pipe(asError("observeProjectSession"))
          : Stream.unwrap(cakeChatOperations.observeConversation(target, configuration)).pipe(
              asError("observeCakeChatSession"),
            ),
  });
