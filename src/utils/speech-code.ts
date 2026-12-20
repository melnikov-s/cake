const display = "[[cake:display]]";

/** Markdown is scanned on the cumulative text. A reasoning/tool boundary can
 * finish a line (notably a closing fence) but never adds to raw cursor offsets.
 * A provider slot alone is not a line ending: it could split a quoted string. */
function scanCode(
  text: string,
  slots: readonly number[],
  breaks: readonly number[],
  literals: Set<number>,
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
  let slot = 0;
  let from = 0;
  let prose = "";
  for (const end of [...breaks, text.length]) {
    prose += text.slice(from, end).replace(/[^\n]+/g, (line, lineStart: number) => {
      const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        // Only embedded examples in a code content line are literal. A
        // fence delimiter or indentation is not evidence of code before
        // the header. A later closing fence cannot establish that either.
        if (!marker && line.includes(display)) {
          const lineOffset = from + lineStart;
          for (const match of line.matchAll(/\[\[cake:display\]\]/g)) {
            const at = lineOffset + match.index;
            while (slot < slots.length && slots[slot]! <= at) slot++;
            const start = Math.max(lineOffset, slots[slot - 1] ?? 0);
            // A standalone or split control is ambiguous even if an open
            // fence makes it appear adjacent to the previous code slot.
            if (
              (slots[slot] ?? text.length) >= at + display.length &&
              /[^\s`~]/.test(text.slice(start, at))
            )
              literals.add(at);
          }
        }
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

/** The transcript interprets only visible controls. Speech stops at the
 * first raw display marker unless it is a positively identified literal.
 * A hidden or ambiguous marker never needs to be rewritten to be silent. */
export function speechMarkdown(
  text: string,
  slots: readonly number[] = [],
  breaks: readonly number[] = [],
) {
  const insideInline = new Set<number>();
  let slot = 0;
  let boundary = 0;
  const literals = new Set<number>();
  const ambiguous: [number, number][] = [];
  const prose = scanCode(text, slots, breaks, literals, (start, end, ticks, closed) => {
    const body = text.slice(start + ticks, closed ? end - ticks : end);
    // While a literal is still arriving, the entire open span is already
    // masked. Do not flush the preceding half-sentence as a display cutoff.
    while (boundary < breaks.length && breaks[boundary]! <= start) boundary++;
    const acrossBlocks = boundary < breaks.length && breaks[boundary]! < end;
    const literal = !acrossBlocks && /^\[\[cake:(?:ack|answer|result|display)\]\]$/.test(body);
    if (literal && body === display) literals.add(start + ticks);
    if (closed && !acrossBlocks && !body.includes("\n")) {
      for (const quote of body.matchAll(/(['"])\[\[cake:display\]\]\1/g))
        literals.add(start + ticks + quote.index + 1);
    }
    // An open tick can pair with the opening delimiter of private code.
    // Do not expose its contents to transcript control replacement.
    if (!literal && !body.includes(display) && /\[\[cake:(?:ack|answer|result)\]\]/.test(body)) {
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
  let privacyEnd = text.indexOf(display);
  while (privacyEnd >= 0 && literals.has(privacyEnd))
    privacyEnd = text.indexOf(display, privacyEnd + display.length);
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
