import {
  captureDrawingAnchor,
  captureDrawingPoints,
  numberedCaptureDrawings,
  type CaptureDrawing,
  type CapturePoint,
  type CaptureRect,
} from "../../contracts/desktop/screen-capture-data";
import { captureBox, captureUnit } from "./capture-marks";

interface Marker extends CapturePoint {
  readonly number: number;
  readonly index: number;
  readonly radius: number;
  readonly connector?: CapturePoint;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const distance = (a: CapturePoint, b: CapturePoint) => Math.hypot(a.x - b.x, a.y - b.y);
const distanceToBox = (point: CapturePoint, box: CaptureRect) =>
  distance(point, {
    x: clamp(point.x, box.x, box.x + box.width),
    y: clamp(point.y, box.y, box.y + box.height),
  });

/** Shared by the editor, its hit targets and the flattened screenshot, in screenshot pixels. */
export function layoutCapture(
  drawings: readonly CaptureDrawing[],
  width: number,
  height: number,
  region?: CaptureRect,
) {
  const unit = captureUnit(width, height);
  const bounds = region ?? { x: 0, y: 0, width, height };
  const visible = numberedCaptureDrawings(drawings, region);
  const groups = Map.groupBy(visible, ({ number }) => number);
  const marks = Array.from(groups, ([number, group]) => {
    const points = group.flatMap(({ drawing }) => captureDrawingPoints(drawing));
    return { number, first: group[0]!.drawing, points, box: captureBox(points) };
  });
  const markers: Marker[] = [];
  for (const mark of marks) {
    const { first, number, points, box } = mark;
    const index = drawings.indexOf(first);
    const radius = Math.min(
      (number < 10 ? 14 : 15) * unit,
      Math.min(bounds.width, bounds.height) / 2 - 3 * unit,
    );
    if (radius <= 0) continue;
    // Reserve the selection ring too, unless the crop barely fits the badge itself.
    const inset = Math.min(radius + 9 * unit, bounds.width / 2, bounds.height / 2);
    const marker = (x: number, y: number, connector?: CapturePoint): Marker => ({
      x: clamp(x, bounds.x + inset, bounds.x + bounds.width - inset),
      y: clamp(y, bounds.y + inset, bounds.y + bounds.height - inset),
      index,
      number,
      radius,
      connector,
    });
    const anchor = captureDrawingAnchor(first);
    const original = marker(anchor.x, anchor.y);
    const small = Math.max(box.width, box.height) <= 150 * unit;
    // Try the four sides of the actual ink, not the empty corners of its bounding box.
    // An arrow's number belongs at its tail, never at the point it calls out.
    const candidates: Marker[] = small ? [] : [original];
    const staggered: Marker[] = [];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
      const edge =
        first.kind === "arrow"
          ? anchor
          : points.reduce((best, p) => ((p.x - best.x) * dx + (p.y - best.y) * dy > 0 ? p : best));
      if (distanceToBox(edge, bounds) > 0) continue;
      const offset = radius + 14 * unit;
      const side = marker(edge.x + dx * offset, edge.y + dy * offset, edge);
      if (distanceToBox(side, box) < radius + 8 * unit) continue;
      candidates.push(side);
      // Adjacent rail icons can be closer than the badge diameter. Stagger their labels
      // only when the short connectors would put two numbers on top of one another.
      if (
        markers.some((other) => distance(side, other) < other.radius + 6 * unit) ||
        marks.some((other) => other !== mark && distanceToBox(side, other.box) < 8 * unit)
      )
        continue;
      const reach = offset + 36 * unit;
      staggered.push(marker(edge.x + dx * reach, edge.y + dy * reach, edge));
    }
    const overlaps = (candidate: Marker) =>
      markers.some((other) => distance(candidate, other) < radius + other.radius + 14 * unit) ||
      marks.some(
        (other) => other !== mark && distanceToBox(candidate, other.box) < radius + 8 * unit,
      );
    markers.push(
      [...candidates, ...staggered].find((candidate) => !overlaps(candidate)) ??
        candidates[0] ??
        original,
    );
  }
  return { drawings: visible.map(({ drawing }) => drawing), markers, unit };
}
