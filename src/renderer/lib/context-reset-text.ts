import type { CakeChatContextStatus } from "../../contracts/cake-chats/context-policy";

/** Why the last context reset ran, in words a user can act on. */
export const summaryReasonText = {
  limit: ["Context limit", "The next message would not fit the context limit."],
  "cache-cold": [
    "Prompt cache expired",
    "The provider's prompt cache had likely expired, so resending the full history would cost the same as resetting it with topic recall.",
  ],
  "cache-unknown": [
    "Cache may have expired",
    "Cake could not tell whether the provider still cached this chat.",
  ],
  overflow: ["Provider overflow", "The provider rejected the request as too long."],
  manual: ["Manual", "You reset the active context."],
  "topic-cutover": ["Topic recall upgrade", "This chat now uses topics and originals for recall."],
} as const satisfies Record<
  NonNullable<CakeChatContextStatus["lastSummary"]>["reason"],
  readonly [string, string]
>;
