import type {
  IntegrationContextMetadata,
  IntegrationPart,
  IntegrationSnapshot,
  IntegrationUsage,
} from "../../../../integration-sdk";
import type { Conversation } from "./conversation";
import type { Notes } from "./store";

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

/** The saved totals, with the cache as the conversation itself tells it. */
export function usageOf(
  { cache }: Conversation,
  usage: Notes["usage"],
): IntegrationUsage | undefined {
  if (!usage || !cache) return usage;
  const { usedAt, lifetimeMs } = cache;
  return { ...usage, cache: { expiresAt: usedAt + lifetimeMs, lifetimeMs } };
}

/** What Cake weighs before it wakes an idle session. */
export function contextOf(
  { cache }: Conversation,
  usage: Notes["usage"],
): IntegrationContextMetadata | undefined {
  const estimatedTokens = usage?.context?.tokens;
  if (estimatedTokens == null) return undefined;
  if (!cache) return { estimatedTokens };
  const { readTokens, writeTokens, write1hTokens } = cache;
  const observedAt = new Date(cache.usedAt).toISOString();
  return {
    estimatedTokens,
    lastModelActivityAt: observedAt,
    cacheObservation: {
      provider: "anthropic",
      observedAt,
      readTokens,
      writeTokens,
      write1hTokens,
    },
  };
}

export const olderPage = (conversation: Conversation, cursor: string): IntegrationSnapshot => ({
  messages: [],
  streaming: false,
  ...pageOf(conversation.parts, cursor),
});
