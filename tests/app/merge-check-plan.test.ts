import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import type { TestSuite } from "../../scripts/affected-test-rules";
import { planCheck, takeFailureNote } from "../../scripts/merge-check-plan";

const suites: TestSuite[] = ["app", "integration"];

it("runs what the changes can break, and everything on request or without changes", () => {
  const plan = (options: { changed: boolean; all: boolean }) =>
    planCheck({ suites, ...options }).map(({ suite, run }) => [suite, run]);
  const all = suites.map((suite) => [suite, "all"]);
  expect(plan({ changed: true, all: false })).toEqual(suites.map((suite) => [suite, "affected"]));
  expect(plan({ changed: true, all: true })).toEqual(all);
  expect(plan({ changed: false, all: false })).toEqual(all);
});

it("runs only the failed tests again, each in its suite", () => {
  const retry = [
    "tests/electron/a.smoke.spec.ts",
    "tests/full-app/a.test.ts",
    "tests/app/a.test.ts",
    "tests/integration/a.test.ts",
  ];
  const plans = planCheck({ suites, changed: true, all: false, retry });
  expect(plans.map((plan) => [plan.suite, plan.run === "files" && plan.files])).toEqual([
    ["electron", ["tests/electron/a.smoke.spec.ts"]],
    ["app", ["tests/full-app/a.test.ts", "tests/app/a.test.ts"]],
    ["integration", ["tests/integration/a.test.ts"]],
  ]);
});

it("notes the failed tests for the merge queue, and hides its variables from the tests", () => {
  const directory = mkdtempSync(join(tmpdir(), "merge-check-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "note");
  writeFileSync(path, "");
  const environment = (retry: string): NodeJS.ProcessEnv => ({
    CAKE_MERGE_CHECK_FAILURE: path,
    CAKE_MERGE_CHECK_RETRY: retry,
    CAKE_MERGE_CHECK_STATUS: join(directory, "status"),
  });
  const first = environment("");
  const note = takeFailureNote(first);
  expect(note.retry).toBeUndefined();
  expect(first).toEqual({});
  expect(() => takeFailureNote(environment("1"))).toThrow("names no test");

  note.write(["tests/app/a.test.ts", "tests/app/b.test.ts"]);
  expect(readFileSync(path, "utf8")).toBe("tests/app/a.test.ts\ntests/app/b.test.ts\n");
  const second = environment("1");
  expect(takeFailureNote(second).retry).toEqual(["tests/app/a.test.ts", "tests/app/b.test.ts"]);
  expect(second).toEqual({});

  // Outside of the merge queue nobody asks.
  takeFailureNote({}).write(["tests/app/a.test.ts"]);
  expect(() => takeFailureNote({ CAKE_MERGE_CHECK_RETRY: "1" })).toThrow("names no test");
});
