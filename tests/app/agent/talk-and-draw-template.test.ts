import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// The template's own types need Excalidraw, which is no dependency of Cake.
type Point = { x: number; y: number };
type Stroke = { points: readonly Point[]; start: number; end: number };
type Mark = { number: number; strokes: readonly Stroke[]; start: number; end: number };
type Word = { text: string; startMs: number; endMs: number };
type Box = Point & { width: number; height: number };
type Shape = Box & {
  id: string;
  type: string;
  angle?: number;
  points?: readonly (readonly [number, number])[];
  text?: string;
  containerId?: string | null;
  isDeleted?: boolean;
};
type Described = { id: string; type: string; text?: string } & Box;
type MarkData = Box & {
  number: number;
  startMs: number;
  endMs: number;
  shapes: Described[];
  nearby: Described[];
  words: string;
};
type View = Point & { zoom: number };
interface MarkLayer {
  readonly strokes: readonly Stroke[];
  readonly canUndo: boolean;
  choose(tool: "Draw" | "Move" | "Erase" | "Pan"): void;
  undo(): void;
  clear(): void;
  begin(point: Point, timeStamp: number): void;
  move(point: Point, timeStamp: number): void;
  end(): void;
  drop(): void;
  wheel(point: Point, dx: number, dy: number, zooming: boolean): void;
}
interface Module {
  readonly window: EventTarget;
  describeMarks(
    marks: readonly Mark[],
    elements: readonly Shape[],
    words: readonly Word[],
  ): MarkData[];
  followPen(
    canvas: HTMLCanvasElement,
    layer: Pick<MarkLayer, "begin" | "move" | "end" | "drop">,
    panning: () => boolean,
    interrupted: (interruption: Record<string, unknown>) => void,
  ): () => void;
  groupMarks(strokes: readonly Stroke[]): Mark[];
  MarkLayer: new (canvas: {
    view(): View;
    navigate(view: View): void;
    time(timeStamp: number): number;
    changed(): void;
  }) => MarkLayer;
  markLine(mark: MarkData): string;
  markRegions(marks: readonly Mark[]): { rect: Box; marks: Mark[]; scale: number }[];
  markedShapes(mark: Mark, shapes: readonly Shape[]): { picked: Shape[]; nearby: Shape[] };
  readMarks(
    marks: readonly Mark[],
    elements: readonly Shape[],
    words: readonly Word[],
    options?: { numbers?: number[]; strokes?: boolean; shapes?: boolean },
  ): { marks: MarkData[]; elements?: Shape[] };
  narrate(words: readonly Word[], untimed: string, marks: readonly Mark[]): string;
}

let template: Module;
let root: string;
/** The template is one file for widgets. Only its own logic runs here, without its libraries. */
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-talk-template-"));
  const { outputFiles } = await build({
    entryPoints: [resolve(".agents/skills/excalidraw-artifacts/assets/editor.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    jsx: "automatic",
    // Other tests in this worker must not see a window.
    banner: { js: "export const window = new EventTarget();" },
    plugins: [
      {
        name: "no-libraries",
        setup(builder) {
          builder.onResolve({ filter: /^(@|react)/ }, ({ path }) => ({ path, namespace: "none" }));
          builder.onLoad({ filter: /.*/, namespace: "none" }, () => ({
            contents: "module.exports = {};",
          }));
        },
      },
    ],
  });
  const file = join(root, "editor.mjs");
  await writeFile(file, outputFiles[0]!.contents);
  template = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Module;
});
afterAll(() => rm(root, { recursive: true, force: true }));

const line = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y }));
const loop = (x: number, y: number, rx: number, ry = rx) =>
  Array.from({ length: 33 }, (_, index) => ({
    x: x + rx * Math.cos((index * Math.PI) / 16),
    y: y + ry * Math.sin((index * Math.PI) / 16),
  }));
const strokes = (...drawn: [Point[], number, number][]) =>
  drawn.map(([points, start, end]) => ({ points, start, end }));
const mark = (...lines: Point[][]) => {
  const marks = template.groupMarks(lines.map((points) => ({ points, start: 0, end: 100 })));
  expect(marks).toHaveLength(1);
  return marks[0]!;
};
const shape = (
  id: string,
  type: string,
  x: number,
  y: number,
  width: number,
  height = width,
  more: Partial<Shape> = {},
): Shape => ({ id, type, x, y, width, height, angle: 0, ...more });
const ids = ({ picked, nearby }: { picked: Shape[]; nearby: Shape[] }) => ({
  picked: picked.map(({ id }) => id),
  nearby: nearby.map(({ id }) => id),
});
const said = (text: string, from: number) =>
  text.split(" ").map((word, index) => ({
    text: word,
    startMs: from + index * 400,
    endMs: from + index * 400 + 350,
  }));

