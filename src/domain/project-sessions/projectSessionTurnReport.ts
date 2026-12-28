import { withLastMessage } from "../../contracts/conversations/cross-session-message";
import { messageReference } from "../../contracts/conversations/message-reference";
import { describeTurnStop, type TurnStop } from "../../contracts/conversations/turn-stop";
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

/** A finished turn whose background work ended with the agent's program did not finish its task. */
export const lostWorkReport = (
  report: SessionCompletionReport | undefined,
): SessionCompletionReport => ({
  ...report,
  outcome: "failed",
  text: withLastMessage(
    "The agent’s program ended while a command or agent that it left in the background was still running. That work is lost. Send the session a message to continue.",
    report?.text,
  ).slice(0, 100_000),
});

/**
 * What the requester still gets from a turn that was stopped: who stopped it, the integration's
 * reason, and the replies so far. Undefined if the integration handed over nothing.
 */
export function stoppedTurnReport(
  turn: FamilyTurn | undefined,
  {
    stop,
    message,
    result,
  }: {
    readonly stop?: TurnStop;
    readonly message?: string;
    readonly result?: PiTurnResult;
  },
): SessionCompletionReport | undefined {
  if (!turn) return undefined;
  // As with a final answer, replies to someone else's message are not the requester's.
  const theirs = turn.adopted || result?.respondsToSessionId === turn.senderSessionId;
  const replies = theirs ? result?.text.trim() : undefined;
  const reason = message?.trim();
  if (!replies && !reason) return undefined;
  const stopped = stop ? describeTurnStop(stop, "agent") : "stopped";
  const text = [
    `${stopped.charAt(0).toUpperCase()}${stopped.slice(1)} before the work was completed.`,
    reason,
    replies && `Replies before the stop:\n\n${replies}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { outcome: "stopped", text: text.slice(0, 100_000) };
}
