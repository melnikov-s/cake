/** Markdown is scanned on the cumulative text. A reasoning/tool boundary can
 * finish a line (notably a closing fence) but never adds to raw cursor offsets.
 * A provider slot alone is not a line ending: it could split a quoted string. */
function scanCode(
  text: string,
  slots: readonly number[],
  breaks: readonly number[],
  onInline: (start: number, end: number, ticks: number, closed: boolean) => void,
) {
  if (!text.includes("`") && !text.includes("~~~")) return text;
  let span = 0;
  let spanStart = 0;
  let fence: string | undefined;
  const openers = new Set<number>();
  for (const offset of slots) {
    const match = /^[ \t]{0,3}(?=```|~~~)/.exec(text.slice(offset, offset + 6));
    if (match) openers.add(offset + match[0].length);
  }
  let from = 0;
  let prose = "";
  for (const end of [...breaks, text.length]) {
    prose += text.slice(from, end).replace(/[^\n]+/g, (line, lineStart: number) => {
      const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        return " ".repeat(line.length);
      }
      if (marker && !span) {
        fence = marker;
        return " ".repeat(line.length);
      }
      if (!span && !line.includes("`") && !line.includes("~~~")) return line;
      return line.replace(/`+|~+|[^`~]+/g, (run, column: number) => {
        const offset = from + lineStart + column;
        if (!span && !fence && openers.has(offset)) fence = run;
        if (fence) return " ".repeat(run.length);
        if (run[0] === "`") {
          if (!span) {
            // Odd backslash parity escapes the first backtick only. Inside
            // a code span backslashes have no special meaning.
            let slash = column;
            while (line[slash - 1] === "\\") slash--;
            const escaped = (column - slash) % 2;
            span = run.length - escaped;
            spanStart = offset + escaped;
          } else if (span === run.length) {
            onInline(spanStart, offset + run.length, span, true);
            span = 0;
          }
          return " ".repeat(run.length);
        }
        if (!span && line[column + run.length] === "`") {
          return run.replace(/\\+$/, (slashes) =>
            slashes.length % 2 ? slashes.slice(1) + " " : slashes,
          );
        }
        // Non-space padding avoids mistaking a masked leading span for an indented block.
        return span ? "\u00a0".repeat(run.length) : run;
      });
    });
    from = end;
  }
  if (span) onInline(spanStart, text.length, span, false);
  return prose;
}

/** Speech and control detection use the same Markdown boundaries, but not
 * the same trust rule. An unmatched tick can pair with the *opening* tick
 * in private details. Only a delimited literal of the control itself can
 * hide an inline header; ambiguous controls cut speech off conservatively. */
export function speechMarkdown(
  text: string,
  slots: readonly number[] = [],
  breaks: readonly number[] = [],
) {
  const insideInline = new Set<number>();
  let slot = 0;
  let boundary = 0;
  const ambiguous: [number, number][] = [];
  const prose = scanCode(text, slots, breaks, (start, end, ticks, closed) => {
    const body = text.slice(start + ticks, closed ? end - ticks : end);
    // While a literal is still arriving, the entire open span is already
    // masked. Do not flush the preceding half-sentence as a display cutoff.
    while (boundary < breaks.length && breaks[boundary]! <= start) boundary++;
    const acrossBlocks = boundary < breaks.length && breaks[boundary]! < end;
    const literal = !acrossBlocks && /^\[\[cake:(?:ack|answer|result|display)\]\]$/.test(body);
    if (!literal && /\[\[cake:(?:ack|answer|result|display)\]\]/.test(body)) {
      ambiguous.push([start, end]);
      return;
    }
    if (!closed) return;
    while (slot < slots.length && slots[slot]! < end) {
      const offset = slots[slot++]!;
      if (offset > start) insideInline.add(offset);
    }
  });
  let controls = "";
  let offset = 0;
  for (const [start, end] of ambiguous) {
    controls += prose.slice(offset, start) + text.slice(start, end);
    offset = end;
  }
  controls += prose.slice(offset);
  // A standalone display block can follow a malformed open fence. Even
  // if a later fence in the payload would resume prose, the block remains
  // private. Keep the literal Markdown on screen; never use this fallback
  // to promote any other channel.
  let privacyEnd = controls.indexOf("[[cake:display]]");
  if (slots.length && text.includes("[[cake:display]]") && prose !== text) {
    const boundaries = new Set(breaks);
    for (const start of slots) {
      if (privacyEnd >= 0 && start >= privacyEnd) break;
      if (!boundaries.has(start) && text[start - 1] !== "\n") continue;
      let header = start;
      while (text[header] === " " || text[header] === "\t") header++;
      if (text.startsWith("[[cake:display]]", header)) {
        privacyEnd = start;
        break;
      }
    }
  }
  return { prose, controls, insideInline, privacyEnd };
}

export const voiceChannels = ["answer", "ack", "display", "result"] as const;

export function trailingVoicePrefix(prose: string) {
  const bracket = prose.lastIndexOf("[");
  if (bracket < 0) return -1;
  const last = prose[bracket - 1] === "[" ? bracket - 1 : bracket;
  const suffix = prose.slice(last);
  return voiceChannels.some((channel) => {
    const marker = `[[cake:${channel}]]`;
    return suffix.length < marker.length && marker.startsWith(suffix);
  })
    ? last
    : -1;
}
