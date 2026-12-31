import { Effect, Option, Schema } from "effect";
import {
  originalInputOf,
  widgetMessageOf,
  type InternalInput,
} from "../../contracts/conversations/internal-input";
import {
  inputCardId,
  type InputOrigin,
  type SessionCard,
  type SessionCards,
} from "../../contracts/conversations/session-card";
import type {
  ConversationSnapshot,
  NestedToolCall,
  UiPart,
} from "../../contracts/conversations/session-contract";
import {
  sessionDigestParts,
  sessionNotificationEntries,
} from "../../contracts/cake-chats/session-digest-reminder";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { passiveNoticePartId } from "../../contracts/conversations/passive-notice";
import { showResultCommand } from "../../contracts/conversations/show-result";
import { pendingReportBody } from "../../contracts/conversations/reference-notification";
import { updateBatchTitle } from "../../contracts/conversations/update-batch";
import { SubagentReportOrigin } from "../../contracts/subagents/subagent-data";
import { splitContextReminders } from "../pi/runtime/session-context-reminders";
import type { IntegrationPart, IntegrationSnapshot } from "../../integration-sdk";
import { agentUpdatePart, internalInputPart } from "../pi/runtime/internal-input-projection";
import type { SessionCardStorage } from "../storage/SessionCardStorage";

type ToolPart = Extract<UiPart, { kind: "tool" }>;
type TextPart = Extract<UiPart, { kind: "text" }>;
type MessageCard = Extract<SessionCard, { kind: "input" | "original" | "widget-message" }>;
type ToolCard = Exclude<SessionCard, MessageCard>;
const isMessageCard = (card: SessionCard): card is MessageCard =>
  card.kind === "input" || card.kind === "original" || card.kind === "widget-message";
const decodeReport = Schema.decodeUnknownOption(SubagentReportOrigin);

export const indexCards = (cards: readonly SessionCard[]): SessionCards =>
  new Map(cards.map((card) => [card.callId, card]));

function inputOrigin(text: string, internal: InternalInput | undefined): InputOrigin | undefined {
  switch (internal?._tag) {
    case "SubagentCompletion": {
      const report = Option.getOrUndefined(decodeReport(internal.details));
      return report && { _tag: "SubagentCompletion", report };
    }
    case "AgentUpdate": {
      const { text: said, source } = internal.update;
      const start = text.indexOf(said);
      return start < 0
        ? { _tag: "AgentUpdate", source, start: 0, end: text.length }
        : { _tag: "AgentUpdate", source, start, end: start + said.length };
    }
    case "WorkboardDelivery":
      return internal;
    case "UpdateBatch":
      return {
        _tag: "UpdateBatch",
        reports: [
          ...(internal.updates ?? []).map(({ id, source }) => ({ id, source })),
          ...[...(internal.reportNotices ?? []), ...internal.notices].map(
            ({ id, crossSession }) => ({
              id,
              ...(crossSession?.sourceMessageRef
                ? { sourceMessageRef: crossSession.sourceMessageRef }
                : null),
            }),
          ),
        ].flatMap((report) => {
          const place = pendingReportBody(text, report.id);
          return place ? [{ ...report, ...place }] : [];
        }),
      };
    default:
      return undefined;
  }
}

/** The record of a message that Cake sends by itself, of what the user said before cleanup, or of the
 * widget that wrote it. */
export function inputCard(input: {
  readonly turnId: string;
  readonly text: string;
  readonly internal?: InternalInput;
}): SessionCard | undefined {
  const callId = inputCardId(input.turnId);
  const original = originalInputOf(input.internal);
  if (original) return { kind: "original", callId, original };
  const message = widgetMessageOf(input.internal);
  if (message) return { kind: "widget-message", callId, message };
  const origin = inputOrigin(input.text, input.internal);
  return origin && { kind: "input", callId, origin };
}

export function cardOriginal(cards: SessionCards | undefined, turnId: string) {
  const card = cards?.get(inputCardId(turnId));
  return card?.kind === "original" ? card.original : undefined;
}

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

