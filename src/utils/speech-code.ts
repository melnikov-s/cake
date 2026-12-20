/** Replace code with same-length spaces, retaining fence lines for the
 * cumulative scanner. Even a partial span can contain sentence punctuation. */
export function maskCodeSpans(text: string) {
  if (!text.includes("`") && !text.includes("~~~")) return text;
  let span = 0;
  let fence: string | undefined;
  return text.replace(/[^\n]+/g, (line) => {
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) {
        fence = undefined;
        return line;
      }
      return " ".repeat(line.length);
    }
    if (marker && !span) {
      fence = marker;
      return line;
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
}
