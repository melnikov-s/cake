import { describe, expect, it } from "vitest";
import { highestCaptureMark, keepsCaptureMarks } from "../../../src/contracts/desktop/capture-text";
import type {
  CaptureDrawing,
  CaptureInterval,
  CapturePoint,
} from "../../../src/contracts/desktop/screen-capture-data";
import { AudioClock } from "../../../src/renderer/dictation/audio-clock";
import {
  captureCloseUps,
  captureMarks,
  describeCaptureMark,
} from "../../../src/renderer/screen-capture/capture-marks";
import {
  captureNarrationText,
  layoutNarration,
  retimeWords,
} from "../../../src/renderer/screen-capture/capture-narration";
import { circle, spoken } from "./fixtures/spoken-capture";

const region = { x: 0, y: 0, width: 1200, height: 800 };
const at = (start: number, end = start + 100): CaptureInterval => ({ start, end });
const stroke = (points: CapturePoint[], drawn?: CaptureInterval): CaptureDrawing => ({
  kind: "freehand",
  points,
  label: "",
  ...(drawn && { drawn }),
});
const line = (x1: number, y1: number, x2: number, y2: number, drawn?: CaptureInterval) =>
  stroke(
    [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ],
    drawn,
  );
const placed = (words: ReturnType<typeof spoken>, drawings: CaptureDrawing[]) =>
  layoutNarration(words, captureMarks(drawings, 1)).map(({ items }) =>
    items
      .map((item) => (item.kind === "mark" ? `[${item.mark.number}]` : item.word.text))
      .join(" "),
  );

describe("Strokes and marks", () => {
  const sizes = (drawings: CaptureDrawing[]) =>
    captureMarks(drawings, 1).map((mark) => mark.drawings.length);

  it("joins strokes that are close in time and in place, and nothing else", () => {
    const shaft = line(100, 100, 300, 300, at(0, 500));
    expect(sizes([shaft, line(300, 300, 260, 295, at(900))])).toEqual([2]);
    expect(sizes([shaft, line(300, 300, 260, 295, at(1_600))])).toEqual([1, 1]);
    expect(sizes([shaft, line(500, 300, 560, 295, at(900))])).toEqual([1, 1]);
    // Crossing lines have no ends near each other.
    expect(sizes([shaft, line(300, 100, 100, 300, at(900))])).toEqual([2]);
    // A finished arrow of the arrow tool, and marks with their own note, stay apart.
    const arrow = (drawn: CaptureInterval): CaptureDrawing => ({
      kind: "arrow",
      start: { x: 100, y: 100 },
      end: { x: 200, y: 200 },
      label: "",
      drawn,
    });
    expect(sizes([arrow(at(0)), arrow(at(200))])).toEqual([1, 1]);
    expect(sizes([line(100, 100, 300, 300), line(300, 300, 260, 295)])).toEqual([1, 1]);
  });

  it("starts a new mark for an arrow that leaves a circle right away", () => {
    const loop = stroke(circle(300, 300), at(0, 400));
    expect(
      sizes([loop, line(345, 300, 700, 500, at(700)), line(700, 500, 650, 495, at(1_000))]),
    ).toEqual([1, 2]);
    // A line through the circle, or a letter beside it, still belongs to it.
    expect(sizes([loop, line(250, 250, 350, 350, at(700))])).toEqual([2]);
    expect(sizes([loop, line(350, 260, 390, 340, at(700))])).toEqual([2]);
  });

  it("numbers from the first free number and spans the time of all strokes", () => {
    const marks = captureMarks(
      [
        line(100, 100, 300, 300, at(0, 500)),
        line(300, 300, 260, 295, at(900, 950)),
        line(900, 700, 950, 750, at(3_000)),
      ],
      1,
      7,
    );
    expect(marks.map(({ number, drawn }) => [number, drawn])).toEqual([
      [7, { start: 0, end: 950 }],
      [8, { start: 3_000, end: 3_100 }],
    ]);
  });

  it.each<[string, CaptureDrawing[]]>([
    ["closed loop, top right", [stroke(circle(1100, 60), at(0))]],
    ["straight line, top left", [line(50, 50, 150, 52, at(0))]],
    ["straight line from bottom left to top right", [line(50, 750, 1150, 50, at(0))]],
    [
      "open stroke, center",
      [
        stroke(
          [
            { x: 500, y: 400 },
            { x: 600, y: 300 },
            { x: 700, y: 400 },
          ],
          at(0),
        ),
      ],
    ],
    [
      "2 crossing lines, center",
      [line(500, 300, 700, 500, at(0)), line(700, 300, 500, 500, at(300))],
    ],
    [
      "line from top left to center with 2 short strokes at its end",
      [
        line(100, 100, 600, 400, at(0)),
        line(600, 400, 560, 340, at(300)),
        line(600, 400, 530, 400, at(600)),
      ],
    ],
    ["2 strokes, center", [stroke(circle(560, 400), at(0)), stroke(circle(640, 400), at(300))]],
    [
      "arrow from top left to bottom right",
      [
        {
          kind: "arrow",
          start: { x: 50, y: 50 },
          end: { x: 1100, y: 700 },
          label: "",
          drawn: at(0),
        },
      ],
    ],
  ])("says no more than what was drawn: %s", (description, drawings) => {
    const [mark, ...others] = captureMarks(drawings, 1);
    expect(others).toEqual([]);
    expect(describeCaptureMark(mark!, region)).toBe(description);
  });

  it("enlarges the surroundings of at most twelve marks, inside the screenshot", () => {
    const large = stroke(circle(600, 400, 380), at(0));
    const small = Array.from({ length: 14 }, (_, index) =>
      stroke(circle(60 + index * 80, 60, 10 + index), at((index + 1) * 5_000)),
    );
    const closeUps = captureCloseUps(captureMarks([large, ...small], 1), region, 1);
    expect(closeUps.map(({ number }) => number)).toHaveLength(12);
    expect(closeUps.map(({ number }) => number)).not.toContain(1);
    for (const { rect } of closeUps) {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(1200);
      expect(rect.y + rect.height).toBeLessThanOrEqual(800);
    }
  });
});

