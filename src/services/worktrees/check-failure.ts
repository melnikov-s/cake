import { stripVTControlCharacters } from "node:util";
import type { FailedTests } from "../../contracts/worktrees/merge-queue-history";

const LIMIT = 20;
const TEXT_LIMIT = 300;
/** Lines after the name of a failed test in which its error starts. */
const ERROR_WITHIN = 8;
/** How Vitest and Jest, pytest, Go, and TAP runners name a failed test in their output. */
const testPatterns = [
  /^\s*FAIL\s+(?!\d)(\S.*)$/,
  /^FAILED\s+(\S+::.*?)(?:\s+-\s+(.*))?$/,
  /^\s*--- FAIL:\s+(\S+)/,
  /^\s*not ok\s+\d+\s+-?\s*(?!.*# (?:TODO|SKIP))(\S.*)$/i,
];
const failedTestOn = (line: string) => {
  for (const pattern of testPatterns) {
    const match = pattern.exec(line);
    const name = match?.[1]?.trim();
    if (name) return { name: name.slice(0, TEXT_LIMIT), error: match?.[2]?.trim() };
  }
  return undefined;
};
/** What TAP says about a failed test before its error, and rules between two failures. */
const beforeError = /^\s*(?:---|duration_ms:|type:|location:|failureType:|[⎯─═=_-]{3,}.*$)/;

/**
 * An error of a type check, a linter or a format check, which names its file. Each looks at a line
 * and the ones after it, and returns the error in one line.
 */
const diagnostics: ReadonlyArray<
  (line: string, next: (offset: number) => string) => string | undefined
> = [
  // tsc: `src/a.ts(3,5): error TS2322: …`, or `src/a.ts:3:5 - error TS2322: …` in color.
  (line) => /^\S.*(?:\(\d+,\d+\):|:\d+:\d+ -) error TS\d+: .+$/.exec(line)?.[0],
  // Oxlint: `× rule: …`, then the place in a frame.
  (line, next) => {
    const problem = /^\s*[×x✖]\s+(\S+\(\S+\): .+)$/.exec(line)?.[1];
    const place = /^\s*(?:,-|╭─)\[(.+)\]\s*$/.exec(next(1))?.[1];
    return problem && place ? `${place}: ${problem}` : undefined;
  },
  // `src/a.ts:3:5: error …`, as Oxlint, ESLint and compilers print it without a frame.
  (line) => /^\S.*:\d+(?::\d+)?: (?:fatal )?error\b.+$/.exec(line)?.[0],
  // Knip: `Unused exports (1)`, then the first one.
  (line, next) =>
    /^(?:Unused|Unlisted|Unresolved|Duplicate) .+ \(\d+\)$/.test(line) && next(1).trim()
      ? `${line}: ${next(1)
          .trim()
          .replace(/\s{2,}/g, " ")}`
      : undefined,
  // Oxfmt lists the files under this heading.
  (line, next) => {
    const file = [1, 2].map((offset) => /^(\S.*) \(\d+ms\)$/.exec(next(offset))?.[1]).find(Boolean);
    return line.startsWith("Checking formatting") && file ? `${file} is not formatted` : undefined;
  },
  // An error that ended a Node program. It comes before the stack and the version.
  (line, next) =>
    /^Node\.js v\d/.test(line)
      ? Array.from({ length: 40 }, (_, index) => next(-1 - index)).find((before) =>
          /^\w*Error\b.*: \S/.test(before),
        )
      : undefined,
  // Prettier.
  (line) => {
    const file = /^\[warn\] (\S+\.\w+)$/.exec(line)?.[1];
    return file && `${file} is not formatted`;
  },
];

/** What a package manager, Cake or its validation queue adds after the output of the command. */
const wrapperLine = /^(?:#|\[cake:validation\]|\s*(?:ELIFECYCLE|npm (?:error|ERR!)))/;

interface CheckFailure {
  readonly failedTests?: FailedTests;
  readonly error?: string;
  readonly lastLine?: string;
}

/** What the output itself says about why the check failed. It has only what Cake recognizes. */
export function checkFailureIn(output: string, truncated: boolean): CheckFailure {
  const lines = stripVTControlCharacters(output)
    .split("\n")
    .map((line) => line.trimEnd());
  const names = new Set<string>();
  let testError: string | undefined;
  for (const [index, line] of lines.entries()) {
    const failed = failedTestOn(line);
    if (!failed) continue;
    if (!names.size)
      testError =
        failed.error ??
        lines
          .slice(index + 1, index + 1 + ERROR_WITHIN)
          .find((next) => next.trim() && !beforeError.test(next) && !failedTestOn(next));
    names.add(failed.name);
  }
  const lastLine = lines.findLast((line) => line.trim() && !wrapperLine.test(line))?.trim();
  // A test can print errors that it expects, so with failed tests only theirs counts.
  let error = testError;
  if (!names.size)
    for (const [index, line] of lines.entries()) {
      for (const find of diagnostics) error ??= find(line, (offset) => lines[index + offset] ?? "");
      if (error) break;
    }
  return {
    ...(names.size
      ? {
          failedTests: {
            names: [...names].slice(0, LIMIT),
            ...(truncated || names.size > LIMIT ? { partial: true as const } : null),
          },
        }
      : null),
    ...(error ? { error: error.trim().slice(0, TEXT_LIMIT) } : null),
    ...(lastLine ? { lastLine: lastLine.slice(0, TEXT_LIMIT) } : null),
  };
}