const green = shape("green", "diamond", 0, 0, 100);
const blue = shape("blue", "diamond", 130, 0, 100);

it("counts the strokes of one gesture as one mark", () => {
  const cross = strokes(
    [line([0, 0], [50, 50]), 0, 200],
    [line([50, 0], [0, 50]), 700, 900],
    // Later, or far away, it is another mark.
    [line([0, 10], [50, 10]), 2_000, 2_100],
    [line([900, 10], [950, 10]), 2_200, 2_300],
  );
  expect(template.groupMarks(cross).map(({ number, strokes }) => [number, strokes.length])).toEqual(
    [
      [1, 2],
      [2, 1],
      [3, 1],
    ],
  );
  const circleThenArrow = strokes([loop(0, 0, 40), 0, 500], [line([45, 0], [300, 0]), 900, 1_200]);
  expect(template.groupMarks(circleThenArrow)).toHaveLength(2);
});

it("keeps the points of long strokes, and groups them like short ones", () => {
  const circle = Array.from({ length: 2_000 }, (_, i) => ({
    x: 100 * Math.cos(i / 300),
    y: 100 * Math.sin(i / 300),
  }));
  const long = (from: number, to: number, y: number) =>
    Array.from({ length: 1_000 }, (_, i) => ({ x: from + ((to - from) * i) / 999, y }));
  const sizes = (line: Point[]) =>
    template
      .groupMarks(strokes([circle, 0, 900], [line, 1_200, 1_500]))
      .map((mark) => mark.strokes.map(({ points }) => points.length));
  // The line inside the circle belongs to it. One that leaves it is a mark of its own.
  expect(sizes(long(-80, 80, 0))).toEqual([[2_000, 1_000]]);
  expect(sizes(long(0, 900, 60))).toEqual([[2_000], [1_000]]);
});

it("gives distant marks close-ups of their own", () => {
  const marks = template.groupMarks(
    strokes(
      [line([0, 0], [50, 50]), 0, 100],
      [line([300, 0], [350, 50]), 5_000, 5_100],
      [line([9_000, 0], [9_050, 50]), 9_000, 9_100],
    ),
  );
  const regions = template.markRegions(marks);
  expect(regions.map(({ marks }) => marks.map(({ number }) => number))).toEqual([[1, 2], [3]]);
  expect(regions[0]).toMatchObject({
    rect: { x: -150, y: -150, width: 650, height: 350 },
    scale: 2,
  });
});

it("tells the shapes that a mark is on from those that are only close", () => {
  const picked = { picked: ["green"], nearby: ["blue"] };
  // A generous loop may run over the neighbour's edge.
  for (const radius of [65, 90])
    expect(ids(template.markedShapes(mark(loop(50, 50, radius)), [blue, green]))).toEqual(picked);
  const cross = mark(line([15, 15], [65, 65]), line([65, 15], [15, 65]));
  const [medium, large] = [
    shape("medium", "ellipse", 0, 0, 80),
    shape("large", "ellipse", 100, -20, 120),
  ];
  expect(ids(template.markedShapes(cross, [large, medium]))).toEqual({
    picked: ["medium"],
    nearby: ["large"],
  });
  const far = shape("far", "rectangle", 600, 600, 50);
  for (const y of [115, 300])
    expect(ids(template.markedShapes(mark(line([0, y], [100, y])), [far, green]))).toEqual({
      picked: [],
      nearby: ["green"],
    });
  const scribble = mark(line([20, 112], [40, 122], [50, 112], [70, 122], [80, 112]));
  expect(ids(template.markedShapes(scribble, [far, green]))).toEqual({
    picked: [],
    nearby: ["green"],
  });
  expect(ids(template.markedShapes(scribble, []))).toEqual({ picked: [], nearby: [] });
});

