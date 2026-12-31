import type { UiPart } from "../../contracts/conversations/session-contract";
import { incomingMessageReferences } from "./incoming-message-references";

/** The transcript without waiting messages and second copies of a message. */
export function visibleTranscriptParts(input: readonly UiPart[]) {
  const parts = input.filter(
    (part) =>
      part.kind !== "text" ||
      (part.deliveryState !== "queued" && part.deliveryState !== "steering"),
  );
  const incoming = incomingMessageReferences(parts);
  const deliveries = new Set<string>();
  return parts.filter((part) => {
    // Keep the Pi receipt in history, but do not mount a second source surface.
    if (part.kind === "tool" && part.messageReference && incoming.has(part.messageReference))
      return false;
    if (part.kind !== "text" || !part.crossSession) return true;
    const id = part.crossSession.messageId;
    if (deliveries.has(id)) return false;
    deliveries.add(id);
    return true;
  });
}
