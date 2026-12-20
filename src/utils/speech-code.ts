/** Replace code with same-length spaces. The cumulative phrase scanner
 * needs the fence lines; a lexical projection across slots masks them too. */
export function maskCodeSpans(text: string, slots?: readonly number[]) {
  if (!text.includes("`") && !text.includes("~~~")) return text;
  let span = 0;
  let fence: string | undefined;
  const mask = (block: string) =>
    block.replace(/[^\n]+/g, (line) => {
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
      if (!span && !line.includes("`")) return line;
      return line.replace(/`+|[^`]+/g, (run) => {
        if (run[0] === "`") {
          if (!span) span = run.length;
          else if (span === run.length) span = 0;
          return " ".repeat(run.length);
        }
        // Non-space padding avoids mistaking a masked leading span for an indented block.
        return span ? "\u00a0".repeat(run.length) : run;
      });
    });
  if (!slots || slots.length < 2 || (!text.includes("```") && !text.includes("~~~")))
    return mask(text);
  // Separate Markdown slots can start or end with a fence without a
  // literal newline. Scan those boundaries as lines, without introducing
  // characters into speech offsets or breaking a split delimiter run.
  let start = 0;
  let result = "";
  for (const offset of slots) {
    if (offset <= start || text[offset - 1] === "\n" || text[offset] === "\n") continue;
    const before = text.slice(Math.max(start, offset - 3), offset);
    if (text[offset - 1] === text[offset] && (text[offset] === "`" || text[offset] === "~"))
      continue;
    if (
      before !== "```" &&
      before !== "~~~" &&
      !/^[ \t]{0,3}(```|~~~)/.test(text.slice(offset, offset + 6))
    )
      continue;
    result += mask(text.slice(start, offset));
    start = offset;
  }
  return result + mask(text.slice(start));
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
