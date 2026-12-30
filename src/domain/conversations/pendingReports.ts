import { Clock, Effect, Option } from "effect";
import {
  agentListLabel,
  agentListPage,
  type AgentListInput,
} from "../../contracts/agent/agent-list-data";
import {
  pendingReportRef,
  type PendingReport,
  type PendingReportAcknowledge,
  type PendingReportRead,
} from "../../contracts/conversations/pending-report";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { parseCakeLink, todoLink } from "../../contracts/conversations/cake-link";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { chatScope, isShown, showsReplies } from "../cake-chats/chatTranscript";
import * as todos from "../projects/projectTodos";

export const list = Effect.fn("PendingReports.list")(function* (
  sessionId: string,
  input: AgentListInput,
) {
  const query = input.query?.toLowerCase();
  const items = ((yield* (yield* SessionFamilyStorage).state()).deferredReferences ?? [])
    .filter(
      (item) =>
        item.recipientSessionId === sessionId &&
        !item.attentionTodoId &&
        (!query ||
          `${item.id} ${item.source?.task ?? ""} ${item.source?.handleId ?? ""}`
            .toLowerCase()
            .includes(query)),
    )
    .map((item) => ({
      id: item.id,
      state: "pending",
      ref: pendingReportRef(item),
      admissions: item.admissions ?? 0,
      source: item.source ? { ...item.source, task: agentListLabel(item.source.task) } : undefined,
    }));
  return agentListPage(items, input);
});

export const read = Effect.fn("PendingReports.read")(function* (
  sessionId: string,
  input: PendingReportRead,
) {
  const startedAt = yield* Clock.currentTimeMillis;
  const state = yield* (yield* SessionFamilyStorage).state();
  const loadedAt = yield* Clock.currentTimeMillis;
  const item = (state.deferredReferences ?? []).find(
    (item) =>
      item.id === input.id && item.recipientSessionId === sessionId && !item.attentionTodoId,
  );
  if (!item)
    return yield* new SessionChatError({
      operation: "reports.read",
      message: "No pending report with that ID in this conversation",
    });
  const offset = input.offset ?? 0;
  const text = item.text.slice(offset, offset + (input.limit ?? 4000));
  // Numeric, request-local evidence only; no report text, IDs or provenance in logs.
  yield* Effect.logDebug("Pending report read timings", {
    storageMs: loadedAt - startedAt,
    sliceMs: (yield* Clock.currentTimeMillis) - loadedAt,
    returnedCharacters: text.length,
  });
  return {
    id: item.id,
    state: "pending",
    source: item.source,
    ref: pendingReportRef(item),
    text,
    totalChars: item.text.length,
    offset,
    nextOffset: offset + text.length < item.text.length ? offset + text.length : null,
  };
});

/** Visible FYIs can sit after a reply while their transport is still queued.
 * Only a Pi-backed user transport, not its sender-authored presentation rows, is a boundary.
 */
const isConsumedInput = (part: UiPart) =>
  part.kind === "text" && part.role === "user" && part.entryId !== undefined && !part.deliveryState;

