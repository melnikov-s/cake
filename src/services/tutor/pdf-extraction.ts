import { readFile } from "node:fs/promises";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { Option, Schema } from "effect";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { planTutorSections } from "./book-sections.ts";
import {
  tutorPdfPageQuality,
  TUTOR_PDF_SCAN_WARNING,
  type PdfPageQuality,
} from "./pdf-source-quality.ts";
import { pdfDocumentOptions } from "./pdf-worker-assets.ts";
import { TutorPdfWorkerRequest } from "./pdf-worker-contract.ts";

export type PdfChapterStart = { title: string; startPage: number };
export interface ExtractedTutorPdf {
  title: string | null;
  pages: string[];
  pageQualities: PdfPageQuality[];
  bookmarks: PdfChapterStart[];
  pageOneOffset: number | null;
  warning: string | null;
}

const MAX_PAGES = 5000;
const MAX_EXTRACTED_CHARACTERS = 12_000_000;

type TextItem = { text: string; x: number; y: number; height: number; width: number };
const BASELINE_TOLERANCE = 2.5;

function groupRows(items: TextItem[], visual: boolean) {
  const rows: { y: number; height: number; items: TextItem[] }[] = [];
  for (const item of items) {
    const row = rows.at(-1);
    // Nearby column baselines need not align exactly. Only use the wider tolerance for detection.
    const tolerance =
      visual && row
        ? Math.max(BASELINE_TOLERANCE, 0.65 * Math.min(row.height, item.height))
        : BASELINE_TOLERANCE;
    if (row && row.y - item.y <= tolerance) row.items.push(item);
    else rows.push({ y: item.y, height: item.height, items: [item] });
  }
  for (const row of rows) row.items.sort((a, b) => a.x - b.x);
  return rows;
}

function hasRepeatedColumnGap(items: TextItem[]) {
  const alignments = new Map<number, number>();
  for (const row of groupRows(items, true)) {
    const starts = new Set<number>();
    let right = -Infinity;
    for (const item of row.items) {
      if (Number.isFinite(right) && item.x - right >= Math.max(10, row.height * 1.2))
        starts.add(Math.round(item.x / 8));
      right = Math.max(right, item.x + item.width);
    }
    for (const start of starts) {
      const count = (alignments.get(start) ?? 0) + 1;
      // A recurring wide gap with an aligned next block indicates separate text blocks,
      // not a wide heading, an occasional justified line, or ordinary word spacing.
      if (count >= 3) return true;
      alignments.set(start, count);
    }
  }
  return false;
}

// Adapted from Learn Anything's outlinePageCleanup.ts: tolerance-group glyphs
// by vertical position, then read each line from left to right. Do not use that
// ordering when it would mingle independent blocks (columns, tables or diagrams).
function pageText(items: TextItem[]) {
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  if (hasRepeatedColumnGap(items)) return null;
  const lines = groupRows(items, false);
  let text = "";
  for (const [index, line] of lines.entries()) {
    const previous = lines[index - 1];
    const next = line.items
      .map((item) => item.text)
      .join(" ")
      .replace(/[^\S\n]+/g, " ")
      .trim();
    const paragraph = previous && previous.y - line.y > Math.max(14, previous.height * 1.65);
    if (!paragraph && /\p{L}[-\u00ad]$/u.test(text) && /^\p{Ll}/u.test(next)) {
      text = text.slice(0, -1) + next;
    } else {
      text += (index === 0 ? "" : paragraph ? "\n\n" : "\n") + next;
    }
  }
  return text.trim();
}

const PageReference = Schema.Union([
  Schema.Int,
  Schema.Struct({ num: Schema.Int, gen: Schema.Int }),
]);
const DocumentTitle = Schema.Struct({ info: Schema.Struct({ Title: Schema.String }) });