describe("Marks among the words", () => {
  const dot = (drawn: CaptureInterval) => stroke(circle(300, 300), drawn);

  it("joins the nearer sentence when it falls between two", () => {
    const words = [...spoken("Look here.", 0), ...spoken("Now there.", 3_000)];
    expect(placed(words, [dot(at(900))])).toEqual(["Look here. [1]", "Now there."]);
    expect(placed(words, [dot(at(2_700))])).toEqual(["Look here.", "[1] Now there."]);
  });

  it("counts the time until the end of a drawing when it leads to the next words", () => {
    const words = [...spoken("Look here.", 0), ...spoken("Now there.", 4_000)];
    // Begins just after the first sentence, but takes until the second one.
    expect(placed(words, [dot(at(1_800, 3_900))])).toEqual(["Look here.", "[1] Now there."]);
  });

  it("starts a new line after a pause, and leaves a mark far from any words alone", () => {
    const words = [...spoken("so this", 0), ...spoken("goes there", 10_000)];
    expect(placed(words, [dot(at(5_000))])).toEqual(["so this", "[1]", "goes there"]);
    expect(placed([], [dot(at(5_000))])).toEqual(["[1]"]);
  });

  it("keeps the order of several marks inside one word", () => {
    const words = spoken("Everything", 0).map((word) => ({ ...word, endMs: 3_000 }));
    expect(placed(words, [dot(at(1_600)), stroke(circle(900, 600), at(2_000))])).toEqual([
      "Everything [1] [2]",
    ]);
  });

  it("marks what is outside a crop, and lists notes after the words", () => {
    const marks = captureMarks(
      [
        dot(at(600)),
        stroke(circle(1100, 700), at(2_000)),
        { ...line(310, 300, 350, 350), label: "typed" },
      ],
      1,
    );
    const crop = { x: 200, y: 200, width: 300, height: 300 };
    expect(
      captureNarrationText({
        words: spoken("Both of these change.", 0),
        untimed: "",
        marks,
        rect: crop,
        region: crop,
      }),
    ).toBe(
      [
        "Said while drawing on it. Each [mark] is where its drawing began.",
        "0:00 Both of [1 at 0:00: closed loop, center] these change [2 at 0:02: outside this crop].",
        "3. typed",
      ].join("\n"),
    );
  });

  it("gives cleaned words the times of what they replaced", () => {
    const heard = spoken("um move the the buton down", 0);
    const cleaned = retimeWords(heard, "Move the button all the way down.");
    expect(cleaned.map(({ text }) => text).join(" ")).toBe("Move the button all the way down.");
    expect(cleaned[0]).toEqual({ text: "Move", startMs: 400, endMs: 750 });
    expect(cleaned.at(-1)).toEqual({ text: "down.", startMs: 2_000, endMs: 2_350 });
    const starts = cleaned.map(({ startMs }) => startMs);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(retimeWords(heard, "  ")).toBe(heard);
  });
});

describe("Marks in a message", () => {
  const text =
    "note\n\nk3f.png\nSaid while drawing on it.\n0:02 These [4 at 0:03: closed loop, top] move down [5 at 0:05: open stroke, left].\n6. typed\n\nAnd 12. not a mark [9 at noon]";

  it("finds the highest number only in the text of a screenshot", () => {
    expect(highestCaptureMark(text)).toBe(6);
    expect(highestCaptureMark("1. first\n2. second")).toBe(0);
  });

  it("accepts a rewrite only if every mark and time stays with its words", () => {
    const clean = text.replace("These", "These things").replace("move down", "should move down");
    expect(keepsCaptureMarks(text, clean)).toBe(true);
    for (const changed of [
      text.replace("[4 at 0:03: closed loop, top] ", ""),
      text.replace("0:02 These", "These"),
      text.replace("closed loop", "circle"),
      text.replace(
        "These [4 at 0:03: closed loop, top] move down",
        "These move down [4 at 0:03: closed loop, top]",
      ),
    ])
      expect(keepsCaptureMarks(text, changed)).toBe(false);
  });
});

describe("The clock of the audio", () => {
  it("takes the least delayed packets, and moves only what follows a gap", () => {
    const clock = new AudioClock();
    let now = 500;
    for (let packet = 0; packet < 100; packet++) {
      now += 100;
      if (packet === 50) now += 3_000;
      // Packets arrive up to 80 ms late.
      clock.add(1_600, now + (packet % 5) * 20);
    }
    expect(clock.timeAt(0)).toBe(500);
    expect(clock.timeAt(2_000)).toBe(2_500);
    expect(clock.timeAt(7_000)).toBe(10_500);
  });
});
