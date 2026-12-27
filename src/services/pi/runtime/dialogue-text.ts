import { textFromContent } from "./tool-projection";
import { assistantDisplayText } from "./voice-reply";

/** The same public projection at append and replay. Do not flatten slots before
 * stripping task attribution and voice controls: either can span text blocks. */
export function dialogueText(
  role: "user" | "assistant",
  content: unknown,
  stopReason?: string,
): string {
  if (role === "user") return textFromContent(content);
  const blocks: readonly unknown[] =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  return assistantDisplayText(blocks, stopReason);
}
