import { Effect } from "effect";
import type { SessionCard, SessionCards } from "../../contracts/conversations/session-card";
import type {
  ConversationSnapshot,
  NestedToolCall,
  UiPart,
} from "../../contracts/conversations/session-contract";
import type { IntegrationPart, IntegrationSnapshot } from "../../integration-sdk";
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

const callIds = (part: IntegrationPart) =>
  part.kind === "tool" ? [part.id, ...(part.nestedCalls?.calls ?? []).map((call) => call.id)] : [];

type Page = Pick<IntegrationSnapshot, "parts" | "cursor">;

/**
 * Cards a fork at `messageId` inherits: everything except calls shown after that message.
 * Reads back through older pages until it finds the message. If it never does, which calls
 * came later is unknown, so the fork inherits none.
 */
export async function cardsThrough(
  cards: SessionCards,
  messageId: string,
  newest: Page | undefined,
  older?: (cursor: string) => Promise<Page>,
): Promise<SessionCard[]> {
  const later = new Set<string>();
  const read = new Set<string>();
  let page = newest;
  while (page) {
    const parts = page.parts ?? [];
    const at = parts.findLastIndex(
      (part) => part.id === messageId || ("entryId" in part && part.entryId === messageId),
    );
    for (const id of parts.slice(at + 1).flatMap(callIds)) later.add(id);
    if (at >= 0) return [...cards.values()].filter((card) => !later.has(card.callId));
    const { cursor } = page;
    if (!older || cursor === undefined || read.has(cursor)) break;
    read.add(cursor);
    page = await older(cursor);
  }
  return [];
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

/** Cards only decorate a conversation, so a damaged record must not lock it. Artifact cleanup
 * reads the records itself and still refuses to run past one it cannot read. */
export const loadSessionCards = Effect.fn("Integrations.loadSessionCards")(function* (
  storage: SessionCardStorage["Service"] | undefined,
  sessionId: string,
) {
  if (!storage) return { cards: indexCards([]) };
  return yield* storage.get(sessionId).pipe(
    Effect.map((cards): LoadedCards => ({ cards: indexCards(cards) })),
    Effect.catch((error) =>
      Effect.logError("Session cards are unreadable", error).pipe(
        Effect.as<LoadedCards>({ cards: indexCards([]), issue: error.message }),
      ),
    ),
  );
});
interface LoadedCards {
  readonly cards: SessionCards;
  /** Why the saved cards are missing. */
  readonly issue?: string;
}

/** Says why cards are missing, after row `after`, or first when that row is on an older page. */
export function withCardWarning(
  snapshot: ConversationSnapshot,
  issue: string,
  after: string | undefined,
): ConversationSnapshot {
  const at = snapshot.parts.findIndex((part) => part.id === after) + 1;
  const warning: UiPart = {
    kind: "notice",
    id: "cake-session-cards-unreadable",
    tone: "warning",
    title: "Questions, visuals and widgets are missing",
    detail: `Cake could not read its record of them for this conversation. New ones will disappear when it closes. ${issue}`,
  };
  return { ...snapshot, parts: snapshot.parts.toSpliced(at, 0, warning) };
}

/** One open session's cards: saved before they show, so a card never outlives its proof. */
export const openSessionCards = Effect.fn("Integrations.openSessionCards")(function* (
  storage: SessionCardStorage["Service"],
  sessionId: string,
) {
  const loaded = yield* loadSessionCards(storage, sessionId);
  const cards = new Map(loaded.cards);
  const saved: SessionCards = cards;
  let recorded: (callId: string) => void = () => undefined;
  return {
    cards: saved,
    ...(loaded.issue === undefined ? null : { issue: loaded.issue }),
    record: (card: SessionCard) =>
      storage.put(sessionId, [card]).pipe(
        // A damaged record is evidence cleanup needs, so it is never replaced. The user has
        // been told that new cards last only until this session closes.
        Effect.catch((error) => (loaded.issue === undefined ? Effect.fail(error) : Effect.void)),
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
