/** Replace code with same-length spaces. The cumulative phrase scanner
 * needs the fence lines; a lexical projection across slots masks them too. */
export function maskCodeSpans(
  text: string,
  slots?: readonly number[],
  onInline?: (start: number, end: number) => void,
) {
  if (!text.includes("`") && !text.includes("~~~")) return text;
  let span = 0;
  let spanStart = 0;
  let fence: string | undefined;
  // A provider can put an opening fence at the start of its own Markdown
  // block, without a newline after the preceding prose. But only a complete
  // physical line can close it: a slot can also be part of a quoted string.
  const openers = new Set<number>();
  for (const offset of slots ?? []) {
    const match = /^[ \t]{0,3}(?=```|~~~)/.exec(text.slice(offset, offset + 6));
    if (match) openers.add(offset + match[0].length);
  }
  return text.replace(/[^\n]+/g, (line, lineStart: number) => {
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) {
        fence = undefined;
        return slots ? " ".repeat(line.length) : line;
      }
      return " ".repeat(line.length);
    }
    if (marker && !span) {
      fence = marker;
      return slots ? " ".repeat(line.length) : line;
    }
    if (!span && !line.includes("`") && !line.includes("~~~")) return line;
    return line.replace(/`+|~+|[^`~]+/g, (run, column: number) => {
      const offset = lineStart + column;
      if (!span && !fence && openers.has(offset)) fence = run;
      if (fence) return " ".repeat(run.length);
      if (run[0] === "`") {
        if (!span) {
          span = run.length;
          spanStart = offset;
        } else if (span === run.length) {
          onInline?.(spanStart, offset + run.length);
          span = 0;
        }
        return " ".repeat(run.length);
      }
      // Non-space padding avoids mistaking a masked leading span for an indented block.
      return span ? "\u00a0".repeat(run.length) : run;
    });
  });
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
