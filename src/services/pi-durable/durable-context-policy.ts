import { createHash } from "node:crypto";
import { defineDoc } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-durable-ai";
import {
  estimateContextTokens,
  estimateMessageTokens,
} from "@earendil-works/pi-durable-ai/utils/estimate";
import { getCurrentSystemMessage } from "@earendil-works/pi-durable-ai/utils/transcript";
import { Schema } from "effect";
import { CakeChatCacheRequest, CakeChatSummary } from "../../contracts/cake-chats/context-policy";
import { withoutDurableInputPresentation } from "./durable-input-presentation";

export const ContextPolicy = Schema.Struct({
  request: Schema.optionalKey(CakeChatCacheRequest),
  requestHead: Schema.NullOr(Schema.Int),
  requestSystem: Schema.optionalKey(Schema.String),
  lastSummary: Schema.optionalKey(CakeChatSummary),
});
export const ContextPolicyDoc = defineDoc<Schema.Schema.Type<typeof ContextPolicy>>({
  kind: "cake.chat-context-policy",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({ requestHead: null }),
});

/** Ignore timestamps, but invalidate freshness when instructions or tools change. */
export function durableSystemFingerprint(messages: readonly Message[]) {
  const system = getCurrentSystemMessage(messages);
  return createHash("sha256")
    .update(
      JSON.stringify(
        system
          ? {
              content: system.content,
              sections: system.sections,
              toolsAdded: system.toolsAdded,
              toolsRemoved: system.toolsRemoved,
            }
          : null,
      ),
    )
    .digest("hex");
}

/** A reply's usage measured the whole context it was sent with. Under a new head that
 * context is gone, so the estimator must count what the reply itself contains instead. */
export function withoutMeasuredUsage(message: Message): Message {
  if (message.role !== "assistant") return message;
  return {
    ...message,
    usage: {
      ...message.usage,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    },
  };
}

/** Same authority/estimator as request admission. Lazy history is never counted. */
export function durableContextBreakdown(messages: readonly Message[], handoff?: Message) {
  const wire = messages.map((message) => withoutDurableInputPresentation(message));
  const system = getCurrentSystemMessage(wire);
  const systemTokens = system ? estimateMessageTokens(system) : 0;
  const memoryTokens = handoff
    ? estimateMessageTokens(withoutDurableInputPresentation(handoff))
    : 0;
  // Provider usage can be more accurate than text estimates. Attribute the remainder
  // (including request overhead) to the live conversation, not to browsed originals.
  const totalTokens = Math.max(systemTokens + memoryTokens, estimateContextTokens(wire).tokens);
  return {
    systemTokens,
    memoryTokens,
    messageTokens: totalTokens - systemTokens - memoryTokens,
    totalTokens,
  };
}
