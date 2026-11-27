import type { TutorPdfPageQuality } from "../../contracts/tutor/tutor-state";

export type PdfPageQuality = TutorPdfPageQuality | "readable";

export function canUseTutorPdfText(quality: PdfPageQuality) {
  return quality === "readable" || quality === "sparse";
}

export const TUTOR_PDF_SCAN_WARNING =
  "Little or no readable text was found. This PDF may be scanned. Tutor can inspect one explicitly requested page image with a vision-capable model; text search does not use OCR.";

// Learn Anything classifies empty, low-density and garbled pages independently.
// With PDF.js as Cake's only extractor, classification must not imply an OCR fallback.
export function tutorPdfPageQuality(text: string): Exclude<PdfPageQuality, "layout"> {
  const compact = text.trim();
  if (!compact) return "empty";
  const corrupt = compact.match(/\uFFFD|\p{Co}|(?:Ã.|Â.|â€)/gu)?.length ?? 0;
  if (corrupt > 1 && corrupt / compact.length > 0.015) return "garbled";
  if (compact.length < 20) return "sparse";
  return "readable";
}
