import { readFileSync, writeFileSync } from "node:fs";
import type { TestSuite } from "./affected-test-rules.ts";

/**
 * How the merge queue and its check command talk about failed tests. The command writes the failed
 * test files into the file of the first variable, one per line. Cake then runs the failed step once
 * more with the second one set, and the step runs only those. See `docs/agent/auto-merge.md`.
 */
const noteVariable = "CAKE_MERGE_CHECK_FAILURE";
const retryVariable = "CAKE_MERGE_CHECK_RETRY";
const statusVariable = "CAKE_MERGE_CHECK_STATUS";

/** Reads the first two variables and hides all of them from the tests, which can run merge queues of their own. */
export function takeFailureNote(env = process.env) {
  const path = env[noteVariable];
  const isRetry = env[retryVariable] === "1";
  delete env[noteVariable];
  delete env[retryVariable];
  delete env[statusVariable];
  let retry: string[] | undefined;
  if (isRetry) {
    retry = path === undefined ? [] : readFileSync(path, "utf8").split("\n").filter(Boolean);
    if (retry.length === 0)
      throw new Error(`${retryVariable} is set, but the file in ${noteVariable} names no test.`);
  }
  return {
    /** The test files to run instead of a selection. */
    retry,
    write: (files: readonly string[]) => {
      if (path !== undefined) writeFileSync(path, files.map((file) => `${file}\n`).join(""));
    },
  };
}

export type SuitePlan = { readonly suite: TestSuite } & (
  | { readonly run: "affected" }
  | { readonly run: "all"; readonly because: string }
  | { readonly run: "files"; readonly files: readonly string[]; readonly because: string }
);

const suiteOf = (file: string): TestSuite =>
  file.startsWith("tests/integration/")
    ? "integration"
    : file.startsWith("tests/electron/")
      ? "electron"
      : "app";

/** What a check runs, in order. */
export function planCheck({
  suites,
  changed,
  all,
  retry,
}: {
  readonly suites: readonly TestSuite[];
  readonly changed: boolean;
  readonly all: boolean;
  readonly retry?: readonly string[] | undefined;
}): SuitePlan[] {
  if (retry)
    return [...new Set(retry.map(suiteOf))].map((suite) => ({
      suite,
      run: "files",
      files: retry.filter((file) => suiteOf(file) === suite),
      because: "only these failed before",
    }));
  if (all) return suites.map((suite) => ({ suite, run: "all", because: "--all asks for it" }));
  if (changed) return suites.map((suite) => ({ suite, run: "affected" }));
  const because = "nothing changed, so nothing says which to choose";
  return suites.map((suite) => ({ suite, run: "all", because }));
}
