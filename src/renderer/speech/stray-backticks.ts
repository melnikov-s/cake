/**
 * Replaces backticks that open no code span, which CommonMark shows as plain characters. The
 * speech scanner treats an open backtick as the start of code, so one typo would silence the
 * rest of the answer. Offsets are preserved.
 *
 * `openAt` is where a still-arriving paragraph may be inside a code span, or -1.
 */
export function closeStrayBackticks(text: string, final: boolean, breaks: readonly number[] = []) {
  if (!text.includes("`")) return { text, openAt: -1 };
  // Never uncover private text that a control marker follows; the scanner decides about that.
  const lastMarker = text.lastIndexOf("[[cake:");
  const characters = text.split("");
  let openAt = -1;
  let fence: string | undefined;
  let paragraph: { at: number; length: number; end: number }[] = [];
  const close = (ended: boolean) => {
    for (let i = 0; i < paragraph.length; i++) {
      const run = paragraph[i]!;
      const closing = paragraph.findIndex((next, at) => at > i && next.length === run.length);
      // The last run may still grow into a longer one, or into a fence.
      const growing = !ended && paragraph[closing]?.end === text.length;
      if (closing >= 0 && !growing) {
        i = closing;
        continue;
      }
      if (!ended) {
        openAt = run.at;
        break;
      }
      if (run.at < lastMarker) continue;
      const apostrophe =
        run.length === 1 &&
        /\p{L}/u.test(text[run.at - 1] ?? "") &&
        /\p{L}/u.test(text[run.at + 1] ?? "");
      characters.fill(apostrophe ? "'" : " ", run.at, run.at + run.length);
    }
    paragraph = [];
  };
  let from = 0;
  for (const end of [...breaks, text.length]) {
    for (const match of text.slice(from, end).matchAll(/[^\n]*(?:\n|$)/g)) {
      const line = match[0];
      const lineStart = from + match.index;
      const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        continue;
      }
      if (marker || (!line.trim() && line.endsWith("\n"))) {
        close(true);
        fence = marker;
        continue;
      }
      for (const run of line.matchAll(/(\\*)(`+)/g)) {
        // Outside code, an odd backslash escapes the first backtick.
        const escaped = run[1]!.length % 2;
        const length = run[2]!.length - escaped;
        const end = lineStart + run.index + run[0].length;
        if (length) paragraph.push({ at: end - length, length, end });
      }
    }
    // A tool call or reasoning between two parts ends the paragraph.
    close(final || end < text.length);
    from = end;
  }
  return { text: characters.join(""), openAt };
}
