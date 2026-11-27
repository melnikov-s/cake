import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";

const pdfAssets = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
export const pdfDocumentOptions = {
  isEvalSupported: false,
  cMapUrl: join(pdfAssets, "cmaps") + sep,
  cMapPacked: true,
  standardFontDataUrl: join(pdfAssets, "standard_fonts") + sep,
};
