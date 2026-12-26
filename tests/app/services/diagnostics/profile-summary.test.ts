import { expect, it } from "vitest";
import {
  codeLocation,
  summarizeAllocations,
  summarizeCpuProfile,
} from "../../../../src/services/diagnostics/profile-summary";

const frame = (
  functionName: string,
  url = "file:///Users/someone/cake/out/main/main.js",
  line = 9,
) => ({
  functionName,
  url,
  lineNumber: line,
  columnNumber: 2,
});
const root = frame("(root)", "");

it("names the busiest function with its callers, and tells idle time from work", () => {
  const summary = summarizeCpuProfile({
    nodes: [
      { id: 1, callFrame: root, children: [2, 3] },
      { id: 2, callFrame: frame("(idle)", "") },
      { id: 3, callFrame: frame("poll"), children: [4] },
      { id: 4, callFrame: frame("parse", undefined, 99) },
    ],
    samples: [2, 4, 4, 3],
    timeDeltas: [2_000, 4_000, 3_000, 1_000],
  });
  expect(summary).toEqual({
    busyPercent: 80,
    functions: [
      { percent: 70, code: "parse (main/main.js:100:3)", calledBy: ["poll (main/main.js:10:3)"] },
      { percent: 10, code: "poll (main/main.js:10:3)", calledBy: [] },
    ],
  });
});

it("adds up what each function's allocations keep, wherever it was called from", () => {
  const leaf = (selfSize: number) => ({ callFrame: frame("remember"), selfSize, children: [] });
  const summary = summarizeAllocations({
    callFrame: root,
    selfSize: 0,
    children: [
      { callFrame: frame("onEvent"), selfSize: 10, children: [leaf(3_000_000)] },
      { callFrame: frame("onTick"), selfSize: 0, children: [leaf(5_000_000)] },
    ],
  });
  expect(summary).toEqual([
    {
      keptBytes: 8_000_000,
      code: "remember (main/main.js:10:3)",
      calledBy: ["onTick (main/main.js:10:3)"],
    },
    { keptBytes: 10, code: "onEvent (main/main.js:10:3)", calledBy: [] },
  ]);
});

it("leaves the user's directories, queries and inline content out of code locations", () => {
  expect(codeLocation(frame("run"))).not.toContain("someone");
  expect(codeLocation(frame("run", "cake-widget://document/x/app.js?secret=1#part"))).toBe(
    "run (x/app.js:10:3)",
  );
  expect(codeLocation(frame("run", "data:text/javascript,const secret = 1"))).toBe(
    "run (inline:10:3)",
  );
});
