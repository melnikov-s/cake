import type { SessionUsage, UiPart } from "../contracts/conversations/session-contract";

const ANTHROPIC_SHORT_TTL_MS = 5 * 60 * 1_000;
const ANTHROPIC_LONG_TTL_MS = 60 * 60 * 1_000;
const OPENAI_THIRTY_MINUTE_TTL_MS = 30 * 60 * 1_000;
const OPENAI_IN_MEMORY_LIKELY_WARM_MS = 5 * 60 * 1_000;
const OPENAI_IN_MEMORY_LIKELY_COLD_MS = 10 * 60 * 1_000;
const OPENAI_MIN_CACHEABLE_TOKENS = 1_024;

type PromptCacheResponse = NonNullable<Extract<UiPart, { kind: "text" }>["response"]>;

export interface PromptCachePrediction {
  state: "likely-warm" | "uncertain" | "likely-cold";
  label: string;
  detail: string;
  remainingMs?: number;
}

/** Shared with the visible prompt-cache badge; advisory, never a promised cache hit. */
export function promptCachePrediction(
  parts: readonly UiPart[],
  model: { provider: string; modelId: string } | undefined,
  now: number,
  reported?: SessionUsage["cache"],
): PromptCachePrediction | undefined {
  if (reported) return reportedCachePrediction(reported, now);
  if (!model) return undefined;
  const response = latestResponse(parts, model);
  if (!response) return undefined;

  if (model.provider === "anthropic" || model.provider === "amazon-bedrock") {
    if (response.cacheReadTokens + response.cacheWriteTokens === 0) return undefined;
    const ttl = response.retention === "long" ? ANTHROPIC_LONG_TTL_MS : ANTHROPIC_SHORT_TTL_MS;
    const retentionLabel = response.retention === "long" ? "1-hour" : "5-minute";
    const remainingMs = response.requestedAt + ttl - now;
    if (remainingMs <= 0)
      return {
        state: "likely-cold",
        label: "Cache expired",
        detail: `The provider’s ${retentionLabel} prompt-cache window has elapsed.`,
      };
    return {
      state: "likely-warm",
      label: `Cache estimated ${formatRemaining(remainingMs)}`,
      detail: `Likely cached. Anthropic’s ${retentionLabel} cache window refreshes on use.`,
      remainingMs,
    };
  }

  if (model.provider === "openai" || model.provider === "openai-codex") {
    if (response.inputTokens + response.cacheReadTokens < OPENAI_MIN_CACHEABLE_TOKENS)
      return undefined;
    const elapsedMs = now - response.requestedAt;

    // GPT-5.6+ has a documented minimum 30-minute lifetime. GPT-5.5 uses
    // extended retention exclusively and is typically retained for 30 minutes.
    if (usesOpenAiThirtyMinuteCache(model.modelId)) {
      const remainingMs = OPENAI_THIRTY_MINUTE_TTL_MS - elapsedMs;
      if (remainingMs <= 0)
        return {
          state: "likely-cold",
          label: "Cache likely expired",
          detail: "OpenAI’s 30-minute prompt-cache window has elapsed.",
        };
      return {
        state: "likely-warm",
        label: `Cache estimated ${formatRemaining(remainingMs)}`,
        detail: "Likely cached. OpenAI’s 30-minute cache window refreshes on use.",
        remainingMs,
      };
    }

    // Earlier models can use either short in-memory or 24-hour retention.
    if (response.retention === "long") return undefined;
    if (elapsedMs < OPENAI_IN_MEMORY_LIKELY_WARM_MS) {
      const remainingMs = OPENAI_IN_MEMORY_LIKELY_WARM_MS - elapsedMs;
      return {
        state: "likely-warm",
        label: `Cache estimated ${formatRemaining(remainingMs)}`,
        detail:
          "Likely cached. OpenAI generally retains in-memory prompts for at least 5 minutes of inactivity.",
        remainingMs,
      };
    }
    if (elapsedMs < OPENAI_IN_MEMORY_LIKELY_COLD_MS)
      return {
        state: "uncertain",
        label: "Cache uncertain",
        detail: "OpenAI commonly evicts in-memory prompts after 5–10 minutes of inactivity.",
      };
    return {
      state: "likely-cold",
      label: "Cache likely expired",
      detail: "More than 10 minutes have passed; OpenAI may retain the prompt longer.",
    };
  }

  return undefined;
}

/** An integration knows its provider's rules, so its model names are not interpreted here. */
function reportedCachePrediction(
  { expiresAt, lifetimeMs }: NonNullable<SessionUsage["cache"]>,
  now: number,
): PromptCachePrediction {
  const minutes = Math.round(lifetimeMs / 60_000);
  const lifetime = minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
  const remainingMs = expiresAt - now;
  return remainingMs <= 0
    ? {
        state: "likely-cold",
        label: "Cache expired",
        detail: `The provider’s ${lifetime} prompt-cache window has elapsed.`,
      }
    : {
        state: "likely-warm",
        label: `Cache estimated ${formatRemaining(remainingMs)}`,
        detail: `Likely cached. The ${lifetime} cache window refreshes on use.`,
        remainingMs,
      };
}

function latestResponse(
  parts: readonly UiPart[],
  model: {
    provider: string;
    modelId: string;
  },
): PromptCacheResponse | undefined {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    // Compaction replaces the reusable conversation prefix. Wait for the next
    // provider response before starting a fresh cache estimate.
    if (part.kind === "compaction") return undefined;
    if (!("response" in part)) continue;
    const response = part.response;
    if (response?.provider === model.provider && response.modelId === model.modelId)
      return response;
  }
  return undefined;
}

function usesOpenAiThirtyMinuteCache(modelId: string) {
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(modelId);
  if (!version) return false;
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 5);
}

function formatRemaining(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
