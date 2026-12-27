import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import type { AutomationLedger } from "../../services/storage/AutomationStorage";
import { watchedSessions } from "./sessionFacts";

type Watching = Pick<ScheduledMessage, "targetSessionId" | "text" | "trigger">;

/** The end of one of these chats wakes those, every time. */
export interface WakeLink {
  readonly after: readonly string[];
  readonly wakes: readonly string[];
}

/** Undefined unless a chat's end sends it, each time and with a text. */
const messageLink = ({ targetSessionId, text, trigger }: Watching): WakeLink | undefined =>
  trigger?.repeat && text !== undefined
    ? {
        after: watchedSessions(trigger.condition).map(({ sessionId }) => sessionId),
        wakes: [targetSessionId],
      }
    : undefined;

/**
 * An automation names no chat that it messages, so this is what its runs did. A change to the
 * automation can end that, so only runs since then count.
 */
const automationLinks = ({ automations, runs }: Pick<AutomationLedger, "automations" | "runs">) =>
  automations.flatMap(({ id, definition: { trigger }, state, updatedAt }) =>
    state._tag === "active" && trigger._tag === "Condition"
      ? [
          {
            after: watchedSessions(trigger.condition).map(({ sessionId }) => sessionId),
            wakes: runs.flatMap((run) =>
              run.automationId === id && run.startedAt >= updatedAt ? (run.woke ?? []) : [],
            ),
          },
        ]
      : [],
  );

export const wakeLinks = (
  messages: readonly Watching[],
  ledger: Parameters<typeof automationLinks>[0] | undefined,
): readonly WakeLink[] => [
  ...messages.flatMap((message) => messageLink(message) ?? []),
  ...(ledger ? automationLinks(ledger) : []),
];

/** Whether what a link wakes leads to the end that sets it off again. */
export function closesLoop(link: WakeLink, links: readonly WakeLink[]) {
  const reached = new Set(link.wakes);
  for (const id of reached)
    for (const { after, wakes } of links)
      if (after.includes(id)) for (const next of wakes) reached.add(next);
  return link.after.some((id) => reached.has(id));
}

/** Whether a repeating message would keep chats waking each other. Sent once, it ends any round. */
export function wakesItself(message: Watching, links: readonly WakeLink[]) {
  const link = messageLink(message);
  return link !== undefined && closesLoop(link, links);
}
