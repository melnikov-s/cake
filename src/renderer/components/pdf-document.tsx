import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { cn } from "@/lib/utils";

/** iPads refuse larger canvases. */
const MAX_CANVAS_PIXELS = 16_777_216;
const MAX_CANVAS_SIDE = 16_384;

interface OpenPdf {
  readonly document: PDFDocumentProxy;
  /** Width by height of the first page, which stands in for pages that are not loaded yet. */
  readonly aspectRatio: number;
}

/** The pages of a PDF, each drawn while it is near the visible part. */
export function PdfDocument({
  bytes,
  fill,
  onUnreadable,
}: {
  bytes: Uint8Array;
  /** The surface around it scrolls. Otherwise the document has its own scroll area. */
  fill: boolean;
  onUnreadable(): void;
}) {
  const [pdf, setPdf] = useState<OpenPdf>();
  const unreadable = useRef(onUnreadable);
  unreadable.current = onUnreadable;

  useEffect(() => {
    let closed = false;
    let close = () => {};
    const open = async () => {
      const { openPdf } = await import("../lib/pdf");
      if (closed) return;
      const task = openPdf(bytes);
      close = () => void task.destroy();
      const document = await task.promise;
      const { width, height } = (await document.getPage(1)).getViewport({ scale: 1 });
      if (!closed) setPdf({ document, aspectRatio: width / height });
    };
    void open().catch((error: unknown) => {
      if (closed) return;
      console.warn("[cake] PDF is not readable", error);
      unreadable.current();
    });
    return () => {
      closed = true;
      setPdf(undefined);
      close();
    };
  }, [bytes]);

  return (
    <div
      className={cn(
        "flex min-h-48 flex-col gap-3 rounded-lg border border-border/65 bg-muted/35 p-3",
        !fill && "max-h-[70vh] overflow-y-auto",
      )}
      aria-busy={!pdf}
    >
      {pdf &&
        Array.from({ length: pdf.document.numPages }, (_, index) => (
          <PdfPage key={index} pdf={pdf} number={index + 1} />
        ))}
    </div>
  );
}

function PdfPage({ pdf, number }: { pdf: OpenPdf; number: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [width, setWidth] = useState(0);
  const [aspectRatio, setAspectRatio] = useState(pdf.aspectRatio);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = ref.current!;
    const margins = { rootMargin: "100% 0px", scrollMargin: "100% 0px" };
    const visibility = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)!.isIntersecting),
      margins,
    );
    const size = new ResizeObserver(() => setWidth(element.clientWidth));
    visibility.observe(element);
    size.observe(element);
    return () => {
      visibility.disconnect();
      size.disconnect();
    };
  }, []);

  useEffect(() => {
    const element = ref.current!;
    if (!near || width === 0) {
      // A long document would otherwise use up the device's canvas memory.
      element.replaceChildren();
      return;
    }
    let stopped = false;
    let stop = () => {};
    const draw = async () => {
      const page = await pdf.document.getPage(number);
      if (stopped) return;
      const natural = page.getViewport({ scale: 1 });
      setAspectRatio(natural.width / natural.height);
      const height = (width * natural.height) / natural.width;
      const density = Math.min(
        window.devicePixelRatio,
        Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
        MAX_CANVAS_SIDE / Math.max(width, height),
      );
      const viewport = page.getViewport({ scale: (width * density) / natural.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.className = "block size-full";
      const drawing = page.render({ canvas, viewport });
      stop = () => drawing.cancel();
      await drawing.promise;
      // The earlier size stays visible until the new one is complete.
      if (!stopped) element.replaceChildren(canvas);
    };
    setFailed(false);
    void draw().catch((error: unknown) => {
      if (stopped) return;
      console.warn("[cake] PDF page did not draw", { page: number, error });
      setFailed(true);
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [pdf, number, near, width]);

  return (
    <>
      <div
        ref={ref}
        role="img"
        aria-label={`Page ${number} of ${pdf.document.numPages}`}
        className="w-full shrink-0 overflow-hidden rounded-sm bg-white shadow-sm"
        style={{ aspectRatio }}
      />
      {failed && (
        <p className="text-center text-xs text-muted-foreground">Cake can't show page {number}.</p>
      )}
    </>
  );
}
