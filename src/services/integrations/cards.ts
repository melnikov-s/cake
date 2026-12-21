import { Effect } from "effect";
import type { SessionCard, SessionCards } from "../../contracts/conversations/session-card";
import type { NestedToolCall, UiPart } from "../../contracts/conversations/session-contract";
import type { SessionCardStorage } from "../storage/SessionCardStorage";

type ToolPart = Extract<UiPart, { kind: "tool" }>;

export const indexCards = (cards: readonly SessionCard[]): SessionCards =>
  new Map(cards.map((card) => [card.callId, card]));

function cardFields(card: SessionCard, sessionId: string) {
  if (card.kind === "interview")
    return {
      interview: { id: card.callId, sessionId, request: card.request },
      ...(card.result ? { interviewResult: card.result } : null),
    };
  const { pointer } = card;
  return {
    artifactId: pointer.lineageId,
    artifactRevision: pointer.revision,
    ...(pointer.presentation === "selected-revision"
      ? { artifactReference: pointer.exactRef }
      : null),
  };
}

const nestedRow = (call: NestedToolCall): ToolPart => ({
  id: call.id,
  kind: "tool",
  name: call.name,
  ...(call.command === undefined ? null : { command: call.command }),
  input: call.input,
  state: call.state,
});

/** Joins Cake's own records to the rows an integration shows for the same tool calls. A card
 * published inside a nested call gets its own row after the parent, as in Pi sessions. */
export function withCards(part: UiPart, cards: SessionCards, sessionId: string): UiPart[] {
  if (part.kind !== "tool" || !cards.size) return [part];
  const card = cards.get(part.id);
  return [
    card ? { ...part, ...cardFields(card, sessionId) } : part,
    ...(part.nestedCalls?.calls ?? []).flatMap((call) => {
      const nested = cards.get(call.id);
      return nested ? [{ ...nestedRow(call), ...cardFields(nested, sessionId) }] : [];
    }),
  ];
}

const callIds = (part: { kind: string; id: string; nestedCalls?: ToolPart["nestedCalls"] }) =>
  part.kind === "tool" ? [part.id, ...(part.nestedCalls?.calls ?? []).map((call) => call.id)] : [];

/** Cards a fork at `messageId` inherits: everything except calls shown after that message. */
export function cardsThrough(
  cards: SessionCards,
  parts: ReadonlyArray<Parameters<typeof callIds>[0] & { entryId?: string }>,
  messageId: string,
): SessionCard[] {
  const at = parts.findLastIndex((part) => part.entryId === messageId || part.id === messageId);
  const later = new Set(at < 0 ? [] : parts.slice(at + 1).flatMap(callIds));
  return [...cards.values()].filter((card) => !later.has(card.callId));
}

/** The newest published revision of each artifact, which is what a fork links. */
export function cardPointers(cards: readonly SessionCard[]) {
  const pointers = new Map<string, Extract<SessionCard, { kind: "artifact" }>["pointer"]>();
  for (const card of cards) {
    if (card.kind !== "artifact") continue;
    const current = pointers.get(card.pointer.lineageId);
    if (!current || card.pointer.revision > current.revision)
      pointers.set(card.pointer.lineageId, card.pointer);
  }
  return [...pointers.values()];
}

/** One open session's cards: saved before they show, so a card never outlives its proof. */
export const openSessionCards = Effect.fn("Integrations.openSessionCards")(function* (
  storage: SessionCardStorage["Service"],
  sessionId: string,
) {
  const cards = new Map(indexCards(yield* storage.get(sessionId)));
  const saved: SessionCards = cards;
  let recorded: (callId: string) => void = () => undefined;
  return {
    cards: saved,
    record: (card: SessionCard) =>
      storage.put(sessionId, [card]).pipe(
        Effect.andThen(
          Effect.sync(() => {
            cards.set(card.callId, card);
            recorded(card.callId);
          }),
        ),
      ),
    onRecorded(listener: (callId: string) => void) {
      recorded = listener;
    },
  };
});
export type OpenSessionCards = Effect.Success<ReturnType<typeof openSessionCards>>;
