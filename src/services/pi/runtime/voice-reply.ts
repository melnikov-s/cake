import { textFromContent } from "./tool-projection";
import { visibleTaskAttributionContent } from "./task-attribution-presentation";
import type { UiPart } from "../../../contracts/conversations/session-contract";

type VoiceLine = NonNullable<Extract<UiPart, { kind: "text" }>["voiceLine"]>;
const channels: readonly VoiceLine[] = ["answer", "ack", "display", "result"];

// A second header can follow prose without a newline, including across two
// provider slots. End the spoken line before it. Hold ambiguous suffixes until
// the next delta so neither a control fragment nor its payload enters speech.
function markedText(text: string) {
  // A redundant header may also open the details after blank lines. Don't
  // rewrite examples inside the body (in particular, fenced source code).
  const body = /^[^\n]*\n\s*/.exec(text)?.[0].length ?? text.length;
  const bracket = text.lastIndexOf("[");
  const last = text[bracket - 1] === "[" ? bracket - 1 : bracket;
  const suffix = last >= 0 && last <= body ? text.slice(last) : "";
  if (
    suffix &&
    channels.some((channel) => {
      const marker = `[[cake:${channel}]]`;
      return suffix.length < marker.length && marker.startsWith(suffix);
    })
  )
    text = text.slice(0, last);
  return text.replace(
    /\[\[cake:(?:display|answer|ack|result)\]\][ \t]*/g,
    (marker, offset: number) => {
      if (offset > body) return marker;
      return offset === body ? "" : "\n";
    },
  );
}

/** A prefix, not a pair of tags: losing the end of a stream can't open up the
 * details for speech. Only the first line is eligible. Plain prose is unchanged. */
function voiceReply(raw: string, streaming = false) {
  const start = raw.trimStart();
  if (!start.startsWith("[")) return { text: raw };
  for (const voiceLine of channels) {
    const marker = `[[cake:${voiceLine}]]`;
    if (start.startsWith(marker)) {
      const line = start.slice(marker.length).replace(/^[ \t]+/, "");
      return { text: markedText(line), voiceLine };
    }
    if (marker.startsWith(start) && (streaming || start.startsWith("[[ca")))
      return { text: "", voiceLine: "display" as const };
  }
  return { text: raw };
}

/** Provider text slots can split even the control prefix. Coalesce only a
 * marked run, keeping its first slot key across deltas and persisted replay.
 * Later slots after a tool/thinking boundary must opt back in to speech. */
export function projectVoiceLines(blocks: readonly unknown[], streaming: boolean) {
  const projected = new Map<number, ReturnType<typeof voiceReply>>();
  let marked = false;
  for (let i = 0; i < blocks.length;) {
    let first = i;
    let raw = "";
    const candidates: { index: number; offset: number }[] = [];
    while (i < blocks.length) {
      const block = blocks[i];
      if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text") break;
      if ("text" in block && typeof block.text === "string") {
        if (block.text.trimStart().startsWith("["))
          candidates.push({ index: i, offset: raw.length });
        raw += block.text;
      }
      i++;
    }
    if (i === first) {
      i++;
      continue;
    }
    let reply = voiceReply(raw, streaming);
    // Plain slots keep their own keys and prose behavior before a marked slot.
    if (!marked && !reply.voiceLine) {
      for (const { index, offset } of candidates) {
        if (!offset) continue;
        reply = voiceReply(raw.slice(offset), streaming);
        if (reply.voiceLine) {
          first = index;
          break;
        }
      }
    }
    if (!reply.voiceLine && !marked) continue;
    marked = true;
    projected.set(first, reply.voiceLine ? reply : { text: raw, voiceLine: "display" });
    for (let j = first + 1; j < i; j++) projected.set(j, { text: "" });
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
