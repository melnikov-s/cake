import { Effect } from "effect";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import {
  addSessionDigestReminder,
  formatSessionDigestReminder,
} from "../../contracts/cake-chats/session-digest-reminder";
import type { SessionReport } from "../../contracts/cake-chats/session-report";
import { sessionReference } from "../../contracts/project-sessions/session-reference";
import type { CakeSessionHandle } from "../../services/integrations/CakeSessionRuntimes";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { reportMessageId } from "../conversations/reportMessageId";

/**
 * The quiet session inbox rides along as one Cake-owned reminder without changing delivery.
 * The caller removes `digestIds` only after admission, so a failed send keeps the items.
 */
export const prepareUserMessage = Effect.fn("CakeChatDigest.prepareUserMessage")(function* (
  handle: Pick<CakeSessionHandle, "snapshot" | "admittedDigestIds">,
  text: string,
) {
  const snapshot = yield* handle.snapshot();
  const storage = yield* SessionFamilyStorage;
  const admitted = handle.admittedDigestIds ? yield* handle.admittedDigestIds() : [];
  if (admitted.length) yield* storage.removeDigest(admitted);
  const state = yield* storage.state();
  const items = (state.coordinatorDigest ?? [])
    // Older releases also copied board completions into this timed inbox.
    .filter(
      (item) =>
        !item.id.startsWith("board:") &&
        (item.coordinatorSessionId ?? CAKE_CHAT_SESSION_ID) === snapshot.sessionId,
    )
    .slice(0, 20);
  const knownIds = [
    ...new Set([
      ...items.map((item) => item.sessionId),
      ...state.spawnedSessions.map((spawn) => spawn.sessionId),
    ]),
  ];
  const reminder = formatSessionDigestReminder({
    lines: items.map((item) => {
      const completion = state.completionInbox?.find((entry) => entry.id === item.id);
      // Release can precede a quiet batch. Keep the report, not a stale review request.
      const released = completion?.kind === "agent-review" && completion.state === "handled";
      return {
        reference: sessionReference(item.sessionId, knownIds),
        sessionId: item.sessionId,
        title: item.title,
        status: item.status,
        summary: item.summary,
        autoMergeOutcome: item.autoMergeOutcome,
        resultMessageRef: item.resultMessageRef,
        references: completion?.references,
        kind: released ? undefined : completion?.kind,
        decisions: released ? undefined : completion?.decisions,
      };
    }),
    receiptIds: items.map((item) => item.id),
  });
  return {
    text: addSessionDigestReminder(text, reminder),
    digestIds: items.map((item) => item.id),
    /** For the memory of a permanent chat. An item without a report is a lifecycle fact. */
    sessionReports: items.flatMap((item): SessionReport[] => {
      // Items saved before Cake kept the report have only its first line.
      const report = item.report ?? {
        text: item.summary,
        missing: "summary" as const,
      };
      return item.autoMergeOutcome || !(item.report || item.resultMessageRef)
        ? []
        : [
            {
              ...report,
              id: reportMessageId(item.id),
              sessionId: item.sessionId,
              title: item.title,
              ...(item.resultMessageRef ? { ref: item.resultMessageRef } : null),
            },
          ];
    }),
  };
});
