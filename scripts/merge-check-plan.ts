import { readFileSync, writeFileSync } from "node:fs";
import type { TestSuite } from "./affected-test-rules.ts";

/**
 * The merge queue starts every check with the path of a file in this variable. After a failure it
 * checks main alone and parts of the batch, and gives those checks the contents that the failed
 * check left. See `docs/agent/auto-merge.md`.
 */
const noteVariable = "CAKE_MERGE_CHECK_FAILURE";

/** The tests that failed, or that ran when the check ended. Without `files`, the whole suite. */
export interface FailureNote {
  readonly suite: TestSuite;
  readonly files?: readonly string[];
}
export type KnownFailure =
  | FailureNote
  /** Not in the merge queue. */
  | "no queue"
  /** Nothing has failed yet, or something before the tests did. */
  | "none"
  | "unreadable";

export function parseFailureNote(text: string, suites: readonly TestSuite[]): KnownFailure {
  if (text.trim() === "") return "none";
  try {
    const note: unknown = JSON.parse(text);
    if (typeof note !== "object" || note === null || !("suite" in note)) return "unreadable";
    const suite = suites.find((name) => name === note.suite);
    if (!suite) return "unreadable";
    if (!("files" in note)) return { suite };
    const { files } = note;
    return Array.isArray(files) &&
      files.length > 0 &&
      files.every((item) => typeof item === "string")
      ? { suite, files }
      : "unreadable";
  } catch {
    return "unreadable";
  }
}

/** Reads the note and hides the file from the tests, which can run merge queues of their own. */
export function takeFailureNote(suites: readonly TestSuite[], env = process.env) {
  const path = env[noteVariable];
  delete env[noteVariable];
  let known: KnownFailure = "no queue";
  if (path !== undefined)
    try {
      known = parseFailureNote(readFileSync(path, "utf8"), suites);
    } catch {
      known = "unreadable";
    }
  return {
    known,
    write: (note: FailureNote) => {
      if (path !== undefined) writeFileSync(path, JSON.stringify(note));
    },
  };
}

export type SuitePlan =
  | { readonly suite: TestSuite; readonly run: "affected" }
  | { readonly suite: TestSuite; readonly run: "all"; readonly because: string }
  | {
      readonly suite: TestSuite;
      readonly run: "files";
      readonly files: readonly string[];
      readonly because: string;
    };

/**
 * What a check runs, in order. A commit with changes can merge when this passes, so it always gets
 * all its affected tests. A known failure only comes first there, to end a useless check early.
 *
 * Without changes nothing is affected. In the merge queue that is main alone, after a batch failed:
 * if the same tests fail there, main is broken and no session is to blame.
 */
export function planCheck({
  suites,
  changed,
  all,
  known,
}: {
  readonly suites: readonly TestSuite[];
  readonly changed: boolean;
  readonly all: boolean;
  readonly known: KnownFailure;
}): SuitePlan[] {
  const everything = (because: string) =>
    suites.map((suite) => ({ suite, run: "all" as const, because }));
  if (all) return everything("--all asks for it");
  const failed =
    typeof known === "object" && known.files
      ? [
          {
            suite: known.suite,
            run: "files" as const,
            files: known.files,
            because: "they failed in this batch",
          },
        ]
      : [];
  if (changed) return [...failed, ...suites.map((suite) => ({ suite, run: "affected" as const }))];
  if (known === "none") return [];
  if (known === "no queue") return everything("nothing changed, so nothing says which to choose");
  if (known === "unreadable") return everything("the note about the failure cannot be read");
  return failed.length
    ? failed
    : [{ suite: known.suite, run: "all", because: "the batch failed before it chose tests" }];
}
