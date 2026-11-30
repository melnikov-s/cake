import { encodeCrossSessionMessage } from "../conversations/cross-session-message";

/** The parent receives a normal routed Pi message, never bare composer input. */
export function reviewFeedbackMessage(reviewSessionId: string, text: string) {
  const messageId = crypto.randomUUID();
  return encodeCrossSessionMessage(text, {
    version: 1,
    messageId,
    threadId: messageId,
    sequence: 1,
    expectsResponse: false,
    resultDelivery: "ignore",
    sender: { kind: "project-session", sessionId: reviewSessionId, title: "Review Chat" },
  });
}
