import type { UiPart } from "../../contracts/conversations/session-contract";
import { arrangeConversation, type ArrangedConversation } from "../../utils/agent-activity";
import { visibleTranscriptParts } from "../lib/visible-transcript-parts";

export interface SpeechVisibility extends Pick<
  ArrangedConversation,
  "surfaced" | "unplaced" | "lastInput"
> {
  /** What the chat has only inside a row of background work. */
  readonly minimized: ReadonlySet<string>;
}

/** What voice mode may speak follows from what the chat shows, so that the two never differ. */
export function speechVisibility(
  parts: readonly UiPart[],
  conversationId: string,
): SpeechVisibility {
  const { rows, surfaced, unplaced, lastInput } = arrangeConversation(
    visibleTranscriptParts(parts),
    conversationId,
  );
  const minimized = new Set(
    rows.flatMap((row) => (row.kind === "background-work" ? row.parts.map(({ id }) => id) : [])),
  );
  return { minimized, surfaced, unplaced, lastInput };
}
