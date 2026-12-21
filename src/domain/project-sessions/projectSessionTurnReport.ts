import { messageReference } from "../../contracts/conversations/message-reference";
import {
  implicitTurnResultFor,
  substantiveTurnResult,
  type PiTurnResult,
} from "../../contracts/pi/turn-result-data";
import type { SessionCompletionReport } from "../../contracts/project-sessions/session-reporting";
import type { FamilyTurn } from "../../contracts/session-families/session-family-document";

/** Live settlement and cold evidence recovery must attribute the same Pi answer to the same requester. */
export function projectSessionTurnReport(
  sessionId: string,
  turn: FamilyTurn | undefined,
  outcome: "complete" | "failed" | "aborted",
  result?: PiTurnResult,
  message?: string,
): SessionCompletionReport | undefined {
  const text = turn
    ? turn.adopted
      ? substantiveTurnResult(result)
      : implicitTurnResultFor(result, turn.senderSessionId)
    : undefined;
  const diagnostic = (message ?? result?.errorMessage)?.trim().slice(0, 100_000);
  const report =
    outcome === "failed" && diagnostic
      ? { outcome: "failed" as const, text: diagnostic }
      : text
        ? { outcome: "result" as const, text }
        : undefined;
  return (
    report && {
      ...report,
      ...(result?.entryId
        ? { resultMessageRef: messageReference(sessionId, result.entryId) }
        : null),
    }
  );
}
