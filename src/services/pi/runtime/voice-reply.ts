import { textFromContent } from "./tool-projection";
import { visibleTaskAttributionContent } from "./task-attribution-presentation";
import {
  speechMarkdown,
  trailingVoicePrefix as trailingPrefix,
  voiceChannels as channels,
} from "../../../utils/speech-code";
import type { UiPart } from "../../../contracts/conversations/session-contract";

type VoiceText = Pick<Extract<UiPart, { kind: "text" }>, "text" | "voiceLine" | "speechEnd">;
const display = "[[cake:display]]";

// A second header can follow prose without a newline. Keep literal examples
// inside code, and withhold unfinished controls until the next delta.
function markedText(text: string) {
  const body = /^[^\n]*\n\s*/.exec(text)?.[0].length ?? text.length;
  const { controls: prose } = speechMarkdown(text);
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

/** Build one lexical view of the original. Reasoning and tools stay in place;
 * they are neither speech nor a reason to reset a code span or split a header. */
function textRuns(blocks: readonly unknown[]) {
  const runs: { first: number; offsets: number[]; end: number }[] = [];
  let text = "";
  for (const [index, block] of blocks.entries()) {
    if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text")
      continue;
    let run = runs.at(-1);
    if (!run || run.first + run.offsets.length !== index) {
      run = { first: index, offsets: [], end: text.length };
      runs.push(run);
    }
    run.offsets.push(text.length);
    if ("text" in block && typeof block.text === "string") text += block.text;
    run.end = text.length;
  }
  const offsets = runs.flatMap((run) => run.offsets);
  const breaks = runs.slice(1).map((run) => run.offsets[0]!);
  const { controls: masked, insideInline, privacyEnd } = speechMarkdown(text, offsets, breaks);
  // A result at a slot boundary starts a separate reply,
  // even when an acknowledgement and a result have only a newline between
  // them. Display content belongs to the preceding reply, never a new one.
  const replies: typeof runs = [];
  for (const run of runs) {
    let start = 0;
    for (let slot = 1; slot < run.offsets.length; slot++) {
      const offset = run.offsets[slot]!;
      if (privacyEnd >= 0 && privacyEnd <= offset) break;
      const next = run.offsets[slot + 1] ?? run.end;
      const indent = text.slice(offset, next).match(/^\s*/)?.[0].length ?? 0;
      if (offset + indent >= next || !masked.startsWith("[[cake:result]]", offset + indent))
        continue;
      replies.push({
        first: run.first + start,
        offsets: run.offsets.slice(start, slot),
        end: offset,
      });
      start = slot;
    }
    replies.push(
      start ? { ...run, first: run.first + start, offsets: run.offsets.slice(start) } : run,
    );
  }
  return { runs: replies, text, masked, insideInline, privacyEnd };
}

/** A marker can be interrupted by several non-text blocks. Give just the
 * control characters to the run where the marker ends, never moving prose. */
function alignHeader(masked: string, end: number) {
  const window = Math.max(0, end - display.length);
  const partial = trailingPrefix(masked.slice(window, end));
  if (partial < 0) return end;
  const start = window + partial;
  return channels.some((name) => {
    const marker = `[[cake:${name}]]`;
    return masked.startsWith(marker, start) || marker.startsWith(masked.slice(start));
  })
    ? start
    : end;
}

export function projectVoiceLines(blocks: readonly unknown[], streaming: boolean) {
  const projected = new Map<number, VoiceText>();
  const { runs, text, masked, insideInline, privacyEnd } = textRuns(blocks);
  let marked = false;
  let from = 0;
  for (const { first, offsets, end: originalEnd } of runs) {
    const to = originalEnd === text.length ? originalEnd : alignHeader(masked, originalEnd);
    const alreadySilent = privacyEnd >= 0 && privacyEnd < from;
    const raw = text.slice(from, to);
    const prose = masked.slice(from, to);
    const starts = offsets.map((offset, slot) => (slot === 0 ? 0 : Math.min(offset, to) - from));
    from = to;
    if (to < originalEnd) {
      for (const [slot, offset] of offsets.entries()) {
        if ((offsets[slot + 1] ?? originalEnd) > to)
          projected.set(first + slot, { text: text.slice(offset, to) });
      }
    }
    if (!marked && !insideInline.size && !raw.includes("[")) continue;
    const boundary = prose.indexOf(display);
    const partial = trailingPrefix(prose);
    const end = boundary < 0 ? partial : boundary;
    let index = first;
    let reply: VoiceText | undefined;
    for (let slot = 0; slot < starts.length;) {
      // Join only slots that share an inline code span. Never change the
      // render key of preceding prose when a literal marker arrives later.
      const start = starts[slot]!;
      let after = slot + 1;
      while (after < offsets.length && insideInline.has(offsets[after]!)) {
        projected.set(first + after, { text: "" });
        after++;
      }
      const next = starts[after] ?? raw.length;
      if (after > slot + 1) projected.set(first + slot, { text: raw.slice(start, next) });
      const offset = start + (raw.slice(start, next).match(/^\s*/)?.[0].length ?? 0);
      if (offset < next && prose[offset] === "[") {
        const channel = channels.find((name) => prose.startsWith(`[[cake:${name}]]`, offset));
        if (channel) {
          const line = raw.slice(offset + `[[cake:${channel}]]`.length).replace(/^[ \t]+/, "");
          reply = { text: markedText(line), voiceLine: alreadySilent ? "display" : channel };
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
      slot = after;
    }
    if (!reply && marked) reply = { text: raw, voiceLine: "display" };
    if (!reply) continue;
    if (reply.voiceLine || reply.speechEnd !== undefined) marked = true;
    projected.set(index, reply);
    for (let j = index + 1; j < first + starts.length; j++) projected.set(j, { text: "" });
  }
  return projected;
}

/** Tree previews and turn results must join split prefixes before textFromContent
 * introduces separators between provider slots. Leave the Pi originals intact. */
export function assistantDisplayText(content: readonly unknown[], stopReason?: string) {
  const stopped = stopReason === "aborted" || stopReason === "error";
  // A metadata-only slot has no visible row and must not introduce a blank line.
  const visible = visibleTaskAttributionContent(content, stopped).filter(
    (block, index) => block === content[index] || textFromContent([block]) !== "",
  );
  const lines = projectVoiceLines(visible, stopped || stopReason === "length");
  if (!lines.size) return textFromContent(visible);
  return textFromContent(
    visible.flatMap((block, index) => {
      const projected = lines.get(index);
      return projected ? (projected.text ? [{ type: "text", text: projected.text }] : []) : [block];
    }),
  );
}
