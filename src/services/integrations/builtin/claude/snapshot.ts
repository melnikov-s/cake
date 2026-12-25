import type {
  IntegrationContextMetadata,
  IntegrationPart,
  IntegrationSnapshot,
  IntegrationUsage,
} from "../../../../integration-sdk";
import type { Conversation } from "./conversation";
import type { LatestActivity } from "./native";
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

/**
 * What Cake weighs before it wakes an idle session. Claude Code measures the context after each
 * turn. While one runs, its latest request is newer.
 */
export function contextOf(
  { request, compacted }: LatestActivity,
  { usage, turn }: Notes,
): IntegrationContextMetadata | undefined {
  const measured = usage?.context?.tokens ?? undefined;
  const sent = request?.tokens || undefined;
  const estimatedTokens =
    turn?.complete === false ? (sent ?? (compacted ? undefined : measured)) : (measured ?? sent);
  if (estimatedTokens === undefined) return undefined;
  if (request?.at === undefined) return { estimatedTokens };
  const { cacheUse } = request;
  const observedAt = new Date(request.at).toISOString();
  const readTokens = cacheUse.cache_read_input_tokens ?? 0;
  const writeTokens = cacheUse.cache_creation_input_tokens ?? 0;
  const { ephemeral_5m_input_tokens: short = 0, ephemeral_1h_input_tokens: long = 0 } =
    cacheUse.cache_creation ?? {};
  return {
    estimatedTokens,
    lastModelActivityAt: observedAt,
    ...(readTokens + writeTokens > 0
      ? {
          cacheObservation: {
            provider: "anthropic",
            observedAt,
            readTokens,
            writeTokens,
            // Without the split nobody knows how long the cache lasts.
            ...(short + long > 0 ? { write1hTokens: long } : null),
          },
        }
      : null),
  };
}

export const olderPage = (conversation: Conversation, cursor: string): IntegrationSnapshot => ({
  messages: [],
  streaming: false,
  ...pageOf(conversation.parts, cursor),
});
