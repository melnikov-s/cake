import { stripVTControlCharacters } from "node:util";
import type { FailedTests } from "../../contracts/worktrees/merge-queue-history";

const LIMIT = 20;
/** How Vitest and Jest, pytest, Go, and TAP runners name a failed test in their output. */
const patterns = [
  /^\s*FAIL\s+(?!\d)(\S.*)$/,
  /^FAILED\s+(\S+::.*?)(?:\s+-\s.*)?$/,
  /^\s*--- FAIL:\s+(\S+)/,
  /^\s*not ok\s+\d+\s+-?\s*(?!.*# (?:TODO|SKIP))(\S.*)$/i,
];

/** Failed tests by the names in the output. Undefined if it names none. */
export function failedTestsIn(output: string, truncated: boolean): FailedTests | undefined {
  const names = new Set<string>();
  for (const line of stripVTControlCharacters(output).split("\n"))
    for (const pattern of patterns) {
      const name = pattern.exec(line)?.[1]?.trim();
      if (name) names.add(name.slice(0, 300));
    }
  if (!names.size) return undefined;
  return {
    names: [...names].slice(0, LIMIT),
    ...(truncated || names.size > LIMIT ? { partial: true as const } : null),
  };
}
