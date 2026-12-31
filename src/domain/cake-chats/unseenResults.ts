import { Effect } from "effect";
import { isPermanentChatId } from "../../contracts/cake-chats/cake-chat-identity";
import { isOpenedSubject } from "../../contracts/conversations/internal-input";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { RuntimeRecoveryInput } from "../../services/storage/RuntimeRecoveryStorage";
import { unseenResultsReminder } from "../../contracts/conversations/update-batch";
import { isTopicHumanInput } from "../../services/pi/runtime/internal-input-projection";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { isFinishNotice } from "../projects/projectTodos";
import { receivedMessages, todoOf } from "./chatAgentMessages";
import type { PermanentChat } from "./chatTranscript";

/** A reply of a permanent chat, and what its agent did with the reports in it. */
export interface HandledReply {
  /** What the agent has read of this reply. A message can join it while it runs. */
  readonly inputs: readonly RuntimeRecoveryInput[];
  /** Agents whose results it showed in the chat. */
  readonly shown: ReadonlySet<string>;
  readonly updatedTodos: ReadonlySet<string>;
  /** To-dos for which it asked the user, also if Cake refused because they dismissed that. */
  readonly flaggedTodos: ReadonlySet<string>;
  /** Turns that it said bring nothing the user should see. */
  readonly withoutResult: ReadonlySet<string>;
}

const quoted = (text: string) =>
  JSON.stringify(text).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");

/**
 * The question that Cake asks after a reply which left reports where the user does not see them.
 * Undefined if the agent decided on each. The agent alone knows which results matter.
 */
export const unseenResults = Effect.fn("ChatMemory.unseenResults")(function* (
  { address, scope }: Pick<PermanentChat, "address" | "scope">,
  reply: HandledReply,
) {
  if (scope.sideChatId) return undefined;
  const { inputs, shown, updatedTodos, flaggedTodos, withoutResult } = reply;
  let answersInChat = false;
  const reports = new Map<string, string>();
  for (const input of inputs) {
    if (isOpenedSubject(input.internal) || isTopicHumanInput(input.text, input.internal)) {
      answersInChat = true;
      continue;
    }
    for (const { agent, agentTitle } of receivedMessages(address, input)) {
      // Another permanent chat asks for the user, so the chat shows the answer.
      if (isPermanentChatId(parseSessionLink(agent)?.sessionId ?? "")) answersInChat = true;
      else if (!withoutResult.has(input.turnId) && !shown.has(agent))
        reports.set(agent, agentTitle);
    }
  }
  if (!reports.size) return undefined;
  const current = new Set(
    yield* (yield* ChatMemoryStorage).currentReporters(
      scope.chatId,
      inputs.map(({ turnId }) => turnId),
    ),
  );
  const found = yield* Effect.forEach(reports, ([agent, title]) =>
    Effect.map(todoOf(agent), (todo) => ({ agent, title, todo })),
  );
  const reported = new Set(found.map(({ todo }) => todo?.id));
  const flaggedAnother = [...flaggedTodos].some((id) => !reported.has(id));
  const unseen = found.filter(({ agent, todo }) => {
    if (answersInChat && current.has(agent)) return false;
    if (!todo) return !flaggedAnother;
    const asks = todo.needsAttention && !isFinishNotice(todo);
    return !flaggedTodos.has(todo.id) && !(asks && updatedTodos.has(todo.id));
  });
  if (!unseen.length) return undefined;
  return {
    agents: unseen.map(({ agent }) => agent),
    text: unseenResultsReminder(
      unseen.map(({ agent, title, todo }) => {
        const work = todo ? `to-do ${quoted(todo.title)} (${todo.id})` : "no to-do";
        return `${quoted(title)} ${agent}, ${work}${current.has(agent) ? ", on what the user discusses now" : ""}`;
      }),
    ),
  };
});
