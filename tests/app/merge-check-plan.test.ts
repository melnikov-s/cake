import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { TestSuite } from "../../scripts/affected-test-rules";
import { parseFailureNote, planCheck, takeFailureNote } from "../../scripts/merge-check-plan";

const suites: TestSuite[] = ["app", "integration"];
const plan = (
  known: Parameters<typeof planCheck>[0]["known"],
  { changed = false, all = false } = {},
) =>
  planCheck({ suites, known, changed, all }).map(({ suite, run, ...rest }) =>
    "files" in rest ? [suite, run, rest.files] : [suite, run],
  );
const failure = { suite: "integration" as const, files: ["tests/integration/a.test.ts"] };

it("runs what a batch can break, one suite after the other", () => {
  const affected = [
    ["app", "affected"],
    ["integration", "affected"],
  ];
  expect(plan("none", { changed: true })).toEqual(affected);
  expect(plan("no queue", { changed: true })).toEqual(affected);
  expect(plan("unreadable", { changed: true })).toEqual(affected);
});

it("runs what failed first in a part of the batch, and still everything that the part can break", () => {
  expect(plan(failure, { changed: true })).toEqual([
    ["integration", "files", failure.files],
    ["app", "affected"],
    ["integration", "affected"],
  ]);
});

it("runs on main alone what failed in the batch", () => {
  expect(plan(failure)).toEqual([["integration", "files", failure.files]]);
  // The check ended while it chose tests, for example because the Mac ran out of memory.
  expect(plan({ suite: "app" })).toEqual([["app", "all"]]);
  // Format, lint or types failed, and they have already passed here.
  expect(plan("none")).toEqual([]);
});

it("runs everything without changes if it cannot tell what failed, or on request", () => {
  const all = [
    ["app", "all"],
    ["integration", "all"],
  ];
  expect(plan("no queue")).toEqual(all);
  expect(plan("unreadable")).toEqual(all);
  expect(plan(failure, { changed: true, all: true })).toEqual(all);
});

it.each([
  ["", "none"],
  [JSON.stringify(failure), failure],
  ['{"suite":"app"}', { suite: "app" }],
  ['{"suite":"app","files":[]}', "unreadable"],
  ['{"suite":"app","files":[1]}', "unreadable"],
  ['{"suite":"other","files":["a"]}', "unreadable"],
  ["not JSON", "unreadable"],
])("reads the note %j", (text, known) => {
  expect(parseFailureNote(text, suites)).toEqual(known);
});

it("takes the note from the merge queue, and hides its file from the tests", () => {
  const directory = mkdtempSync(join(tmpdir(), "merge-check-"));
  try {
    const path = join(directory, "note");
    writeFileSync(path, "");
    const env: NodeJS.ProcessEnv = { CAKE_MERGE_CHECK_FAILURE: path };
    const note = takeFailureNote(suites, env);
    expect(note.known).toBe("none");
    expect(env).toEqual({});
    note.write(failure);
    expect(parseFailureNote(readFileSync(path, "utf8"), suites)).toEqual(failure);
    expect(takeFailureNote(suites, {}).known).toBe("no queue");
    const gone = { CAKE_MERGE_CHECK_FAILURE: join(directory, "gone") };
    expect(takeFailureNote(suites, gone).known).toBe("unreadable");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
