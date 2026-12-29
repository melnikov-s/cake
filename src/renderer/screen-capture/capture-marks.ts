import {
  captureDrawingPoints,
  type CaptureDrawing,
  type CaptureInterval,
  type CapturePoint,
  type CaptureRect,
} from "../../contracts/desktop/screen-capture-data";

/** What the user sees as one mark: one drawing, or strokes made close together in time and place. */
export interface CaptureMark {
  readonly number: number;
  readonly drawings: readonly CaptureDrawing[];
  readonly label: string;
  /** Absent for a mark with a note of its own. */
  readonly drawn?: CaptureInterval;
  readonly spokenAt?: number;
}

/** Lifting the pen or the button and starting the head of an arrow takes well under a second. */
const STROKE_PAUSE_MS = 1_000;
const STROKE_DISTANCE = 40;

/** Screenshot pixels for one unit of the stroke width and distances, as in the painted image. */
export const captureUnit = (width: number, height: number) =>
  Math.max(1, Math.max(width, height) / 1800);

/** Joins consecutive strokes into marks and numbers them. The order of the drawings stays. */
export function captureMarks(
  drawings: readonly CaptureDrawing[],
  unit: number,
  firstNumber = 1,
): CaptureMark[] {
  const groups: CaptureDrawing[][] = [];
  for (const drawing of drawings) {
    const group = groups.at(-1);
    if (group && continues(group, drawing, unit)) group.push(drawing);
    else groups.push([drawing]);
  }
  return groups.map((group, index) => {
    const [first] = group;
    const last = group.at(-1)!;
    return {
      number: firstNumber + index,
      drawings: group,
      label: first!.label,
      ...(first!.drawn &&
        last.drawn && { drawn: { start: first!.drawn.start, end: last.drawn.end } }),
      ...(first!.spokenAt !== undefined && { spokenAt: first!.spokenAt }),
    };
  });
}

/** The arrow tool draws a complete mark, so only freehand strokes join. */
function continues(group: readonly CaptureDrawing[], next: CaptureDrawing, unit: number) {
  const last = group.at(-1)!;
  if (last.kind !== "freehand" || next.kind !== "freehand" || !last.drawn || !next.drawn)
    return false;
  if (next.drawn.start - last.drawn.end > STROKE_PAUSE_MS) return false;
  if (leavesLoop(last.points, next.points, unit)) return false;
  return group.some(
    (drawing) =>
      strokeDistance(captureDrawingPoints(drawing), next.points) <= STROKE_DISTANCE * unit,
  );
}

/** "These [circle] go there [arrow]" is two marks, however quickly the arrow leaves the circle. */
function leavesLoop(loop: readonly CapturePoint[], next: readonly CapturePoint[], unit: number) {
  if (!isClosed(loop)) return false;
  const box = captureBox(loop);
  const reach = Math.max(box.width, box.height, 2 * STROKE_DISTANCE * unit);
  return next.some((point) => strokeDistance([point], loop) > reach);
}

const segments = (points: readonly CapturePoint[]) =>
  points.length === 1
    ? [[points[0]!, points[0]!] as const]
    : points.slice(1).map((point, index) => [points[index]!, point] as const);

function strokeDistance(left: readonly CapturePoint[], right: readonly CapturePoint[]) {
  let nearest = Infinity;
  for (const [a, b] of segments(left))
    for (const [c, d] of segments(right)) {
      if (cross(a, b, c, d)) return 0;
      nearest = Math.min(
        nearest,
        pointDistance(a, c, d),
        pointDistance(b, c, d),
        pointDistance(c, a, b),
        pointDistance(d, a, b),
      );
    }
  return nearest;
}

function pointDistance(point: CapturePoint, from: CapturePoint, to: CapturePoint) {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const length = x * x + y * y;
  const at = length
    ? Math.max(0, Math.min(1, ((point.x - from.x) * x + (point.y - from.y) * y) / length))
    : 0;
  return Math.hypot(point.x - from.x - at * x, point.y - from.y - at * y);
}

const side = (a: CapturePoint, b: CapturePoint, c: CapturePoint) =>
  Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const cross = (a: CapturePoint, b: CapturePoint, c: CapturePoint, d: CapturePoint) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

export function captureBox(points: readonly CapturePoint[]): CaptureRect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const markPoints = (mark: CaptureMark) => mark.drawings.flatMap(captureDrawingPoints);
const middle = (rect: CaptureRect) => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
});

function place(point: CapturePoint, region: CaptureRect) {
  const third = (value: number) => Math.max(0, Math.min(2, Math.floor(value * 3)));
  const row = ["top", "middle", "bottom"][third((point.y - region.y) / region.height)]!;
  const column = ["left", "center", "right"][third((point.x - region.x) / region.width)]!;
  return row === "middle" && column === "center" ? "center" : `${row} ${column}`;
}