/** The reports and session updates of a batch, each on its own row. */
function batchRows(
  part: TextPart,
  { reports }: Extract<InputOrigin, { _tag: "UpdateBatch" }>,
): UiPart[] {
  const digest = splitContextReminders(part.text).reminders.find(
    ({ text }) => sessionNotificationEntries(text).length > 0,
  );
  const rows: UiPart[] = digest ? sessionDigestParts(digest.text) : [];
  for (const { id, start, end, source, sourceMessageRef } of reports) {
    const body = Option.getOrUndefined(decodeBody(part.text.slice(start, end)));
    if (body === undefined) continue;
    if (source) {
      rows.push({ ...agentUpdatePart({ id, text: body, source }), entryId: part.entryId });
      continue;
    }
    const message = parseCrossSessionMessage(body);
    if (message)
      rows.push({
        ...part,
        id: passiveNoticePartId(id),
        renderKey: passiveNoticePartId(id),
        text: message.text,
        renderAs: "markdown",
        crossSession: {
          ...message.metadata,
          ...(sourceMessageRef ? { sourceMessageRef } : null),
        },
      });
  }
  // Whatever could not be read is still there, as Cake sent it.
  return rows.length
    ? rows
    : [{ id: part.id, kind: "context", title: updateBatchTitle, text: part.text }];
}

/** The rows Pi sessions have for the same message. */
function inputRows(part: TextPart, origin: InputOrigin): UiPart[] {
  switch (origin._tag) {
    case "SubagentCompletion":
      return [{ ...part, renderAs: "markdown", subagentReport: origin.report }];
    case "AgentUpdate":
      return [
        {
          ...part,
          text: part.text.slice(origin.start, origin.end),
          renderAs: "markdown",
          agentSource: origin.source,
        },
      ];
    case "WorkboardDelivery":
      return [internalInputPart(origin, part.id)];
    case "UpdateBatch":
      return batchRows(part, origin);
  }
}

function cardFields(card: ToolCard, sessionId: string) {
  if (card.kind === "show-result") return { command: showResultCommand };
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

/** Joins Cake's own records to the rows an integration shows for the same tool calls and
 * messages. A card published inside a nested call gets its own row after the parent, as in Pi
 * sessions. */
export function withCards(part: UiPart, cards: SessionCards, sessionId: string): UiPart[] {
  if (!cards.size) return [part];
  if (part.kind === "text" && part.role === "user" && part.turnId !== undefined) {
    const sent = cards.get(inputCardId(part.turnId));
    if (sent?.kind === "original") return [{ ...part, original: sent.original }];
    if (sent?.kind === "widget-message") return [{ ...part, widgetMessage: sent.message }];
    return sent?.kind === "input" ? inputRows(part, sent.origin) : [part];
  }
  if (part.kind !== "tool") return [part];
  const toolCard = (callId: string) => {
    const card = cards.get(callId);
    return card && isMessageCard(card) ? undefined : card;
  };
  const card = toolCard(part.id);
  return [
    card ? { ...part, ...cardFields(card, sessionId) } : part,
    ...(part.nestedCalls?.calls ?? []).flatMap((call) => {
      const nested = toolCard(call.id);
      return nested ? [{ ...nestedRow(call), ...cardFields(nested, sessionId) }] : [];
    }),
  ];
}

const callIds = (part: IntegrationPart) =>
  part.kind === "tool"
    ? [part.id, ...(part.nestedCalls?.calls ?? []).map((call) => call.id)]
    : part.kind === "text" && part.role === "user" && part.turnId !== undefined
      ? [inputCardId(part.turnId)]
      : [];

type Page = Pick<IntegrationSnapshot, "parts" | "cursor">;

/**
 * Cards a fork at `messageId` inherits: everything except what is shown after that message.
 * Reads back through older pages until it finds the message. If it never does, what came later
 * is unknown, so the fork inherits none.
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
    title: "Questions, visuals, widgets and message sources are missing",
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
