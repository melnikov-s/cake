const SECTION_TARGET = 2450;
export const SECTION_BUDGET = 3000;

// Estimate by lexical shape rather than treating Unicode text/punctuation as four ASCII chars/token.
export function tutorTokenEstimate(text: string) {
  let size = 0;
  for (const match of text.matchAll(/[a-zA-Z0-9]+|\s+|[\u0080-\u{10ffff}]|./gu)) {
    const token = match[0];
    size += /^[a-zA-Z]/.test(token)
      ? Math.ceil(token.length / 4)
      : /^[0-9]/.test(token)
        ? Math.ceil(token.length / 3)
        : /^\s/.test(token)
          ? Math.ceil(token.length / 4)
          : token.charCodeAt(0) > 127
            ? Buffer.byteLength(token, "utf8")
            : 1;
  }
  return size;
}

export interface PlannedTutorSection {
  title: string;
  startPage: number;
  endPage: number;
  text: string;
  tokenEstimate: number;
}

function splitParagraph(paragraph: string, budget: number): string[] {
  let rest = paragraph.trim();
  const parts: string[] = [];
  while (rest) {
    if (rest.length <= budget * 4 && tutorTokenEstimate(rest) <= budget) {
      parts.push(rest);
      break;
    }
    let lo = 1;
    let hi = Math.min(rest.length, budget * 4);
    while (lo < hi) {
      const pivot = Math.ceil((lo + hi) / 2);
      if (tutorTokenEstimate(rest.slice(0, pivot)) <= budget) lo = pivot;
      else hi = pivot - 1;
    }
    let cut = rest.lastIndexOf(" ", lo);
    if (cut < lo * 0.65) cut = lo;
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1] ?? "")) cut--;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return parts;
}

// Like the Learn Anything section-plan validator, chapter pages stay ordered and inclusive.
// Unlike that page-only plan, this also splits oversized single pages without losing provenance.
export function planTutorSections(
  pages: readonly string[],
  chapter: { startPage: number; endPage: number },
): PlannedTutorSection[] {
  const sections: PlannedTutorSection[] = [];
  let text = "";
  let start = chapter.startPage;
  let end = start;
  let heading = "";
  const flush = () => {
    if (!text) return;
    sections.push({
      title: heading || `Section ${sections.length + 1}`,
      startPage: start,
      endPage: end,
      text,
      tokenEstimate: tutorTokenEstimate(text),
    });
    text = "";
    heading = "";
  };
  for (let page = chapter.startPage; page <= chapter.endPage; page++) {
    const paragraphs = (pages[page - 1] ?? "")
      .split(/\n\s*\n/g)
      .flatMap((part) => splitParagraph(part, SECTION_BUDGET - 24));
    for (const piece of paragraphs.length ? paragraphs : [""]) {
      const firstLine = piece.split("\n", 1)[0] ?? "";
      const sectionHeading = /^(?:section\s+\d+(?:\.\d+)*|\d+(?:\.\d+)+)\s+.{2,90}$/i.test(
        firstLine,
      )
        ? firstLine
        : "";
      const marker = `[PDF page ${page}]`;
      const append = () =>
        `${text ? "\n\n" : ""}${!text || page !== end ? `${marker}\n` : ""}${piece}`;
      const tokens = tutorTokenEstimate(text);
      if (
        text &&
        ((sectionHeading && tokens >= 1700) ||
          tokens >= SECTION_TARGET ||
          tutorTokenEstimate(text + append()) > SECTION_BUDGET)
      )
        flush();
      if (!text) {
        start = page;
        heading = sectionHeading;
      }
      text += append();
      end = page;
    }
  }
  flush();
  return sections;
}
