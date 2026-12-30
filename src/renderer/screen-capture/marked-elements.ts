import { Schema } from "effect";
import {
  captureDrawingPoints,
  type CapturePoint,
} from "../../contracts/desktop/screen-capture-data";
import { isClosed, strokeDistance, type CaptureMark } from "./capture-marks";

/** One shape of a drawing, in scene units. Its form says what a mark really touches. */
export const DrawingElement = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[\w.:-]{1,128}$/)),
  /** `ellipse`, `diamond` and `frame` have a form of their own. Any other shape is a rectangle. */
  type: Schema.String.check(Schema.isMaxLength(40)),
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  /** Clockwise turn around the middle, in radians. */
  angle: Schema.Finite,
  /** The line of an arrow or a stroke, from `x` and `y`. */
  points: Schema.optional(
    Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite])).check(Schema.isMaxLength(20_000)),
  ),
});
export interface DrawingElement extends Schema.Schema.Type<typeof DrawingElement> {}

/** Scene units. A hand-drawn line this close to an edge is meant to touch it. */
const TOUCH = 4;
const NEARBY = 60;
const NEARBY_LIMIT = 3;
const PICKED_LIMIT = 32;

interface Outline {
  readonly id: string;
  readonly points: readonly CapturePoint[];
  /** A mark inside it is on it. Not so for a line, or for a frame around other shapes. */
  readonly filled: boolean;
  readonly size: number;
}

function outline({ id, type, x, y, width, height, angle, points }: DrawingElement): Outline {
  const line = points && points.length > 0 ? points : undefined;
  const corners: (readonly [number, number])[] =
    type === "ellipse"
      ? Array.from({ length: 24 }, (_, index) => {
          const turn = (index * Math.PI) / 12;
          return [(width / 2) * (1 + Math.cos(turn)), (height / 2) * (1 + Math.sin(turn))];
        })
      : type === "diamond"
        ? [
            [width / 2, 0],
            [width, height / 2],
            [width / 2, height],
            [0, height / 2],
          ]
        : [
            [0, 0],
            [width, 0],
            [width, height],
            [0, height],
          ];
  const local = line ?? [...corners, corners[0]!];
  const xs = local.map(([px]) => px);
  const ys = local.map(([, py]) => py);
  const middle = {
    x: x + (xs.reduce((a, b) => Math.min(a, b)) + xs.reduce((a, b) => Math.max(a, b))) / 2,
    y: y + (ys.reduce((a, b) => Math.min(a, b)) + ys.reduce((a, b) => Math.max(a, b))) / 2,
  };
  const size = Math.abs(width * height);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    id,
    size,
    filled: !line && type !== "frame" && type !== "magicframe",
    points: local.map(([px, py]) => {
      const dx = x + px - middle.x;
      const dy = y + py - middle.y;
      return { x: middle.x + dx * cos - dy * sin, y: middle.y + dx * sin + dy * cos };
    }),
  };
}

function inside({ x, y }: CapturePoint, polygon: readonly CapturePoint[]) {
  let within = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) within = !within;
  }
  return within;
}

/**
 * What a mark points out. A loop picks what it goes around, even if its line runs over a neighbour.
 * Any other mark picks what it crosses or touches. The rest is only near it, closest first.
 */
export function markedElements(mark: CaptureMark, elements: readonly DrawingElement[]) {
  const strokes = mark.drawings.map(captureDrawingPoints);
  const outlines = elements.map(outline);
  const loops = strokes.filter(isClosed);
  const enclosed = outlines.filter(({ points }) =>
    loops.some((loop) => points.filter((point) => inside(point, loop)).length > points.length / 2),
  );
  const others = outlines
    .filter((element) => !enclosed.includes(element))
    .map((element) => ({
      element,
      distance: Math.min(
        ...strokes.map((stroke) =>
          element.filled && stroke.some((point) => inside(point, element.points))
            ? 0
            : strokeDistance(stroke, element.points),
        ),
      ),
    }))
    .sort((a, b) => a.distance - b.distance);
  const touched = enclosed.length ? [] : others.filter(({ distance }) => distance <= TOUCH);
  // The shape itself comes before the panel that it is on.
  const smallestFirst = touched.toSorted((a, b) => a.element.size - b.element.size);
  const picked = [...enclosed, ...smallestFirst.map(({ element }) => element)];
  const nearby = others
    .slice(touched.length)
    .filter(({ distance }, index) => distance <= NEARBY || (!picked.length && index === 0))
    .slice(0, NEARBY_LIMIT);
  return {
    picked: picked.slice(0, PICKED_LIMIT).map(({ id }) => id),
    nearby: nearby.map(({ element }) => element.id),
  };
}