type Bookmark = NonNullable<Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>>[number];
async function readBookmarks(doc: PDFDocumentProxy): Promise<PdfChapterStart[]> {
  const outline = await doc.getOutline();
  const resolve = async (item: Bookmark): Promise<PdfChapterStart | undefined> => {
    const title = item.title.trim();
    const destination = Schema.is(Schema.String)(item.dest)
      ? await doc.getDestination(item.dest)
      : item.dest;
    const ref = Option.getOrUndefined(Schema.decodeUnknownOption(PageReference)(destination?.[0]));
    if (!title || ref === undefined) return;
    const page = Schema.is(Schema.Int)(ref) ? ref : await doc.getPageIndex(ref);
    return { title, startPage: page + 1 };
  };
  // A single container bookmark may wrap all chapters; do not flatten normal subheadings.
  let items: Bookmark[] = outline ?? [];
  while (items.length === 1 && items[0]?.items.length) items = items[0].items;
  const starts = await Promise.all(
    items.slice(0, 200).map((item) => resolve(item).catch(() => undefined)),
  );
  return starts.filter((chapter): chapter is PdfChapterStart => chapter !== undefined);
}

function pageOneFromLabels(labels: string[] | null) {
  const candidates = labels?.flatMap((label, index) =>
    label === "1" && labels[index + 1] === "2" ? [index + 1] : [],
  );
  return candidates?.length === 1 ? (candidates[0] ?? null) : null;
}

async function extract(path: string): Promise<ExtractedTutorPdf> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    ...pdfDocumentOptions,
    data: new Uint8Array(await readFile(path)),
    useSystemFonts: true,
    disableFontFace: true,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages < 1 || doc.numPages > MAX_PAGES)
      throw new Error(`A Tutor PDF must contain 1–${MAX_PAGES} pages`);
    const pages: string[] = [];
    const pageQualities: PdfPageQuality[] = [];
    let characters = 0;
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      try {
        const { items } = await page.getTextContent();
        const text = pageText(
          items.flatMap((item) =>
            "str" in item && item.str.trim()
              ? [
                  {
                    text: item.str,
                    x: Number(item.transform[4]),
                    y: Number(item.transform[5]),
                    height: item.height,
                    width: item.width,
                  },
                ]
              : [],
          ),
        );
        pages.push(text ?? "");
        pageQualities.push(text === null ? "layout" : tutorPdfPageQuality(text));
        characters += text?.length ?? 0;
        if (characters > MAX_EXTRACTED_CHARACTERS)
          throw new Error("This PDF has more extracted text than Tutor can index");
      } finally {
        page.cleanup();
      }
    }
    const [bookmarks, labels, metadata] = await Promise.all([
      readBookmarks(doc).catch(() => []),
      doc.getPageLabels().catch(() => null),
      doc.getMetadata().catch(() => null),
    ]);
    const title =
      Option.getOrUndefined(
        Schema.decodeUnknownOption(DocumentTitle)(metadata),
      )?.info.Title.trim() || null;
    const warnings: string[] = [];
    if (pageQualities.includes("layout"))
      warnings.push(
        "Tutor skips pages with unreliable text reading order. Check those pages in the PDF.",
      );
    if (pageQualities.includes("garbled"))
      warnings.push("Tutor skips pages with garbled text. Check those pages in the PDF.");
    return {
      title,
      pages,
      pageQualities,
      bookmarks,
      pageOneOffset: pageOneFromLabels(labels),
      warning:
        warnings.join(" ") || (pageQualities.includes("readable") ? null : TUTOR_PDF_SCAN_WARNING),
    };
  } finally {
    await task.destroy();
  }
}

async function processRequest() {
  const request = Schema.decodeUnknownSync(TutorPdfWorkerRequest)(workerData);
  switch (request._tag) {
    case "Extract":
      return extract(request.path);
    case "Render": {
      const { renderPdfPageImage } = await import("./pdf-page-image.ts");
      return renderPdfPageImage(request.path, request.physicalPage);
    }
    case "Plan":
      return request.chapters.map((chapter) => planTutorSections(request.pages, chapter));
  }
}

if (!isMainThread && parentPort) {
  const reply = parentPort;
  void processRequest().then(
    (value) => reply.postMessage({ value }),
    (error: unknown) =>
      reply.postMessage({ error: error instanceof Error ? error.message : String(error) }),
  );
}
