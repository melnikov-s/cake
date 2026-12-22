import type { IntegrationPart, IntegrationSnapshot } from "../../../../integration-sdk";
import type { Conversation } from "./conversation";

const pageSize = 300;

/** Rows before `cursor`, or the newest. Long sessions would otherwise send every image again. */
export function pageOf(parts: readonly IntegrationPart[], cursor?: string) {
  const end = cursor === undefined ? parts.length : parts.findIndex(({ id }) => id === cursor);
  if (end < 0) throw new Error("That part of the conversation is no longer available");
  const start = Math.max(0, end - pageSize);
  const first = parts[start];
  return {
    parts: parts.slice(start, end),
    ...(start > 0 && first ? { cursor: first.id } : null),
  };
}

export const olderPage = (conversation: Conversation, cursor: string): IntegrationSnapshot => ({
  messages: [],
  streaming: false,
  ...pageOf(conversation.parts, cursor),
});
