import { Option, Schema } from "effect";
import type { Message as DurableMessage } from "@earendil-works/pi-durable-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { cakeToolEnvelopeSchema } from "../../../contracts/agent/cake-operation";
import type { InternalInput } from "../../../contracts/conversations/internal-input";
import { partsFromMessage } from "./message-projection";
import { boundedProjectionKey } from "./tool-projection";

/** Readable projection for an exact reference. No other entries, reasoning blocks,
 * arbitrary tool arguments, or model-side transport are part of this view. */
type OriginalMessage = DurableMessage | Extract<SessionEntry, { type: "message" }>["message"];

export function transcriptSourceText(message: OriginalMessage, internal?: InternalInput) {
  const sent = new Map<string, string>();
  if (message.role === "assistant") {
    const { content } = message;
    for (const block of content) {
      if (block.type !== "toolCall" || block.name !== "cake") continue;
      const envelope = Schema.decodeUnknownOption(cakeToolEnvelopeSchema)(block.arguments);
      if (Option.isNone(envelope)) continue;
      const { command, input } = envelope.value;
      if (command !== "sessions.send" && command !== "sessions.reply") continue;
      if (typeof input?.text === "string" && input.text.trim())
        sent.set(boundedProjectionKey(`tool-${block.id}`), input.text);
    }
  }
  const prose = partsFromMessage(
    message,
    "source",
    false,
    "source",
    false,
    undefined,
    undefined,
    internal,
  ).flatMap((part) => {
    if (part.kind === "text" && part.entryId === "source") return [part.text];
    if (part.kind === "tool") {
      const text = sent.get(part.id);
      return [
        text ? `**Session message**\n\n${text}` : `Tool activity: ${part.command ?? part.name}`,
      ];
    }
    return [];
  });
  return prose.filter(Boolean).join("\n\n");
}