const pathLength = (points: readonly CapturePoint[]) =>
  segments(points).reduce((sum, [from, to]) => sum + Math.hypot(to.x - from.x, to.y - from.y), 0);
const isStraight = (points: readonly CapturePoint[]) => {
  const first = points[0]!;
  const last = points.at(-1)!;
  return Math.hypot(last.x - first.x, last.y - first.y) >= 0.95 * pathLength(points);
};

/** The end comes back to the beginning. Hands overshoot, so compare the outer quarters. */
function isClosed(points: readonly CapturePoint[]) {
  const box = captureBox(points);
  const long = Math.max(box.width, box.height);
  if (Math.min(box.width, box.height) < 0.15 * long) return false;
  if (pathLength(points) > 5 * (box.width + box.height)) return false;
  const quarter = Math.max(1, Math.floor(points.length / 4));
  const gap = strokeDistance(points.slice(0, quarter), points.slice(-quarter));
  return gap <= 0.15 * Math.hypot(box.width, box.height);
}

/** A hand-drawn arrow: a straight line, then only short strokes at one of its ends. */
function lineWithHead(
  [line, ...rest]: readonly (readonly CapturePoint[])[],
  region: CaptureRect,
): string | undefined {
  if (!line || !isStraight(line)) return undefined;
  const length = pathLength(line);
  const near = (end: CapturePoint) =>
    rest.every((stroke) =>
      stroke.every((point) => Math.hypot(point.x - end.x, point.y - end.y) <= 0.4 * length),
    );
  const start = line[0]!;
  const end = line.at(-1)!;
  const side = near(end) ? "end" : near(start) ? "start" : undefined;
  if (!side) return undefined;
  const strokes = rest.length === 1 ? "a short stroke" : `${rest.length} short strokes`;
  return `line from ${place(start, region)} to ${place(end, region)} with ${strokes} at its ${side}`;
}

/**
 * Shape and position, as far as the drawing itself shows them. What a mark means, and what is
 * under it, is for the reader of the screenshot to decide.
 */
export function describeCaptureMark(mark: CaptureMark, region: CaptureRect) {
  const at = place(middle(captureBox(markPoints(mark))), region);
  const [drawing, second] = mark.drawings;
  if (!drawing) return at;
  if (second) {
    const lines = mark.drawings.map(captureDrawingPoints);
    const crossing =
      lines.length === 2 && lines.every(isStraight) && strokeDistance(lines[0]!, lines[1]!) === 0;
    if (crossing) return `2 crossing lines, ${at}`;
    return lineWithHead(lines, region) ?? `${lines.length} strokes, ${at}`;
  }
  const points = captureDrawingPoints(drawing);
  const from = place(points[0]!, region);
  const to = place(points.at(-1)!, region);
  const path = from === to ? `, ${at}` : ` from ${from} to ${to}`;
  if (drawing.kind === "arrow") return `arrow${path}`;
  if (isStraight(points)) return `straight line${path}`;
  return isClosed(points) ? `closed loop, ${at}` : `open stroke${path}`;
}

/** Close-ups per screenshot. The rest is still visible, and numbered, in the screenshot. */
const CLOSE_UP_LIMIT = 12;

export interface CaptureCloseUp {
  readonly number: number;
  readonly rect: CaptureRect;
}

/**
 * The part of the screenshot around each mark. A mark across most of the screenshot has none,
 * because it would not be any larger. Beyond the limit the smallest marks win: they are hardest to see.
 */
export function captureCloseUps(
  marks: readonly CaptureMark[],
  region: CaptureRect,
  unit: number,
): CaptureCloseUp[] {
  return marks
    .map((mark) => {
      const box = captureBox(markPoints(mark));
      const pad = Math.max(80 * unit, Math.max(box.width, box.height) * 0.35);
      const width = Math.min(region.width, Math.max(box.width + 2 * pad, 420 * unit));
      const height = Math.min(region.height, Math.max(box.height + 2 * pad, 280 * unit));
      const center = middle(box);
      const inside = (value: number, min: number, max: number) =>
        Math.max(min, Math.min(max, value));
      return {
        number: mark.number,
        rect: {
          x: inside(center.x - width / 2, region.x, region.x + region.width - width),
          y: inside(center.y - height / 2, region.y, region.y + region.height - height),
          width,
          height,
        },
      };
    })
    .filter(({ rect }) => rect.width < 0.7 * region.width && rect.height < 0.7 * region.height)
    .sort((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height)
    .slice(0, CLOSE_UP_LIMIT)
    .sort((a, b) => a.number - b.number);
}
