import { expect, it } from "vitest";
import type { CapturePoint } from "../../../src/contracts/desktop/screen-capture-data";
import { captureMarks } from "../../../src/renderer/screen-capture/capture-marks";
import {
  markedElements,
  type DrawingElement,
} from "../../../src/renderer/screen-capture/marked-elements";

const element = (
  id: string,
  type: string,
  x: number,
  y: number,
  width: number,
  height = width,
  more: Partial<DrawingElement> = {},
): DrawingElement => ({ id, type, x, y, width, height, angle: 0, ...more });
const mark = (...strokes: CapturePoint[][]) => {
  const marks = captureMarks(
    strokes.map((points) => ({
      kind: "freehand" as const,
      label: "",
      points,
      drawn: { start: 0, end: 100 },
    })),
    1,
  );
  expect(marks).toHaveLength(1);
  return marks[0]!;
};
const line = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y }));
const loop = (x: number, y: number, rx: number, ry = rx) =>
  Array.from({ length: 33 }, (_, index) => ({
    x: x + rx * Math.cos((index * Math.PI) / 16),
    y: y + ry * Math.sin((index * Math.PI) / 16),
  }));

const green = element("green-diamond", "diamond", 0, 0, 100);
const blue = element("blue-diamond", "diamond", 130, 0, 100);
const medium = element("purple-circle-medium", "ellipse", 0, 0, 80);
const large = element("purple-circle-large", "ellipse", 100, -20, 120);

it("picks the shape in a loop, and labels its neighbour as nearby", () => {
  const picked = { picked: ["green-diamond"], nearby: ["blue-diamond"] };
  expect(markedElements(mark(loop(50, 50, 65)), [blue, green])).toEqual(picked);
  // A generous loop may run over the neighbour's edge.
  expect(markedElements(mark(loop(50, 50, 90)), [blue, green])).toEqual(picked);
});

it("picks the shape under an X, and labels its neighbour as nearby", () => {
  const cross = mark(line([15, 15], [65, 65]), line([65, 15], [15, 65]));
  expect(markedElements(cross, [large, medium])).toEqual({
    picked: ["purple-circle-medium"],
    nearby: ["purple-circle-large"],
  });
});

it("reports what an underline or a scribble below a shape is near, and picks nothing", () => {
  const near = { picked: [], nearby: ["green-diamond"] };
  const far = element("far", "rectangle", 600, 600, 50);
  expect(markedElements(mark(line([0, 115], [100, 117])), [far, green])).toEqual(near);
  const scribble = line([20, 112], [40, 122], [50, 112], [70, 122], [80, 112]);
  expect(markedElements(mark(scribble), [far, green])).toEqual(near);
  // Too far to be called nearby, but still the best answer there is.
  expect(markedElements(mark(line([0, 300], [100, 300])), [far, green])).toEqual(near);
  expect(markedElements(mark(scribble), [])).toEqual({ picked: [], nearby: [] });
});

it("uses the real form of a shape, not the box around it", () => {
  const corner = mark(line([2, 2], [12, 12]));
  expect(markedElements(corner, [green]).picked).toEqual([]);
  expect(markedElements(corner, [element("square", "rectangle", 0, 0, 100)]).picked).toEqual([
    "square",
  ]);
  const turned = element("turned", "rectangle", 0, 40, 100, 20, { angle: Math.PI / 2 });
  expect(markedElements(mark(line([45, 5], [55, 5])), [turned]).picked).toEqual(["turned"]);
  const arrow = element("arrow", "arrow", 0, 0, 100, 100, {
    points: [
      [0, 0],
      [100, 100],
    ],
  });
  expect(markedElements(mark(line([80, 10], [90, 20])), [arrow]).picked).toEqual([]);
  expect(markedElements(mark(line([40, 60], [60, 40])), [arrow]).picked).toEqual(["arrow"]);
});

it("puts a shape before the panel it is on, and leaves out the frame around both", () => {
  const panel = element("panel", "rectangle", -100, -100, 400);
  const frame = element("frame", "frame", -300, -300, 900);
  expect(markedElements(mark(line([30, 50], [70, 50])), [frame, panel, green])).toEqual({
    picked: ["green-diamond", "panel"],
    nearby: [],
  });
});
