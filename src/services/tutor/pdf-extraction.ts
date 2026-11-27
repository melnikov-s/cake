import { readFile } from "node:fs/promises";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { Option, Schema } from "effect";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { planTutorSections } from "./book-sections.ts";
import { tutorPdfPageQuality, TUTOR_PDF_SCAN_WARNING } from "./pdf-source-quality.ts";
import { pdfDocumentOptions } from "./pdf-worker-assets.ts";
import { TutorPdfWorkerRequest } from "./pdf-worker-contract.ts";

export type PdfChapterStart = { title: string; startPage: number };
export interface ExtractedTutorPdf {
  title: string | null;
  pages: string[];
  bookmarks: PdfChapterStart[];
  pageOneOffset: number | null;
  warning: string | null;
}

const MAX_PAGES = 5000;
const MAX_EXTRACTED_CHARACTERS = 12_000_000;

// Adapted from Learn Anything's outlinePageCleanup.ts: tolerance-group glyphs
// by vertical position, then read each line from left to right.
function pageText(items: { text: string; x: number; y: number; height: number }[]) {
  const lines: { y: number; height: number; items: typeof items }[] = [];
  for (const item of items.sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - item.y) <= 2.5) line.items.push(item);
    else lines.push({ y: item.y, height: item.height, items: [item] });
  }
  let text = "";
  for (const [index, line] of lines.entries()) {
    const previous = lines[index - 1];
    const next = line.items
      .sort((a, b) => a.x - b.x)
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
    let characters = 0;
    let readable = 0;
    let garbled = 0;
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
                  },
                ]
              : [],
          ),
        );
        pages.push(text);
        characters += text.length;
        const quality = tutorPdfPageQuality(text);
        if (quality === "readable") readable++;
        if (quality === "garbled") garbled++;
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
    return {
      title,
      pages,
      bookmarks,
      pageOneOffset: pageOneFromLabels(labels),
      warning: !readable
        ? TUTOR_PDF_SCAN_WARNING
        : garbled
          ? "Some pages have garbled text and are excluded from Tutor’s text search. Check the PDF directly."
          : null,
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
    case "Plan": {
      const pageQualities = request.pages.map(tutorPdfPageQuality);
      const source = request.pages.map((page, i) => (pageQualities[i] === "garbled" ? "" : page));
      return {
        pageQualities,
        plans: request.chapters.map((chapter) => planTutorSections(source, chapter)),
      };
    }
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
