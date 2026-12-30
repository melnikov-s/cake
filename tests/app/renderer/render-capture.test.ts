/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureAnnotationText,
  numberedCaptureDrawings,
  type CaptureDrawing,
} from "../../../src/contracts/desktop/screen-capture-data";
import {
  CAPTURE_ANNOTATION_COLORS,
  captureAnnotationInk,
} from "../../../src/utils/capture-annotation-colors";
import { layoutCapture } from "../../../src/renderer/screen-capture/capture-layout";
import {
  paintCapture,
  renderCaptureCloseUps,
  paintCaptureSelection,
} from "../../../src/renderer/screen-capture/render-capture";

const drawings: CaptureDrawing[] = [
  {
    kind: "arrow",
    start: { x: 100, y: 100 },
    end: { x: 20, y: 20 },
    label: "First\n  indented\n\nlast",
  },
  {
    kind: "freehand",
    points: [
      { x: 600, y: 400 },
      { x: 700, y: 500 },
      { x: 600, y: 400 },
    ],
    label: "Second",
  },
];

describe("numbered screenshot export", () => {
  it.each(CAPTURE_ANNOTATION_COLORS)(
    "paints %s arrows, freehand, numbered markers and crop with solid white/black halos",
    (color) => {
      const strokes: { ink: string | CanvasGradient | CanvasPattern; width: number }[] = [];
      const context = {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        fillText: vi.fn(),
        rect: vi.fn(),
        setLineDash: vi.fn(),
        stroke(this: CanvasRenderingContext2D) {
          strokes.push({ ink: this.strokeStyle, width: this.lineWidth });
        },
      } as unknown as CanvasRenderingContext2D;
      const image = document.createElement("img");
      Object.defineProperties(image, {
        naturalWidth: { value: 1200 },
        naturalHeight: { value: 800 },
      });
      paintCapture(context, image, layoutCapture(drawings, 1200, 800), color);
      paintCaptureSelection(context, { x: 10, y: 10, width: 100, height: 100 }, color, 1);
      const halo = (width: number) => [
        { ink: "#ffffff", width: width * 3 },
        { ink: "#000000", width: width * 2 },
        { ink: captureAnnotationInk[color], width },
      ];
      expect(strokes).toEqual([
        ...halo(3),
        ...halo(3), // arrow and freehand
        ...halo(2),
        ...halo(2), // connectors
        ...halo(2),
        ...halo(2), // badges
        ...halo(3), // crop
      ]);
      expect(context.fillStyle).toBe("#000000");
      expect(context.setLineDash).toHaveBeenLastCalledWith([]);
    },
  );
  it("preserves multiline text, blank lines, drawing order and numbering for both tools", () => {
    expect(captureAnnotationText(drawings)).toBe(
      "1. First\n     indented\n   \n   last\n2. Second",
    );
    expect(captureAnnotationText([drawings[1]!])).toBe("1. Second");
    expect(captureAnnotationText(Array.from({ length: 10 }, () => drawings[0]!))).toContain(
      "10. First\n      indented\n    \n    last",
    );
  });
  it("uses the same crop projection without assigning another annotation's number", () => {
    const rect = { x: 650, y: 450, width: 100, height: 100 };
    expect(numberedCaptureDrawings(drawings, rect).map(({ number }) => number)).toEqual([2]);
    expect(captureAnnotationText(drawings, rect)).toBe("2. Second");
    const batched = drawings.map((drawing, index) => ({ ...drawing, number: index + 9 }));
    expect(captureAnnotationText(batched, rect)).toBe("10. Second");
    // A crop inside the bounding box but away from the actual line has no orphan note.
    expect(captureAnnotationText(drawings, { x: 20, y: 80, width: 10, height: 10 })).toBe("");
    const { markers } = layoutCapture(batched, 1200, 800, rect);
    expect(markers.map(({ number }) => number)).toEqual([10]);
    const marker = markers[0]!;
    expect(marker.x - marker.radius - 3).toBeGreaterThanOrEqual(rect.x);
    expect(marker.y - marker.radius - 3).toBeGreaterThanOrEqual(rect.y);
    expect(marker.x + marker.radius + 3).toBeLessThanOrEqual(rect.x + rect.width);
    expect(marker.y + marker.radius + 3).toBeLessThanOrEqual(rect.y + rect.height);
  });
  it("paints batch numbers only for finished marks and keeps closed freehand strokes", () => {
    const context = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const image = document.createElement("img");
    Object.defineProperties(image, {
      naturalWidth: { value: 1200 },
      naturalHeight: { value: 800 },
    });
    const batched = drawings.map((drawing, index) => ({ ...drawing, number: index + 9 }));
    const layout = layoutCapture(batched, 1200, 800);
    paintCapture(context, image, layout, "yellow", drawings[0], 10);
    expect(vi.mocked(context.fillText).mock.calls.map(([text]) => text)).toEqual(["9", "10"]);
    expect(context.lineTo).toHaveBeenCalledWith(700, 500);
    expect(context.lineTo).toHaveBeenCalledWith(600, 400);
    const selected = layout.markers[1]!;
    expect(context.arc).toHaveBeenCalledTimes(3);
    expect(context.arc).toHaveBeenLastCalledWith(
      selected.x,
      selected.y,
      selected.radius + 6,
      0,
      2 * Math.PI,
    );
    expect(context.fillText).toHaveBeenLastCalledWith(
      "10",
      selected.x,
      selected.y,
      expect.any(Number),
    );
  });

  it("keeps adjacent edge targets clear and staggers the numbers, including grouped strokes", () => {
    const loop = (number: number, y: number): CaptureDrawing => ({
      kind: "freehand",
      label: "",
      number,
      points: [
        { x: 1, y },
        { x: 16, y: y - 14 },
        { x: 31, y },
        { x: 16, y: y + 14 },
        { x: 1, y },
      ],
    });
    const { markers } = layoutCapture(
      [loop(8, 600), loop(8, 599), loop(9, 656), loop(10, 628)],
      1200,
      800,
    );
    expect(markers.map(({ index, number }) => [index, number])).toEqual([
      [0, 8],
      [2, 9],
      [3, 10],
    ]);
    for (const badge of markers) {
      expect(badge.connector?.x).toBe(31);
      expect(badge.x - badge.radius).toBeGreaterThan(31);
      for (const other of markers) {
        if (other === badge) continue;
        expect(Math.hypot(badge.x - other.x, badge.y - other.y)).toBeGreaterThan(
          badge.radius + other.radius + 9,
        );
      }
    }
  });
});