it("uses the real form of a shape, not the box around it", () => {
  const corner = mark(line([2, 2], [12, 12]));
  const on = (drawn: Mark, ...shapes: Shape[]) => ids(template.markedShapes(drawn, shapes)).picked;
  expect(on(corner, green)).toEqual([]);
  expect(on(corner, shape("square", "rectangle", 0, 0, 100))).toEqual(["square"]);
  const turned = shape("turned", "rectangle", 0, 40, 100, 20, { angle: Math.PI / 2 });
  expect(on(mark(line([45, 5], [55, 5])), turned)).toEqual(["turned"]);
  const points = [
    [0, 0],
    [100, 100],
  ] as const;
  const arrow = shape("arrow", "arrow", 0, 0, 100, 100, { points });
  expect(on(mark(line([80, 10], [90, 20])), arrow)).toEqual([]);
  expect(on(mark(line([40, 60], [60, 40])), arrow)).toEqual(["arrow"]);
  // The shape comes before its panel, and a frame around both is not meant.
  const panel = shape("panel", "rectangle", -100, -100, 400);
  const frame = shape("frame", "frame", -300, -300, 900);
  expect(on(mark(line([30, 50], [70, 50])), frame, panel, green)).toEqual(["green", "panel"]);
});

it("puts each mark where it was drawn in the spoken text", () => {
  const at = (...times: number[]) =>
    template.groupMarks(
      times.map((start, index) => ({
        points: line([index * 1_000, 0], [index * 1_000 + 10, 0]),
        start,
        end: start + 100,
      })),
    );
  const words = [...said("Please change this now.", 0), ...said("Then stop.", 4_000)];
  expect(template.narrate(words, "", at(800, 4_900))).toBe(
    "Please change [1] this now.\nThen stop [2].",
  );
  expect(template.narrate(words, "", at(20_000))).toBe("Please change this now.\nThen stop.\n[1]");
  expect(template.narrate([], "Without times.", at(0, 2_000))).toBe(
    "Without times.\nMarks: [1] [2]",
  );
  expect(template.narrate([], "", [])).toBe("");
});

it("describes a mark with its place, shapes, labels and words", () => {
  const label = {
    ...shape("label", "text", 20, 40, 60, 20),
    text: "Start\nhere",
    containerId: "green",
  };
  const [facts] = template.describeMarks(
    [mark(loop(50, 50, 65))],
    [green, label, blue, { ...shape("gone", "rectangle", 40, 40, 10), isDeleted: true }],
    said("this one please", 0),
  );
  expect(facts).toEqual({
    number: 1,
    x: -15,
    y: -15,
    width: 130,
    height: 130,
    startMs: 0,
    endMs: 100,
    shapes: [
      { id: "green", type: "diamond", text: "Start\nhere", x: 0, y: 0, width: 100, height: 100 },
    ],
    nearby: [{ id: "blue", type: "diamond", x: 130, y: 0, width: 100, height: 100 }],
    words: "this",
  });
  expect(template.markLine(facts!)).toBe(
    "[1] on green (diamond “Start here”) · near blue (diamond) · at x -15, y -15, 130 × 130 · while saying “this”",
  );
});

function layer(view = { x: 0, y: 0, zoom: 1 }) {
  const canvas = {
    view: () => view,
    navigate: (next: typeof view) => {
      view = next;
    },
    time: (timeStamp: number) => timeStamp,
    changed: vi.fn(),
  };
  const marks = new template.MarkLayer(canvas);
  const drag = (from: Point, to: Point, at = 0) => {
    marks.begin(from, at);
    marks.move(to, at + 50);
    marks.end();
  };
  return { marks, drag, view: () => view };
}

it("gives the lines and the shapes of chosen marks as data when asked", () => {
  const marks = template.groupMarks(
    strokes([loop(50, 50, 70), 0, 200], [line([800.04, 0], [900, 0]), 1_500, 1_600]),
  );
  const label = shape("label", "text", 30, 40, 40, 20, { text: "Start", containerId: "green" });
  const elements = [green, label, blue, shape("far", "rectangle", 3_000, 0, 10)];
  const facts = template.readMarks(marks, elements, said("this one", 0));
  expect(facts).toEqual({ marks: template.describeMarks(marks, elements, said("this one", 0)) });

  const second = template.readMarks(marks, elements, [], { numbers: [2], strokes: true });
  expect(second.marks).toMatchObject([
    {
      number: 2,
      strokes: [
        {
          startMs: 1_500,
          endMs: 1_600,
          points: [
            [800, 0],
            [900, 0],
          ],
        },
      ],
    },
  ]);
  const first = template.readMarks(marks, elements, [], { numbers: [1], shapes: true });
  expect(first.marks[0]).not.toHaveProperty("strokes");
  expect(first.elements).toEqual([green, label, blue]);
});

