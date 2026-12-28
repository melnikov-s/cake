import type { UiPart } from "../../contracts/conversations/session-contract";
import { describeError } from "./error-details";

const MAX_CONTENT = 20_000;

/** What the user can open and copy for an item that Cake could not show. The content is JSON. */
export function transcriptItemErrorDetails(
  error: Error,
  sessionId: string,
  partId: string | undefined,
  content: string,
) {
  return describeError(
    error,
    [
      `Conversation: ${sessionId}`,
      ...(partId === undefined ? [] : [`Item: ${partId}`]),
      `Content: ${content.length > MAX_CONTENT ? `${content.slice(0, MAX_CONTENT)}…` : content}`,
    ].join("\n"),
  ).details;
}

export const transcriptItemErrorTitle = (kind: string | undefined) =>
  kind === "text" ? "This message could not be shown" : "This item could not be shown";

/** Takes the place of an item that Cake could not read. */
export function transcriptItemErrorPart(
  id: string,
  error: Error,
  sessionId: string,
  kind: string | undefined,
  content: string,
): UiPart {
  // Every snapshot makes this part again, so it must not hold a stack that differs each time.
  const { name, message } = error;
  const stable = Object.assign(new Error(message), { name, stack: `${name}: ${message}` });
  return {
    id,
    kind: "notice",
    tone: "error",
    itemError: true,
    title: transcriptItemErrorTitle(kind),
    detail: transcriptItemErrorDetails(stable, sessionId, id, content),
  };
}
