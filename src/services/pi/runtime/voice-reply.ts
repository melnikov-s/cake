import { textFromContent } from "./tool-projection";
import { visibleTaskAttributionContent } from "./task-attribution-presentation";
import { maskCodeSpans } from "../../../utils/speech-code";
import type { UiPart } from "../../../contracts/conversations/session-contract";

type VoiceText = Pick<Extract<UiPart, { kind: "text" }>, "text" | "voiceLine" | "speechEnd">;
const channels = ["answer", "ack", "display", "result"] as const;
const display = "[[cake:display]]";

// A second header can follow prose without a newline. Keep literal examples
// inside code, and withhold unfinished controls until the next delta.
function markedText(text: string) {
  const body = /^[^\n]*\n\s*/.exec(text)?.[0].length ?? text.length;
  const prose = maskCodeSpans(text);
  const last = trailingPrefix(prose);
  if (last >= 0 && last <= body) text = text.slice(0, last);
  return text.replace(
    /\[\[cake:(?:display|answer|ack|result)\]\][ \t]*/g,
    (marker, offset: number) => {
      if (offset > body || prose[offset] !== "[") return marker;
      return offset === body ? "" : "\n";
    },
  );
}

function trailingPrefix(prose: string) {
  const bracket = prose.lastIndexOf("[");
  if (bracket < 0) return -1;
  const last = prose[bracket - 1] === "[" ? bracket - 1 : bracket;
  const suffix = prose.slice(last);
  return channels.some((channel) => {
    const marker = `[[cake:${channel}]]`;
    return suffix.length < marker.length && marker.startsWith(suffix);
  })
    ? last
    : -1;
}

/** Provider slots can split either a leading channel or a display boundary
 * inside ordinary prose. Look for both on the joined run, but keep the keys
 * and streaming cursors of all plain slots preceding the affected slot. */
export function projectVoiceLines(blocks: readonly unknown[], streaming: boolean) {
  const projected = new Map<number, VoiceText>();
  let marked = false;
  for (let i = 0; i < blocks.length;) {
    const first = i;
    const starts: number[] = [];
    let raw = "";
    while (i < blocks.length) {
      const block = blocks[i];
      if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text") break;
      starts.push(raw.length);
      if ("text" in block && typeof block.text === "string") raw += block.text;
      i++;
    }
    if (i === first) {
      i++;
      continue;
    }
    if (!marked && !raw.includes("[")) continue;
    const prose = maskCodeSpans(raw);
    const boundary = prose.indexOf(display);
    const partial = trailingPrefix(prose);
    const end = boundary < 0 ? partial : boundary;
    let index = first;
    let reply: VoiceText | undefined;
    for (const [slot, start] of starts.entries()) {
      const next = starts[slot + 1] ?? raw.length;
      const offset = start + (raw.slice(start, next).match(/^\s*/)?.[0].length ?? 0);
      if (offset < next && prose[offset] === "[") {
        const channel = channels.find((name) => prose.startsWith(`[[cake:${name}]]`, offset));
        if (channel) {
          const line = raw.slice(offset + `[[cake:${channel}]]`.length).replace(/^[ \t]+/, "");
          reply = { text: markedText(line), voiceLine: channel };
        } else if (offset === partial) {
          reply = {
            text: streaming || raw.startsWith("[[ca", offset) ? "" : raw.slice(start),
            voiceLine: "display",
          };
        }
      }
      if (!reply && !marked && end > offset && end < next) {
        const prefix = raw.slice(start, end);
        if (boundary < 0) {
          // Do not flush an unfinished sentence for an ambiguous trailing '['.
          reply =
            streaming || raw.startsWith("[[ca", end)
              ? { text: prefix }
              : { text: raw.slice(start), speechEnd: prefix.length };
        } else {
          const details = raw.slice(end + display.length).replace(/^[ \t]+/, "");
          reply = {
            text: prefix + (prefix.endsWith("\n") ? "" : "\n") + details,
            speechEnd: prefix.length,
          };
        }
      }
      if (reply) {
        index = first + slot;
        break;
      }
      if (marked && offset < next) break;
    }
    if (!reply && marked) reply = { text: raw, voiceLine: "display" };
    // Keep a literal example split across slots inside the same code span for
    // both Markdown and the speech scanner, without interpreting it as a tag.
    if (!reply && starts.length > 1 && raw.includes("[[cake:") && !prose.includes("[[cake:"))
      reply = { text: raw };
    if (!reply) continue;
    if (reply.voiceLine || reply.speechEnd !== undefined) marked = true;
    projected.set(index, reply);
    for (let j = index + 1; j < i; j++) projected.set(j, { text: "" });
  }
  return projected;
}

/** Tree previews and turn results must join split prefixes before textFromContent
 * introduces separators between provider slots. Leave the Pi originals intact. */
export function assistantDisplayText(content: readonly unknown[]) {
  const visible = visibleTaskAttributionContent(content);
  const lines = projectVoiceLines(visible, false);
  if (!lines.size) return textFromContent(visible);
  return textFromContent(
    visible.flatMap((block, index) => {
      const projected = lines.get(index);
      return projected ? (projected.text ? [{ type: "text", text: projected.text }] : []) : [block];
    }),
  );
}
