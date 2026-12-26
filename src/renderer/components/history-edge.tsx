import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";

/** Pages in a row that may add nothing to read, such as messages of a folded topic. */
const emptyPageLimit = 5;
/** Growth, in screens, after which an edge that still looks near is a layout that has not settled. */
const growthLimit = 4;

/** Unlike `scrollHeight`, this also grows while the content is shorter than the screen. */
const contentHeight = ({ firstElementChild, lastElementChild }: HTMLElement) =>
  firstElementChild && lastElementChild
    ? lastElementChild.getBoundingClientRect().bottom -
      firstElementChild.getBoundingClientRect().top
    : 0;
const readerInputs = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
const passive = { capture: true, passive: true };

/**
 * Keeps a row where the reader sees it while content lands above it. The browser does not do so
 * at the very top, nor for content that grows as it mounts, so its own anchoring is off meanwhile.
 */
function holdRow(scroller: HTMLElement, row: Element) {
  let top = row.getBoundingClientRect().top;
  let scroll = scroller.scrollTop;
  const track = () => {
    top -= scroller.scrollTop - scroll;
    scroll = scroller.scrollTop;
  };
  const adjust = () => {
    if (!row.isConnected) return;
    track();
    const moved = row.getBoundingClientRect().top - top;
    if (Math.abs(moved) < 0.5) return;
    scroller.scrollTop += moved;
    scroll = scroller.scrollTop;
  };
  const { overflowAnchor } = scroller.style;
  scroller.style.overflowAnchor = "none";
  scroller.addEventListener("scroll", track, passive);
  const resize = new ResizeObserver(adjust);
  for (const content of scroller.children) resize.observe(content);
  return {
    adjust,
    release() {
      resize.disconnect();
      scroller.removeEventListener("scroll", track, passive);
      scroller.style.overflowAnchor = overflowAnchor;
    },
  };
}

/**
 * One end of a paged list, such as the messages of a chat. The next page loads while this end is within a screen of the
 * viewport, so it never needs a click, and loading stops once a screen lies beyond it.
 *
 * The position is read after layout has settled, because a list places a new page a frame or two
 * after it renders. Pages that load without the reader scrolling are limited as well, so a wrong
 * position can never load a whole history. A failed page waits for Retry.
 */
export function HistoryEdge({
  side,
  scroller,
  page,
  loading = false,
  paused = false,
  error,
  anchor,
  what = `${side} messages`,
  onLoad,
  onRetry = onLoad,
}: {
  side: "earlier" | "newer";
  scroller: HTMLElement | null;
  /** Identifies the next page. Undefined at the end of the conversation. */
  page: unknown;
  loading?: boolean;
  /** The owner is hidden, or still placing its content. */
  paused?: boolean;
  error?: string;
  /** Selects the message rows of a scroller that does not hold the reading position itself. */
  anchor?: string;
  /** Names the page to load, such as "older events". */
  what?: string;
  onLoad(): void;
  onRetry?(): void;
}) {
  const edge = useRef<HTMLDivElement>(null);
  const load = useRef(onLoad);
  useLayoutEffect(() => {
    load.current = onLoad;
  });
  const held = useRef<(ReturnType<typeof holdRow> & { page: unknown }) | undefined>(undefined);
  const automatic = useRef<{ height?: number; grown: number; empty: number }>({
    grown: 0,
    empty: 0,
  });
  const ready = page !== undefined && !loading && !paused && !error;
  useEffect(() => {
    const node = edge.current;
    if (!ready || !scroller || !node || !("IntersectionObserver" in globalThis)) return;
    let requested = false;
    let frame: number | undefined;
    const check = () => {
      frame = undefined;
      const screen = scroller.clientHeight;
      const view = scroller.getBoundingClientRect();
      const position = node.getBoundingClientRect();
      if (
        requested ||
        !screen ||
        position.bottom < view.top - screen ||
        position.top > view.bottom + screen
      )
        return;
      const run = automatic.current;
      if (run.height !== undefined) {
        const added = contentHeight(scroller) - run.height;
        if (added > 0) run.grown += added;
        else run.empty += 1;
        run.height = undefined;
      }
      if (run.empty >= emptyPageLimit || run.grown > growthLimit * screen) return;
      run.height = contentHeight(scroller);
      requested = true;
      const row = anchor && scroller.querySelector(anchor);
      held.current?.release();
      held.current = row ? { ...holdRow(scroller, row), page } : undefined;
      load.current();
    };
    const settle = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(check);
      });
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting) settle();
        else automatic.current = { grown: 0, empty: 0 };
      },
      { root: scroller, rootMargin: "100% 0px" },
    );
    observer.observe(node);
    // Scrolling against an end that cannot move further is still a request for more.
    const input = () => {
      automatic.current = { grown: 0, empty: 0 };
      settle();
    };
    for (const type of readerInputs) scroller.addEventListener(type, input, passive);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const type of readerInputs) scroller.removeEventListener(type, input, passive);
    };
  }, [anchor, page, ready, scroller]);
  // Before paint, so a page never appears in the wrong place first.
  useLayoutEffect(() => held.current?.adjust());
  const currentPage = useRef(page);
  useLayoutEffect(() => {
    currentPage.current = page;
  }, [page]);
  useEffect(() => {
    if (!scroller || !anchor) return;
    const release = () => {
      held.current?.release();
      held.current = undefined;
    };
    // Once the page is there, the reader's next input ends the hold: they may open something above.
    const input = () => {
      if (held.current?.page !== currentPage.current) release();
    };
    for (const type of readerInputs) scroller.addEventListener(type, input, passive);
    return () => {
      for (const type of readerInputs) scroller.removeEventListener(type, input, passive);
      release();
    };
  }, [anchor, scroller]);
  if (page === undefined && !loading && !error) return null;
  return (
    <div
      ref={edge}
      data-slot="history-edge"
      data-side={side}
      className="grid min-h-10 content-center justify-items-center gap-2 px-6 py-2"
    >
      {loading && <LoadingSpinner label={`Loading ${what}`} />}
      {error && !loading && (
        <>
          <Callout variant="error" role="alert">
            {error}
          </Callout>
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Retry loading {what}
          </Button>
        </>
      )}
    </div>
  );
}