/** Only persisted visible assistant text after the latest consumed input can anchor an attestation. */
export function communicationEvidence(
  parts: readonly UiPart[],
  communicatedText: string,
): string | undefined {
  const lastInput = parts.findLastIndex(isConsumedInput);
  if (lastInput < 0 || !communicatedText.trim()) return undefined;
  return parts
    .slice(lastInput + 1)
    .findLast(
      (part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        part.status === "complete" &&
        part.entryId !== undefined &&
        part.text.trim().length > 0 &&
        part.text.includes(communicatedText.trim()),
    )?.id;
}

/** Resolve the current input boundary even when Durable's bounded snapshot starts mid-turn.
 * Read only Pi-owned history, stopping at the first consumed input; never reuse an older reply.
 */
export const readCommunicationEvidence = Effect.fn("PendingReports.readCommunicationEvidence")(
  function* (handle: Pick<CakeSessionHandle, "snapshot" | "history">, communicatedText: string) {
    const snapshot = yield* handle.snapshot();
    let parts = snapshot.parts;
    let cursor = snapshot.historyCursor;
    const visited = new Set<string>();
    while (!parts.some(isConsumedInput) && cursor !== undefined && handle.history) {
      if (visited.has(cursor))
        return yield* new SessionChatError({
          operation: "reports.acknowledge",
          message: "Earlier report evidence history did not advance. Retry acknowledgment.",
        });
      visited.add(cursor);
      const page = yield* handle.history(cursor);
      parts = [...page.parts, ...parts];
      cursor = page.cursor;
    }
    return communicationEvidence(parts, communicatedText);
  },
);

const refuse = (message: string) =>
  new SessionChatError({ operation: "reports.acknowledge", message });
const asRefusal = Effect.mapError((error: { readonly message: string }) => refuse(error.message));

/** What the user can see at this link, and since when. The receipt keeps `evidence`. */
const seenAt = Effect.fn("PendingReports.seenAt")(function* (sessionId: string, ref: string) {
  const link = parseCakeLink(ref);
  const chat = chatScope(sessionId);
  if (link?.type === "todo") {
    const list = yield* todos.scopeForChat(chat?.chatId ?? sessionId);
    const [item] = list === undefined ? [] : yield* todos.lookup(list, [link.todoId]);
    if (!item) return yield* refuse("That to-do is not on this chat's list.");
    if (!item.description || !item.describedAt)
      return yield* refuse("That to-do has no Latest update that Cake can date.");
    return { evidence: todoLink(item.id), at: Date.parse(item.describedAt) };
  }
  if (link?.type !== "session" || !link.messageId || link.sessionId !== sessionId)
    return yield* refuse("Name a message of your own in this conversation, or a to-do.");
  const scope = chat ?? { chatId: sessionId };
  const message = yield* (yield* ChatMemoryStorage).message(scope.chatId, link.messageId);
  if (message?.role !== "assistant" || message.sideChatId !== scope.sideChatId)
    return yield* refuse("This conversation has no message of yours with that ID.");
  // Only a permanent chat folds its background turns.
  if (chat && !(yield* isShown(chat, message)))
    return yield* refuse(
      "The user did not see that message: it is inside a minimized background turn. Name the to-do whose Latest update has the result.",
    );
  return { evidence: link.messageId, at: message.createdAt };
});

/** Told in an earlier turn: the user could see it there, and it is newer than every report. */
const earlierEvidence = Effect.fn("PendingReports.earlierEvidence")(function* (
  sessionId: string,
  ref: string,
  pending: readonly PendingReport[],
) {
  const service = yield* Effect.serviceOption(ChatMemoryStorage);
  if (Option.isNone(service)) return yield* refuse("Chat memory is unavailable");
  const memory = service.value;
  const { evidence, at } = yield* seenAt(sessionId, ref).pipe(
    Effect.provideService(ChatMemoryStorage, memory),
  );
  const chatId = chatScope(sessionId)?.chatId ?? sessionId;
  for (const report of pending) {
    const original = pendingReportRef(report);
    const reported = yield* memory.reportedAt(chatId, {
      id: report.id,
      ...(original ? { ref: original } : null),
    });
    if (reported === undefined)
      return yield* refuse(
        `Cake does not know when report ${report.id} arrived, so it cannot accept anything from before this turn. Tell the user now and pass communicatedText.`,
      );
    if (at <= reported)
      return yield* refuse(
        `That was written before report ${report.id} arrived (${new Date(reported).toISOString()}), so it cannot be about it.`,
      );
  }
  return evidence;
});

/** Said in this turn, which can be too recent for chat memory. */
const currentEvidence = Effect.fn("PendingReports.currentEvidence")(function* (
  sessionId: string,
  communicatedText: string,
) {
  const handle = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
  // Do not accept an old reply, queued input, reasoning, context pill or a future final answer.
  const evidence = yield* readCommunicationEvidence(handle, communicatedText);
  if (!evidence)
    return yield* refuse(
      "Emit the user-facing report (or the user's dismissal) as assistant text first, then acknowledge using its exact text. If you told the user in an earlier turn or in a to-do's Latest update, pass communicatedRef instead of repeating it. Intake, tools and planned replies are not evidence.",
    );
  const chat = chatScope(sessionId);
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  if (!chat || Option.isNone(memory)) return evidence;
  const shown = yield* showsReplies(chat, yield* handle.currentTurnIds()).pipe(
    Effect.provideService(ChatMemoryStorage, memory.value),
    asRefusal,
  );
  if (!shown)
    return yield* refuse(
      "The user does not see this turn: it is minimized. Put the result in a to-do's Latest update and pass its link as communicatedRef.",
    );
  return evidence;
});

/** Explicit agent attestation, anchored to what the user could already see after the report came.
 * Never inferred from turn success, a resolved session or a done to-do: none of them tells the user. */
export const acknowledge = Effect.fn("PendingReports.acknowledge")(function* (
  sessionId: string,
  input: PendingReportAcknowledge,
) {
  const storage = yield* SessionFamilyStorage;
  return yield* storage.withNoticeDelivery(
    sessionId,
    "reports.acknowledge",
    Effect.gen(function* () {
      const state = yield* storage.state();
      const pending = (state.deferredReferences ?? []).filter(
        (item) =>
          item.recipientSessionId === sessionId &&
          !item.attentionTodoId &&
          input.ids.includes(item.id),
      );
      const handled = (state.handledReports ?? []).filter(
        (item) => item.recipientSessionId === sessionId && input.ids.includes(item.id),
      );
      if (pending.length + handled.length !== input.ids.length)
        return yield* refuse("Unknown report ID in this conversation");
      if (!pending.length)
        return { acknowledged: input.ids, alreadyHandled: true, receipts: handled };
      const evidence =
        input.communicatedRef === undefined
          ? yield* currentEvidence(sessionId, input.communicatedText ?? "")
          : yield* earlierEvidence(sessionId, input.communicatedRef, pending).pipe(asRefusal);
      yield* storage.acknowledgeReports(
        pending.map((item) => ({
          id: item.id,
          recipientSessionId: sessionId,
          assistantPartId: evidence,
          disposition: input.disposition,
        })),
      );
      return { acknowledged: input.ids, evidence, disposition: input.disposition };
    }),
  );
});
