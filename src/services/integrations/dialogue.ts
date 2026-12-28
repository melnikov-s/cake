import type { InternalInput } from "../../contracts/conversations/internal-input";
import type { OriginalInput } from "../../contracts/conversations/original-input";
import type { IntegrationSnapshot } from "../../integration-sdk";
import { integrationMessages } from "./projection";

/** Only committed, public prose. IDs belong to the integration, not to the presentation. */
export interface DialogueEntry {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly timestamp: number;
  readonly text: string;
  readonly turnId?: string;
  readonly interim?: true;
  readonly internal?: InternalInput;
  /** What the user said before Cake cleaned it up, if `internal` is not known any more. */
  readonly original?: OriginalInput;
}

export interface SessionDialogue {
  readonly integration: string;
  readonly title?: string;
  readonly entries: readonly DialogueEntry[];
}

/** Filter native originals by the integration's history boundary and completion signals. */
export function integrationDialogue(
  snapshot: IntegrationSnapshot,
  fallbackTimestamp: number,
  offset = 0,
  forkThrough?: string,
): DialogueEntry[] {
  const messages = integrationMessages(snapshot);
  const through = forkThrough
    ? (snapshot.parts?.findLastIndex((part) => part.id === forkThrough) ?? -1)
    : -1;
  const excluded = new Set<string>();
  const turns = new Map<string, string>();
  const last = messages.at(-1);
  let streaming = snapshot.streaming;
  for (const [index, part] of (snapshot.parts ?? []).entries()) {
    if (part.kind !== "text") continue;
    const id = part.entryId ?? part.id;
    if (
      part.originalHistory ||
      index <= through ||
      part.status === "streaming" ||
      ("deliveryState" in part && part.deliveryState) ||
      ("pendingIncoming" in part && part.pendingIncoming)
    )
      excluded.add(id);
    if (part.role === "user" && part.turnId) turns.set(id, part.turnId);
    if (part.status === "complete" && id === last?.id) streaming = false;
  }
  return messages.slice(offset).flatMap((message): DialogueEntry[] => {
    const { id, role, text, timestamp } = message;
    if (
      (role !== "assistant" && role !== "user") ||
      excluded.has(id) ||
      (role === "assistant" && streaming && message === last)
    )
      return [];
    const turnId = message.turnId ?? turns.get(id);
    return [
      {
        id,
        role,
        text,
        timestamp: timestamp ?? fallbackTimestamp,
        ...(turnId ? { turnId } : null),
      },
    ];
  });
}
