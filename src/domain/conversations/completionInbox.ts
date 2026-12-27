import { Effect } from "effect";
import { isReferenceNotification } from "../../contracts/conversations/reference-notification";
import type { CompletionInboxItem } from "../../contracts/conversations/completion-inbox";
import type { CakeChatLaunchStatus } from "../../contracts/project-sessions/session-reporting";
import type { BoardEntry } from "../../contracts/artifacts/message-board";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import type {
  CoordinatorDigestItem,
  SessionFamily,
} from "../../contracts/session-families/session-family-document";

/** One durable notice plus a separately retained result record. Delivery never authorizes an action. */
export const queue = Effect.fn("CompletionInbox.queue")(function* (
  input: Omit<CompletionInboxItem, "closed"> & {
    readonly status: CakeChatLaunchStatus;
    readonly notify?: boolean;
    /** Goes with the digest line only: the result record never copies a report it can link. */
    readonly report?: CoordinatorDigestItem["report"];
  },
) {
  const storage = yield* SessionFamilyStorage;
  const { status, notify, report, ...item } = input;
  const summary = isReferenceNotification(item.summary)
    ? "Result available in the linked message."
    : item.summary;
  yield* storage.recordCompletion(
    { ...item, summary },
    notify === false ? undefined : { ...item, summary, status, ...(report ? { report } : null) },
  );
});

export const queueBoardResult = Effect.fn("CompletionInbox.queueBoardResult")(function* (
  family: SessionFamily,
  boardId: string,
  entry: BoardEntry,
) {
  if ((entry.event !== "completion" && entry.event !== "blocker") || entry.audience === "workgroup")
    return;
  const child = family.children.find((member) => member.sessionId === entry.authorSessionId);
  if (!child || !entry.audience.includes(child.parentSessionId)) return;
  yield* queue({
    // The board digest (or actionable wake) owns intake. Keep the result
    // record without also scheduling a timed coordinator turn.
    notify: false,
    id: `board:${boardId}:${entry.sequence}`,
    coordinatorSessionId: child.parentSessionId,
    sessionId: child.sessionId,
    title: `Session ${child.sessionId}`,
    summary: entry.description.slice(0, 500),
    reportedAt: entry.createdAt,
    status: entry.event === "blocker" ? "blocked" : "completed",
    kind: entry.event === "blocker" ? "blocked" : (entry.resultKind ?? "ready"),
  });
});