describe("Close-up sheets", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("labels each tile once and draws only that mark's strokes, even for the same crop", async () => {
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 1200;
        naturalHeight = 800;
        onload?: () => void;
        set src(_value: string) {
          this.onload?.();
        }
      },
    );
    const strokes: number[][] = [];
    const ink = {
      clearRect: () => strokes.push([]),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      stroke: vi.fn(),
      lineTo: (x: number) => strokes.at(-1)!.push(x),
      arc: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
    };
    const sheet = { fillRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValueOnce(ink as unknown as CanvasRenderingContext2D)
      .mockReturnValueOnce(sheet as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("png");
    const rect = { x: 0, y: 0, width: 420, height: 280 };
    const stroke = (number: number, x: number): CaptureDrawing => ({
      kind: "freehand",
      number,
      label: "",
      points: [
        { x, y: 20 },
        { x, y: 40 },
      ],
    });
    await renderCaptureCloseUps(
      "still",
      [stroke(9, 30), stroke(9, 38), stroke(10, 50)],
      [
        { number: 9, rect },
        { number: 10, rect },
      ],
      "yellow",
    );
    expect(strokes).toEqual([[30, 38], [50]]);
    expect(ink.arc).not.toHaveBeenCalled();
    expect(ink.fillText).not.toHaveBeenCalled();
    expect(sheet.fillText.mock.calls.map(([text]) => text)).toEqual(["Mark 9", "Mark 10"]);
    expect(sheet.drawImage).toHaveBeenCalledTimes(2);
  });
});
