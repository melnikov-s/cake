import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { substantiveTurnResult, type PiTurnResult } from "../../../contracts/pi/turn-result-data";
import { parseCrossSessionMessage } from "../../../contracts/conversations/cross-session-message";
import { splitContextReminders } from "./session-context-reminders";
import { textFromContent } from "./tool-projection";
import { assistantDisplayText } from "./voice-reply";

/** Token limits of the model that answered; absent when the runtime has no model. */
export interface TurnModelLimits {
  readonly contextWindow: number;
  readonly maxTokens: number;
}

const count = (value: number) => value.toLocaleString("en-US");

/**
 * Why a response ended with a `length` stop. Pi treats a cut-off below the model's own
 * output cap as context pressure (the request had no room left), so this does too.
 */
export function lengthStopDiagnostic(
  message: Pick<AssistantMessage, "usage">,
  model: TurnModelLimits | undefined,
): string {
  const { input, output, cacheRead, cacheWrite } = message.usage;
  if (!model) return "The response was cut off at the model's token limit before it finished.";
  if (model.maxTokens > 0 && output >= model.maxTokens)
    return `Output limit reached: the response was cut off at the model's ${count(model.maxTokens)}-token output limit before it finished.`;
  const used = input + output + cacheRead + cacheWrite;
  return `Context exhausted: ${count(used)} of ${count(model.contextWindow)} context tokens were in use, so the response was cut off before it finished.`;
}

/**
 * The conversational counterpart a newly consumed user message makes the next
 * answer address. Replies and generated notices answer this session's own
 * coordination, so they keep the current counterpart instead of replacing it.
 */
const counterpart = (content: string, current: string | null | undefined) => {
  const message = parseCrossSessionMessage(splitContextReminders(content).text);
  if (!message) return null;
  if (message.metadata.replyToMessageId || message.metadata.generatedNotice) return current;
  return message.metadata.sender.sessionId;
};

/** Captures this run's answers; a late coordination reply cannot erase an already answered input. */
export function createTurnResultCapture(
  executingIds: () => ReadonlyArray<string>,
  emit: (turnId: string, result: PiTurnResult) => void,
  resultEntryId?: (message: AssistantMessage) => string | undefined,
  modelLimits?: () => TurnModelLimits | undefined,
) {
  let finalAssistantResult: PiTurnResult | undefined;
  let finalAssistantMessage: AssistantMessage | undefined;
  const answeredInputs = new Map<string, PiTurnResult>();
  const withSource = (result: PiTurnResult): PiTurnResult => {
    const entryId = finalAssistantMessage ? resultEntryId?.(finalAssistantMessage) : undefined;
    return { ...result, ...(entryId ? { entryId } : null) };
  };
  // undefined: no attributable input yet in this run; null: the local user.
  let respondsTo: string | null | undefined;
  return (event: AgentSessionEvent) => {
    if (event.type === "message_end" && event.message.role === "user") {
      const content = textFromContent(event.message.content);
      const coordination = parseCrossSessionMessage(splitContextReminders(content).text);
      if (
        (coordination?.metadata.replyToMessageId || coordination?.metadata.generatedNotice) &&
        finalAssistantResult &&
        substantiveTurnResult(finalAssistantResult)
      ) {
        // The subscription calls us before consuming this new input. These IDs
        // therefore belong to the answer before the late reply, not its follow-on.
        const result = withSource(finalAssistantResult);
        for (const id of executingIds())
          if (!answeredInputs.has(id)) answeredInputs.set(id, result);
      }
      finalAssistantResult = undefined;
      finalAssistantMessage = undefined;
      respondsTo = counterpart(content, respondsTo);
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      finalAssistantMessage = event.message;
      const errorMessage =
        event.message.errorMessage ??
        (event.message.stopReason === "length"
          ? lengthStopDiagnostic(event.message, modelLimits?.())
          : undefined);
      finalAssistantResult = {
        stopReason: event.message.stopReason,
        text: assistantDisplayText(event.message.content),
        ...(errorMessage ? { errorMessage } : null),
        ...(respondsTo ? { respondsToSessionId: respondsTo } : null),
      };
    }
    if (event.type !== "agent_settled") return;
    const tail = finalAssistantResult ? withSource(finalAssistantResult) : undefined;
    const results = executingIds().flatMap((id) => {
      const result = answeredInputs.get(id) ?? tail;
      return result ? [{ id, result }] : [];
    });
    for (const { id, result } of results) {
      const answeredTurnIds = results.flatMap((item) => (item.result === result ? [item.id] : []));
      emit(id, answeredTurnIds.length > 1 ? { ...result, answeredTurnIds } : result);
    }
    answeredInputs.clear();
    finalAssistantResult = undefined;
    finalAssistantMessage = undefined;
    respondsTo = undefined;
  };
}
