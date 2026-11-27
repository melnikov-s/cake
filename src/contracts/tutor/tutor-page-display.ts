import type { TutorCitation } from "./tutor-citation";

// Learn Anything's pageTools/pageDisplay convention: the offset is the 1-based PDF page printed as 1.
export const tutorPhysicalPage = (printedPage: number, pageOneOffset: number) =>
  printedPage + pageOneOffset - 1;

export function tutorPageLabel(physicalPage: number, pageOneOffset: number): string {
  if (physicalPage >= pageOneOffset) return String(physicalPage - pageOneOffset + 1);
  if (physicalPage === 1) return "Title";
  let n = physicalPage - 1;
  if (n > 3999) return `PDF ${physicalPage}`;
  let label = "";
  for (const [value, symbol] of [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ] as const) {
    while (n >= value) {
      label += symbol;
      n -= value;
    }
  }
  return label;
}

export function tutorPhysicalCitation(
  book: { readonly id: string; readonly pageCount: number; readonly pageOneOffset: number },
  physicalPage: number,
): TutorCitation | undefined {
  if (!Number.isInteger(physicalPage) || physicalPage < 1 || physicalPage > book.pageCount)
    return undefined;
  return {
    bookId: book.id,
    physicalPage,
    printedPage: tutorPageLabel(physicalPage, book.pageOneOffset),
  };
}

export const normalizeTutorQuote = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/\u00ad/g, "")
    .replace(/(?<=\p{L})-\s+(?=\p{Ll})/gu, "")
    .replace(/\s+/g, " ")
    .trim();
