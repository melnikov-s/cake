import type {
  IntegrationContextMetadata,
  IntegrationPart,
  IntegrationSnapshot,
  IntegrationUsage,
} from "../../../../integration-sdk";
import type { Conversation } from "./conversation";
import type { Notes } from "./store";

const pageSize = 300;

/** Rows before `cursor`, or the newest. */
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

export function usageOf(usage: Notes["usage"]): IntegrationUsage | undefined {
  return usage;
}

export function contextOf(usage: Notes["usage"]): IntegrationContextMetadata | undefined {
  const estimatedTokens = usage?.context?.tokens;
  return estimatedTokens == null ? undefined : { estimatedTokens };
}

export const olderPage = (conversation: Conversation, cursor: string): IntegrationSnapshot => ({
  messages: [],
  streaming: false,
  ...pageOf(conversation.parts, cursor),
});
