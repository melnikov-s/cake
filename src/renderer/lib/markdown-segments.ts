export type MarkdownSegment = {
  readonly kind: "text" | "code" | "link";
  readonly source: string;
};

type Range = { readonly start: number; readonly end: number };

/** A list item continues at its content column; a blockquote continues at its marker. */
type Container = "quote" | { readonly width: number };

const inlineCodeOrLink = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|!?\[[^\]]*\]\([^)]+\))/g;
const listMarker = /(?:[-+*]|\d{1,9}[.)])(?=[ \t\r\n]|$)/y;

const isBlank = (character: string | undefined) =>
  character === undefined || character === "\n" || character === "\r";

function markerEnd(markdown: string, start: number) {
  const marker = markdown[start];
  let end = start;
  while (markdown[end] === marker) end++;
  return end;
}

/**
 * Finds fenced code blocks, from the opening marker to the end of the closing line. An unclosed
 * fence runs to the end of its list item or blockquote, or of the text. One pass over the lines,
 * because this runs on the whole message at every streaming update.
 */
export function fencedCodeRanges(markdown: string): Range[] {
  const ranges: Range[] = [];
  let containers: Container[] = [];
  let fence: { start: number; marker: string } | undefined;
  let position = 0;
  let column = 0;
  /** The column where the content of the innermost open container starts. */
  let base = 0;

  const skipIndentation = () => {
    for (; ; position++) {
      if (markdown[position] === " ") column++;
      else if (markdown[position] === "\t") column += 4 - (column % 4);
      else return;
    }
  };
  const enterQuote = () => {
    position++;
    column++;
    base = column;
    if (markdown[position] === " " || markdown[position] === "\t") base++;
    skipIndentation();
  };

  const indexOrEnd = (marker: string, from: number) => {
    const index = markdown.indexOf(marker, from);
    return index < 0 ? markdown.length : index;
  };
  let backticks = -1;
  let tildes = -1;
  let lineStart = 0;
  while (lineStart < markdown.length) {
    if (!fence && Math.min(backticks, tildes) < lineStart) {
      if (backticks < lineStart) backticks = indexOrEnd("```", lineStart);
      if (tildes < lineStart) tildes = indexOrEnd("~~~", lineStart);
      const marker = Math.min(backticks, tildes);
      if (marker === markdown.length) break;
      // The lines before the next marker matter only if it can be inside a list item or quote.
      const markerLine = Math.max(lineStart, markdown.lastIndexOf("\n", marker) + 1);
      if (!" \t>".includes(markdown[markerLine]!)) {
        lineStart = markerLine;
        containers = [];
      }
    }
    if (fence && containers.length === 0) {
      // Nothing but its own marker can close this fence, so skip the lines without one.
      const candidate = markdown.indexOf(fence.marker, lineStart);
      if (candidate < 0) break;
      lineStart = Math.max(lineStart, markdown.lastIndexOf("\n", candidate) + 1);
    }
    const lineBreak = markdown.indexOf("\n", lineStart);
    const lineEnd = lineBreak < 0 ? markdown.length : lineBreak;
    position = lineStart;
    column = 0;
    base = 0;
    skipIndentation();

    let matched = 0;
    for (const container of containers) {
      if (container === "quote") {
        if (markdown[position] !== ">" || column - base > 3) break;
        enterQuote();
      } else if (!isBlank(markdown[position])) {
        if (column - base < container.width) break;
        base += container.width;
      }
      matched++;
    }

    if (fence && matched < containers.length) {
      ranges.push({ start: fence.start, end: lineStart - 1 });
      fence = undefined;
    }
    if (fence) {
      if (column - base <= 3 && markdown.startsWith(fence.marker, position)) {
        position = markerEnd(markdown, position);
        skipIndentation();
        if (isBlank(markdown[position])) {
          ranges.push({ start: fence.start, end: lineEnd });
          fence = undefined;
        }
      }
      lineStart = lineEnd + 1;
      continue;
    }

    if (matched < containers.length) containers = containers.slice(0, matched);
    while (column - base <= 3) {
      if (markdown[position] === ">") {
        containers.push("quote");
        enterQuote();
        continue;
      }
      listMarker.lastIndex = position;
      const marker = listMarker.exec(markdown)?.[0];
      if (!marker) break;
      const itemBase = base;
      position += marker.length;
      column += marker.length;
      base = column + 1;
      skipIndentation();
      // Up to four spaces belong to the marker. More of them start indented code.
      if (!isBlank(markdown[position]) && column - base <= 3) base = column;
      containers.push({ width: base - itemBase });
    }

    const character = markdown[position];
    if (column - base <= 3 && (character === "`" || character === "~")) {
      const end = markerEnd(markdown, position);
      const inline = character === "`" && markdown.slice(end, lineEnd).includes("`");
      if (end - position >= 3 && !inline)
        fence = { start: position, marker: markdown.slice(position, end) };
    }
    lineStart = lineEnd + 1;
  }
  if (fence) ranges.push({ start: fence.start, end: markdown.length });
  return ranges;
}

/** Splits message text so that callers can rewrite prose without changing code or links. */
export function markdownSegments(markdown: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  const addProse = (prose: string) => {
    prose.split(inlineCodeOrLink).forEach((source, index) => {
      if (!source) return;
      const kind =
        index % 2 === 0 ? "text" : source[0] === "`" || source[0] === "~" ? "code" : "link";
      segments.push({ kind, source });
    });
  };
  let end = 0;
  for (const range of fencedCodeRanges(markdown)) {
    addProse(markdown.slice(end, range.start));
    segments.push({ kind: "code", source: markdown.slice(range.start, range.end) });
    end = range.end;
  }
  addProse(markdown.slice(end));
  return segments;
}