it("keeps marks in the scene while it scrolls and zooms, and undoes each step", () => {
  const { marks, drag, view } = layer({ x: 100, y: 0, zoom: 2 });
  drag({ x: 100, y: 0 }, { x: 140, y: 0 });
  marks.wheel({ x: 0, y: 0 }, 50, 20, false);
  expect(view()).toEqual({ x: 50, y: -20, zoom: 2 });
  marks.wheel({ x: 50, y: -20 }, 0, -300, true);
  expect(view()).toMatchObject({ x: 50, y: -20 });
  expect(marks.strokes[0]!.points.at(-1)).toEqual({ x: 20, y: 0 });
  marks.choose("Move");
  const { zoom } = view();
  drag({ x: 50, y: -20 }, { x: 50, y: -20 + 10 * zoom });
  expect(marks.strokes[0]!.points.at(-1)).toEqual({ x: 20, y: 10 });
  marks.choose("Erase");
  drag({ x: 50, y: -20 + 10 * zoom }, { x: 50, y: -20 + 10 * zoom });
  expect(marks.strokes).toHaveLength(0);
  marks.choose("Pan");
  drag({ x: 0, y: 0 }, { x: 30, y: 0 });
  expect(view().x).toBe(80);
  marks.undo();
  marks.undo();
  expect(marks.strokes[0]!.points.at(-1)).toEqual({ x: 20, y: 0 });
  marks.undo();
  expect(marks.canUndo).toBe(false);
});

it("keeps every stroke that the system interrupts, and says how, but never where", () => {
  const { marks } = layer();
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture: () => {
      throw new Error("No such pointer");
    },
    focus: () => undefined,
  }) as unknown as HTMLCanvasElement;
  const interrupted = vi.fn();
  const stop = template.followPen(canvas, marks, () => false, interrupted);
  type Pointer = readonly [id: number, type: "pen" | "touch" | "mouse"];
  const pen: Pointer = [2, "pen"];
  const mouse: Pointer = [1, "mouse"];
  let time = 0;
  const send = (type: string, [pointerId, pointerType]: Pointer, x: number, buttons = 1) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      pointerId,
      pointerType,
      buttons,
      button: 0,
      clientX: x,
      clientY: 0,
    });
    Object.defineProperty(event, "timeStamp", { value: (time += 10) });
    const onCanvas = type === "pointerdown" || type === "lostpointercapture";
    (onCanvas ? canvas : template.window).dispatchEvent(event);
  };
  const draw = (pointer: Pointer, x: number) => {
    send("pointerdown", pointer, x);
    send("pointermove", pointer, x + 20);
  };
  const kept = (...ends: number[]) =>
    expect(marks.strokes.map(({ points }) => points.at(-1)!.x)).toEqual(ends);

  // Each way to interrupt a stroke, with the next stroke right behind it.
  draw(pen, 100);
  send("pointercancel", pen, 0, 0);
  kept(120);
  draw([7, "touch"], 400);
  send("pointercancel", [7, "touch"], 0, 0);
  kept(120, 420);
  // Lost capture alone doesn't end the stroke.
  draw(mouse, 700);
  send("lostpointercapture", mouse, 720);
  send("pointermove", mouse, 760);
  send("pointerup", mouse, 760, 0);
  kept(120, 420, 760);
  // Chromium on macOS can end a pen stroke as the mouse. The pen then hovers without its capture.
  draw(pen, 1000);
  send("pointerup", mouse, 1025, 0);
  send("lostpointercapture", pen, 1025, 0);
  send("pointermove", pen, 1090, 0);
  kept(120, 420, 760, 1025);
  // The pen can also come back with a new ID, or never say that it was lifted.
  draw(pen, 1300);
  send("pointermove", [3, "pen"], 1340);
  draw([4, "pen"], 1600);
  send("pointermove", [4, "pen"], 1690, 0);
  kept(120, 420, 760, 1025, 1340, 1620);
  expect(interrupted.mock.calls.map(([{ event, from, to }]) => `${event} ${from} ${to}`)).toEqual([
    "pointercancel pen pen",
    "pointercancel touch touch",
    "pointerup mouse mouse",
    "pointerup pen mouse",
    "pointerdown pen pen",
    "pointermove pen pen",
  ]);
  expect(interrupted.mock.calls[3]![0]).toEqual({
    event: "pointerup",
    from: "pen",
    to: "mouse",
    idChanged: true,
    captureLost: false,
    buttons: 0,
    durationMs: 20,
  });

  // A resting hand neither ends nor takes over the stroke of the pen.
  interrupted.mockClear();
  draw(pen, 1900);
  draw([8, "touch"], 2500);
  send("pointerup", [8, "touch"], 2500, 0);
  send("pointerup", pen, 1930, 0);
  const six = [120, 420, 760, 1025, 1340, 1620];
  kept(...six, 1930);
  expect(interrupted).not.toHaveBeenCalled();

  // Also when the capture of the pen is lost.
  draw(pen, 2100);
  send("lostpointercapture", pen, 2120);
  draw([8, "touch"], 2500);
  send("pointermove", pen, 2140);
  send("pointerup", pen, 2140, 0);
  kept(...six, 1930, 2140);
  marks.undo();

  // A hand that was there first leaves no mark, and lifting it doesn't end the stroke.
  interrupted.mockClear();
  draw([9, "touch"], 2500);
  draw(pen, 2100);
  kept(...six, 1930, 2120);
  send("pointermove", [9, "touch"], 2600);
  send("pointercancel", [9, "touch"], 2600, 0);
  send("pointermove", pen, 2150);
  send("pointerup", pen, 2150, 0);
  kept(...six, 1930, 2150);
  expect(interrupted).not.toHaveBeenCalled();
  marks.undo();
  kept(...six, 1930);

  // One step each, also in the middle of a stroke.
  marks.undo();
  kept(...six);
  draw(pen, 1900);
  kept(...six, 1920);
  marks.undo();
  kept(...six);
  send("pointerup", pen, 1930, 0);
  kept(...six);

  // What an interrupted Move or Erase already shows stays, and is one step as well.
  const placed = marks.strokes;
  marks.choose("Move");
  send("pointerdown", pen, 110);
  send("pointermove", pen, 160);
  send("pointercancel", pen, 0, 0);
  kept(170, 420, 760, 1025, 1340, 1620);
  marks.undo();
  expect(marks.strokes).toEqual(placed);
  marks.choose("Erase");
  send("pointerdown", pen, 110);
  send("pointercancel", pen, 0, 0);
  kept(420, 760, 1025, 1340, 1620);
  marks.undo();
  expect(marks.strokes).toEqual(placed);

  marks.choose("Draw");
  stop();
  draw(pen, 3000);
  expect(marks.strokes).toEqual(placed);
});

