import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/esm/Page/TextLayer.css";
import "react-pdf/dist/esm/Page/AnnotationLayer.css";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import { tutorPageLabel } from "../../../contracts/tutor/tutor-page-display";
import type { TutorBookItem } from "../../../contracts/tutor/tutor-state";
import type { TutorStore } from "../../stores/TutorStore";
import { Button } from "../ui/button";
import { LoadingState } from "../ui/loading-state";
import { tutorPdfFitScale, tutorPdfQuoteRange, tutorPdfSelection } from "./tutor-pdf-text-layer";
import "./tutor-pdf-viewer.css";

// Keep PDF.js' matching local worker and auxiliary assets under Cake's renderer CSP.
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const options = {
  cMapUrl: new URL("./tutor-pdf/cmaps/", document.baseURI).href,
  standardFontDataUrl: new URL("./tutor-pdf/standard_fonts/", document.baseURI).href,
  cMapPacked: true,
  isEvalSupported: false,
  useWorkerFetch: false,
};
const CITED_PASSAGE = "tutor-cited-passage";

const TutorPdfViewer = observer(function TutorPdfViewer({
  tutor,
  book,
}: {
  tutor: TutorStore;
  book: TutorBookItem;
}) {
  const [file, setFile] = useState<Blob>();
  const [error, setError] = useState<string>();
  const [fitWidth, setFitWidth] = useState(0);
  const [intrinsicWidth, setIntrinsicWidth] = useState(0);
  const [selection, setSelection] = useState<
    NonNullable<ReturnType<typeof tutorPdfSelection>> & { page: number }
  >();
  const [matched, setMatched] = useState<boolean>();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const page = tutor.pdfPage;
  const cite = tutor.citation;
  const label = tutorPageLabel(page, book.pageOneOffset);
  const pageQuality =
    tutor.book?.id === book.id
      ? tutor.book.limitedPages?.find(({ physicalPage }) => physicalPage === page)?.quality
      : undefined;
  const fit = fitWidth > 0 && intrinsicWidth > 0 ? tutorPdfFitScale(fitWidth, intrinsicWidth) : 0.5;
  const zoom = tutor.pdfZoom ?? fit;

  useLayoutEffect(() => {
    if (error) tutor.clearRenderedPdfPage(book.id, page);
    return () => tutor.clearRenderedPdfPage(book.id, page);
  }, [book.id, page, error, tutor]);

  useEffect(() => {
    const request = new AbortController();
    void tutor.pdfBlob(book.id, request.signal).then(
      (pdf) => {
        if (!request.signal.aborted) setFile(pdf);
      },
      (cause: unknown) => {
        if (!request.signal.aborted)
          setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => request.abort();
  }, [book.id, tutor]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const readWidth = () => setFitWidth(Math.max(1, scroller.clientWidth - 16));
    const observer = new ResizeObserver(readWidth);
    observer.observe(scroller);
    readWidth();
    return () => observer.disconnect();
  }, []);

  const highlight = useCallback(() => {
    CSS.highlights.delete(CITED_PASSAGE);
    const element = pageRef.current;
    if (!element || !cite?.quote || cite.physicalPage !== page) return;
    if (!element.querySelector(".textLayer span")) return;
    const range = tutorPdfQuoteRange(element, cite.quote);
    setMatched(Boolean(range));
    if (!range) return;
    CSS.highlights.set(CITED_PASSAGE, new Highlight(range));
    const scroller = scrollerRef.current;
    if (scroller) {
      const offset = range.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      if (offset < 0 || offset > scroller.clientHeight - 48) scroller.scrollTop += offset - 40;
    }
  }, [cite, page]);

  useEffect(() => {
    setMatched(undefined);
    highlight();
    return () => {
      CSS.highlights.delete(CITED_PASSAGE);
    };
  }, [highlight]);
  useEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [page]);

  const capture = () => {
    const next = tutorPdfSelection(pageRef.current);
    setSelection(next ? { ...next, page } : undefined);
  };
  const select = selection?.page === page && tutor.book?.id === book.id ? selection : undefined;
  const changeZoom = (step: number) => {
    tutor.pdfZoom = Math.round(100 * Math.min(3, Math.max(0.5, zoom + step))) / 100;
  };

  return (
    <section
      aria-label={`PDF: ${book.title}`}
      className="flex min-h-0 flex-1 flex-col"
      data-slot="tutor-pdf-viewer"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-hairline-subtle p-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label="Previous PDF page"
            disabled={page <= 1}
            onClick={() => tutor.movePdfPage(page - 1)}
          >
            ‹
          </Button>
          <span
            className="text-xs tabular-nums"
            aria-label={`Displayed page ${label}, PDF page ${page} of ${book.pageCount}`}
            title={`PDF page ${page} of ${book.pageCount}${book.pageOneSource === "manual" ? " · Printed numbering set manually" : ""}`}
            data-pdf-location={page}
          >
            p. {label} / {book.pageCount}
          </span>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Next PDF page"
            disabled={page >= book.pageCount}
            onClick={() => tutor.movePdfPage(page + 1)}
          >
            ›
          </Button>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            aria-label="Zoom out"
            disabled={zoom <= 0.5}
            onClick={() => changeZoom(-0.15)}
          >
            −
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Fit PDF width"
            aria-pressed={tutor.pdfZoom === undefined}
            onClick={() => {
              tutor.pdfZoom = undefined;
            }}
          >
            Fit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Zoom in"
            disabled={zoom >= 3}
            onClick={() => changeZoom(0.15)}
          >
            +
          </Button>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="sm"
            title="Use this physical PDF page as printed page 1"
            disabled={tutor.busy || page === book.pageOneOffset}
            onClick={() =>
              void tutor.select({ _tag: "SetBookPageOne", bookId: book.id, physicalPage: page })
            }
          >
            Set page as 1
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={tutor.busy}
            aria-pressed={book.inverted}
            onClick={() =>
              void tutor.select({
                _tag: "SetBookInverted",
                bookId: book.id,
                inverted: !book.inverted,
              })
            }
          >
            Invert
          </Button>
        </div>
      </div>
      {book.pageOneSource === "unconfirmed" && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          Printed numbering is unverified. Use “Set page as 1” to correct it.
        </p>
      )}
      {pageQuality && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {pageQuality === "empty"
            ? "No selectable text on this page."
            : pageQuality === "garbled"
              ? "Extracted text is garbled."
              : pageQuality === "layout"
                ? "Tutor skips this page’s text because its reading order is unreliable."
                : "This page has little selectable text."}{" "}
          Text search does not use OCR. With a vision-capable model, ask Tutor to inspect PDF page{" "}
          {page}.
        </p>
      )}
      {cite?.quote && matched === false && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          Quote not found in this page’s selectable text.
        </p>
      )}
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-auto bg-muted/50 p-2">
        {error ? (
          <p role="alert" className="m-2 text-xs text-destructive">
            {error}
          </p>
        ) : !file ? (
          <LoadingState label="Loading PDF" />
        ) : (
          <Document
            file={file}
            options={options}
            loading={<LoadingState label="Opening PDF" />}
            onLoadError={(cause) => setError(cause.message)}
          >
            <div
              ref={pageRef}
              className="relative mx-auto w-fit select-text"
              data-tutor-pdf-page={page}
              onMouseUp={capture}
              onKeyUp={capture}
            >
              <div className={book.inverted ? "invert hue-rotate-180" : undefined}>
                <Page
                  pageNumber={page}
                  scale={zoom}
                  renderAnnotationLayer={false}
                  loading={<LoadingState label="Rendering PDF page" />}
                  onLoadSuccess={(proxy) => {
                    setIntrinsicWidth(proxy.getViewport({ scale: 1 }).width);
                  }}
                  onRenderSuccess={({ pageNumber }) => tutor.didRenderPdfPage(book.id, pageNumber)}
                  onRenderTextLayerSuccess={highlight}
                  onRenderError={(cause) => setError(cause.message)}
                />
              </div>
              {select && (
                <div
                  className="absolute right-1 left-1 z-20 mx-auto flex w-fit max-w-[calc(100%-0.5rem)] flex-wrap items-center gap-1 rounded-md border border-hairline bg-popover p-1 text-popover-foreground shadow-sm"
                  style={{ top: `${select.top}%` }}
                >
                  <span className="px-1 text-xs">Selection · p. {label}</span>
                  <Button
                    size="sm"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      tutor.addPdfQuote(page, select.quote);
                      setSelection(undefined);
                      window.getSelection()?.removeAllRanges();
                    }}
                  >
                    Ask Tutor
                  </Button>
                </div>
              )}
            </div>
          </Document>
        )}
      </div>
    </section>
  );
});

export default TutorPdfViewer;
