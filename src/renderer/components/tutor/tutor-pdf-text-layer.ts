import { normalizeTutorQuote } from "../../../contracts/tutor/tutor-page-display";

// Adapted from Learn Anything's usePDFSelection: native DOM Range inside the
// active text layer, with the capture anchor relative to its physical page.
export function tutorPdfSelection(page: HTMLElement | null) {
  const layer = page?.querySelector(".textLayer");
  const selection = window.getSelection();
  if (!page || !layer || !selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!layer.contains(range.startContainer) || !layer.contains(range.endContainer)) return null;
  const quote = normalizeTutorQuote(selection.toString()).slice(0, 1200).trim();
  if (!quote) return null;
  const rect = range.getBoundingClientRect();
  const bounds = page.getBoundingClientRect();
  if (!bounds.height || !bounds.width) return null;
  return {
    quote,
    top: Math.max(0, Math.min(100, (100 * (rect.bottom - bounds.top)) / bounds.height)),
  };
}

type Point = { node: Text; start: number; end: number };
export function tutorPdfQuoteRange(page: HTMLElement, quote: string): Range | undefined {
  const needle = normalizeTutorQuote(quote);
  if (!needle) return;
  // Track each normalized code unit back to a glyph's DOM text position so a
  // quote can span line breaks, font runs, and ligatures without changing the text layer.
  let contents = "";
  const offsets: Point[] = [];
  const add = (value: string, point: Point) => {
    for (let i = 0; i < value.length; i++) {
      const char = value[i] ?? "";
      if (/\s/.test(char)) {
        if (!contents || contents.endsWith(" ")) continue;
        contents += " ";
      } else {
        contents += char;
      }
      offsets.push(point);
    }
  };
  const layer = page.querySelector(".textLayer");
  if (!layer) return;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (!(current instanceof Text) || !current.data.trim()) continue;
    const text = current.data;
    if (/\p{L}[-\u00ad]$/u.test(contents) && /^\p{Ll}/u.test(text.trim())) {
      contents = contents.slice(0, -1);
      offsets.pop();
    } else {
      add(" ", { node: current, start: 0, end: 0 });
    }
    let start = 0;
    for (const cluster of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
      const raw = cluster[0];
      const end = start + raw.length;
      add(raw.normalize("NFKC").replace(/\u00ad/g, ""), { node: current, start, end });
      start = end;
    }
  }
  const index = contents.indexOf(needle);
  const first = offsets[index];
  const last = offsets[index + needle.length - 1];
  if (index < 0 || !first || !last) return;
  const range = document.createRange();
  range.setStart(first.node, first.start);
  range.setEnd(last.node, last.end);
  return range;
}

// The single-page equivalent of Learn Anything's pdfAutoFit.ts; reserve one CSS
// pixel for rounding after accounting for the scroller's fixed padding.
export function tutorPdfFitScale(availableWidth: number, intrinsicWidth: number) {
  return Math.min(3, Math.max(0.05, (availableWidth - 1) / intrinsicWidth));
}