it("leaves iPadOS no touch to take the pen with, and draws a long stroke in one piece", () => {
  const { marks } = layer();
  // Like WebKit: a touch that the page does not prevent goes to a gesture of the system.
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture: () => undefined,
    focus: () => undefined,
  }) as unknown as HTMLCanvasElement;
  const interrupted = vi.fn();
  const pointer = (type: string, x: number, buttons = 1, merged: readonly number[] = []) =>
    (type === "pointerdown" ? canvas : template.window).dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        pointerId: 2,
        pointerType: "pen",
        button: 0,
        buttons,
        clientX: x,
        clientY: 0,
        getCoalescedEvents: () => merged.map((clientX) => ({ clientX, clientY: 0, timeStamp: 0 })),
      }),
    );
  const prevented = (type: string) => !canvas.dispatchEvent(new Event(type, { cancelable: true }));
  const draw = () => {
    pointer("pointerdown", 0);
    let taken = !prevented("touchstart");
    for (let x = 1; x <= 300; x++) {
      if (taken) return pointer("pointercancel", 0, 0);
      pointer("pointermove", x);
      taken = !prevented("touchmove");
    }
    return pointer("pointerup", 300, 0);
  };

  const stop = template.followPen(canvas, marks, () => false, interrupted);
  draw();
  expect(marks.strokes).toHaveLength(1);
  expect(marks.strokes[0]!.points.at(-1)!.x).toBe(300);
  expect(interrupted).not.toHaveBeenCalled();

  // A page that was busy gets several positions in one event, and the line follows each of them.
  pointer("pointerdown", 1000);
  pointer("pointermove", 1030, 1, [1010, 1020, 1030]);
  pointer("pointerup", 1030, 0);
  expect(marks.strokes[1]!.points.map(({ x }) => x)).toEqual([1000, 1010, 1020, 1030, 1030]);

  // Without the marks layer, touches are the drawing's own again.
  stop();
  expect(prevented("touchstart")).toBe(false);
});
