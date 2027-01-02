/** Shorter movements are taps that slipped. */
const MIN_DISTANCE = 48;
/** Browsers go back or forward when a swipe starts at the edge of the screen. */
const SCREEN_EDGE = 20;

export type SwipeDirection = "previous" | "next";

const controls =
  "button, a, input, textarea, select, audio, video, iframe, [contenteditable=true], [role=slider], [role=separator], aside";

/** Whether the element is in a match that is itself in `within`, which can be in one too. */
export function isIn(target: EventTarget | null, selector: string, within: Element) {
  const match = target instanceof Element && target.closest(selector);
  return match ? within.contains(match) : false;
}

/** Whether the element is in something that itself moves sideways, such as wide code. */
export function movesSideways(target: EventTarget | null, within: Element) {
  for (
    let element = target instanceof Element ? target : null;
    element && within.contains(element);
    element = element.parentElement
  ) {
    if (element.scrollWidth <= element.clientWidth) continue;
    const { overflowX } = getComputedStyle(element);
    if (overflowX === "auto" || overflowX === "scroll") return true;
  }
  return false;
}

/** The page is enlarged with two fingers, so one finger moves around in it. */
export const pageIsZoomed = () => (window.visualViewport?.scale ?? 1) > 1.01;

interface Touch {
  readonly clientX: number;
  readonly clientY: number;
}
interface TouchInput {
  readonly target: EventTarget | null;
  readonly currentTarget: Element;
  readonly touches: ArrayLike<Touch>;
  readonly changedTouches: ArrayLike<Touch>;
}

/** Recognizes one finger that moves sideways. Any second finger means zooming, until all lift. */
export function swipeHandlers(onSwipe: (direction: SwipeDirection) => void) {
  let start: Touch | undefined;
  return {
    onTouchStart({ target, currentTarget, touches }: TouchInput) {
      const [touch] = Array.from(touches);
      start = undefined;
      if (
        !touch ||
        touches.length > 1 ||
        pageIsZoomed() ||
        touch.clientX < SCREEN_EDGE ||
        touch.clientX > window.innerWidth - SCREEN_EDGE ||
        isIn(target, controls, currentTarget) ||
        movesSideways(target, currentTarget)
      )
        return;
      start = { clientX: touch.clientX, clientY: touch.clientY };
    },
    onTouchMove({ touches }: TouchInput) {
      if (touches.length > 1) start = undefined;
    },
    onTouchEnd({ changedTouches }: TouchInput) {
      const from = start;
      const [to] = Array.from(changedTouches);
      start = undefined;
      if (!from || !to || pageIsZoomed() || window.getSelection()?.toString()) return;
      const x = to.clientX - from.clientX;
      const y = to.clientY - from.clientY;
      if (Math.abs(x) < MIN_DISTANCE || Math.abs(x) < 1.5 * Math.abs(y)) return;
      onSwipe(x < 0 ? "next" : "previous");
    },
    onTouchCancel() {
      start = undefined;
    },
  };
}
