import { textFromContent } from "./tool-projection";
import { visibleTaskAttributionContent } from "./task-attribution-presentation";
import type { UiPart } from "../../../contracts/conversations/session-contract";

type VoiceLine = NonNullable<Extract<UiPart, { kind: "text" }>["voiceLine"]>;
const channels: readonly VoiceLine[] = ["answer", "ack", "display", "result"];

/** A prefix, not a pair of tags: losing the end of a stream can't open up the
 * details for speech. Only the first line is eligible. Plain prose is unchanged. */
function voiceReply(raw: string, streaming = false) {
  const start = raw.trimStart();
  if (!start.startsWith("[")) return { text: raw };
  for (const voiceLine of channels) {
    const marker = `[[cake:${voiceLine}]]`;
    if (start.startsWith(marker)) {
      const line = start.slice(marker.length).replace(/^[ \t]+/, "");
      // A model may repeat the display prefix at the start of its details.
      // Hide even a partial second marker without parsing arbitrary code examples.
      const details = /^([^\n]*\n\s*)(\[.*)$/s.exec(line);
      const tail = details?.[2];
      if (tail && details?.[1]) {
        const display = "[[cake:display]]";
        if (tail.startsWith(display))
          return { text: details[1] + tail.slice(display.length).trimStart(), voiceLine };
        if (display.startsWith(tail) && (streaming || tail.startsWith("[[ca")))
          return { text: details[1], voiceLine };
      }
      return { text: line, voiceLine };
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
    const first = i;
    let raw = "";
    while (i < blocks.length) {
      const block = blocks[i];
      if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text") break;
      if ("text" in block && typeof block.text === "string") raw += block.text;
      i++;
    }
    if (i === first) {
      i++;
      continue;
    }
    const reply = voiceReply(raw, streaming);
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
