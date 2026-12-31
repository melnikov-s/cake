import type {
  ConversationDelivery,
  ConversationDeliveryInput,
} from "../stores/ConversationDeliveryStore";
import type { OutgoingMessage } from "../stores/MessageOutboxStore";

/** The transport and replay record use the same admission decision and input. */
export function sessionMessage(input: ConversationDeliveryInput, delivery: ConversationDelivery) {
  const operation: "prompt" | "steer" | "followUp" =
    delivery === "follow-up" ? "followUp" : delivery;
  return {
    operation,
    input: {
      sessionId: input.sessionId,
      text: input.text,
      attachments: input.attachments,
      ...(input.original === undefined ? null : { original: input.original }),
      renderUserMessageAsMarkdown: input.renderUserMessageAsMarkdown,
      responseMode: input.responseMode ?? "text",
      ...(input.selectedTodoId === undefined ? null : { selectedTodoId: input.selectedTodoId }),
      ...(input.openSubjectId === undefined ? null : { openSubjectId: input.openSubjectId }),
      ...(input.clientId === undefined ? null : { clientId: input.clientId }),
      ...(input.skipPausedQueue && delivery === "prompt" ? { skipPausedQueue: true } : null),
      ...(input.reviewContext === undefined ? null : { reviewContext: input.reviewContext }),
      ...(input.artifactPresentation === undefined
        ? null
        : { artifactPresentation: input.artifactPresentation }),
      ...(input.presentationMode === undefined
        ? null
        : { presentationMode: input.presentationMode }),
    },
  };
}

export function queuedMessage(
  input: ConversationDeliveryInput,
  delivery: ConversationDelivery,
): OutgoingMessage {
  const message = sessionMessage(input, delivery);
  return {
    operation: `sessionChats.${message.operation}`,
    sessionId: input.sessionId,
    input: message.input,
  };
}

export function heldPrompt(sessionId: string, input: OutgoingMessage["input"]): OutgoingMessage {
  return { operation: "sessionChats.prompt", sessionId, input };
}

export function heldEdit(
  input: Omit<ConversationDeliveryInput, "delivery"> & { entryId: string },
): OutgoingMessage {
  return { operation: "sessionChats.editMessage", sessionId: input.sessionId, input };
}

export function restoredDelivery(
  operation: OutgoingMessage["operation"],
): ConversationDelivery | undefined {
  if (operation === "discussionSessions.start" || operation === "cakeChats.startSideChat")
    return undefined;
  return operation === "sessionChats.steer"
    ? "steer"
    : operation === "sessionChats.followUp"
      ? "follow-up"
      : "prompt";
}
