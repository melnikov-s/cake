import { pathToFileURL } from "node:url";
import { createCanvas, DOMMatrix, ImageData, Path2D, type Canvas } from "@napi-rs/canvas";
import { pdfDocumentOptions } from "./pdf-worker-assets.ts";
import {
  MAX_TUTOR_PAGE_IMAGE_BYTES,
  MAX_TUTOR_PAGE_IMAGE_DIMENSION,
} from "./pdf-worker-contract.ts";

type CanvasAndContext = { canvas: Canvas; context: ReturnType<Canvas["getContext"]> };

// PDF.js' ordinary Node canvas factory loads node-canvas. Use the shipped N-API
// prebuild, and install its geometry primitives before PDF.js initializes.
class TutorCanvasFactory {
  create(width: number, height: number): CanvasAndContext {
    const canvas = createCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  }
  reset({ canvas }: CanvasAndContext, width: number, height: number) {
    canvas.width = width;
    canvas.height = height;
  }
  destroy(entry: CanvasAndContext) {
    this.reset(entry, 1, 1);
  }
}

export async function renderPdfPageImage(path: string, physicalPage: number) {
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    ...pdfDocumentOptions,
    url: pathToFileURL(path),
    disableAutoFetch: true,
    disableStream: true,
    CanvasFactory: TutorCanvasFactory,
    disableFontFace: true,
    useSystemFonts: false,
    // Bound PDF.js' source image decoder independently of the output canvas.
    maxImageSize: 40_000_000,
    stopAtErrors: true,
  });
  try {
    const pdf = await task.promise;
    if (physicalPage > pdf.numPages) throw new Error("That page is not in the PDF");
    const page = await pdf.getPage(physicalPage);
    try {
      const natural = page.getViewport({ scale: 1 });
      const longEdge = Math.max(natural.width, natural.height);
      if (!Number.isFinite(longEdge) || longEdge <= 0) throw new Error("Invalid PDF page size");
      const viewport = page.getViewport({ scale: MAX_TUTOR_PAGE_IMAGE_DIMENSION / longEdge });
      const width = Math.min(
        MAX_TUTOR_PAGE_IMAGE_DIMENSION,
        Math.max(1, Math.ceil(viewport.width)),
      );
      const height = Math.min(
        MAX_TUTOR_PAGE_IMAGE_DIMENSION,
        Math.max(1, Math.ceil(viewport.height)),
      );
      const canvas = createCanvas(width, height);
      // SAFETY: PDF.js uses the standard 2D drawing subset implemented by this
      // native context. The worker render test verifies actual pixels across this boundary.
      const canvasContext = canvas.getContext("2d") as CanvasAndContext["context"] &
        CanvasRenderingContext2D;
      await page.render({ canvasContext, viewport }).promise;
      let bytes = canvas.toBuffer("image/png");
      let mimeType: "image/png" | "image/jpeg" = "image/png";
      if (bytes.length > MAX_TUTOR_PAGE_IMAGE_BYTES) {
        mimeType = "image/jpeg";
        bytes = canvas.toBuffer(mimeType, 82);
      }
      if (bytes.length > MAX_TUTOR_PAGE_IMAGE_BYTES) throw new Error("PDF page image is too large");
      return { data: bytes.toString("base64"), mimeType, width, height };
    } finally {
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}
