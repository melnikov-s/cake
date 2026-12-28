import type { DragEvent } from "react";
import { serializeSessionReference } from "../../contracts/conversations/composer-references";

/** Tells a dragged session from other dragged text. Both formats hold the same reference. */
const sessionDragType = "application/x-cake-session";

export function startSessionDrag(event: DragEvent, sessionId: string, title: string) {
  const reference = serializeSessionReference(sessionId, title);
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData(sessionDragType, reference);
  // Editable fields accept only text natively, and show where it would land.
  event.dataTransfer.setData("text/plain", reference);
}

export const isSessionDrag = (event: DragEvent) =>
  event.dataTransfer.types.includes(sessionDragType);

export const droppedSessionReference = (event: DragEvent) =>
  event.dataTransfer.getData(sessionDragType);
