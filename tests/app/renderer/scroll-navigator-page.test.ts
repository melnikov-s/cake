import { describe, expect, it } from "vitest";
import { scrollNavigatorPageStart } from "../../../src/renderer/lib/scroll-navigator-page";

function pagesFor(stops: number[], count: number, capacity: number) {
  let start: number | undefined;
  return stops.map(
    (stop) => (start = scrollNavigatorPageStart(stop - 1, count, capacity, start)) + 1,
  );
}

describe("Scroll Navigator transcript following", () => {
  it("moves the highlight across a page before replacing it, including on reversal", () => {
    expect(pagesFor([1, 2, 10, 9, 10, 11, 12, 11, 10, 1], 23, 10)).toEqual([
      1, 1, 1, 1, 1, 11, 11, 11, 1, 1,
    ]);
  });

  it("fills the final page and keeps either page stable in the overlap", () => {
    expect(pagesFor([11, 14, 20, 21, 23, 22, 20, 14, 13, 14, 20, 21], 23, 10)).toEqual([
      11, 11, 11, 14, 14, 14, 14, 14, 11, 11, 11, 14,
    ]);
  });

  it("locates the page directly after a jump or a restart", () => {
    expect(pagesFor([23, 22, 14, 2, 16, 23], 23, 10)).toEqual([14, 14, 14, 1, 11, 14]);
  });

  it("handles exact pages, a one-stop gutter, and gutters that fit all stops or none", () => {
    expect(pagesFor([20, 11, 10], 20, 10)).toEqual([11, 11, 1]);
    expect(pagesFor([3, 2, 3], 3, 1)).toEqual([3, 2, 3]);
    expect(pagesFor([3, 2, 1], 3, 10)).toEqual([1, 1, 1]);
    expect(scrollNavigatorPageStart(12, 23, 0)).toBe(0);
    expect(scrollNavigatorPageStart(0, 0, 10)).toBe(0);
  });

  it("replaces a backfilled page when its start no longer fits the section count", () => {
    expect(scrollNavigatorPageStart(23, 24, 10, 13)).toBe(14);
    expect(scrollNavigatorPageStart(19, 20, 10, 13)).toBe(10);
    expect(scrollNavigatorPageStart(15, 24, 10, 13)).toBe(10);
  });
});
