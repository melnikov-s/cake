import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { applyRules, everyTestCause, type TestSuite } from "./affected-test-rules.ts";

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** What this checkout changed since it left the target branch. A rebase moves that point with it. */
export function changesSinceTarget(root: string, target: string) {
  const base = git(root, "merge-base", "HEAD", target).trim();
  const paths = (...args: string[]) =>
    git(root, ...args)
      .split("\0")
      .filter(Boolean);
  const files = new Set([
    // A rename counts as both of its paths, because either may appear in a rule.
    ...paths("diff", "--name-only", "--no-renames", "-z", base),
    ...paths("ls-files", "--others", "--exclude-standard", "-z"),
  ]);
  return {
    base,
    files: [...files].sort(),
    newerTargetCommits: Number(git(root, "rev-list", "--count", `HEAD..${target}`)),
  };
}

/** New or renamed package scripts leave every module alone; any other field may not. */
export function onlyScriptsChanged(before: string, after: string) {
  const rest = (source: string) => JSON.stringify({ ...JSON.parse(source), scripts: undefined });
  return rest(before) === rest(after);
}

/** What changed, and what else counts as changed by a rule. */
export function changesFor(root: string, target: string) {
  const { base, files, newerTargetCommits } = changesSinceTarget(root, target);
  const { added, consider } = applyRules(files);
  return { root, base, files, newerTargetCommits, added, consider };
}
export type Changes = ReturnType<typeof changesFor>;

/** The changed file that makes all of a suite run, if there is one. */
export function everythingCause(root: string, base: string, suite: TestSuite, files: string[]) {
  const packageFile = "package.json";
  if (files.includes(packageFile)) {
    const before = git(root, "show", `${base}:${packageFile}`);
    if (!onlyScriptsChanged(before, readFileSync(resolve(root, packageFile), "utf8")))
      return packageFile;
  }
  return everyTestCause(suite, files);
}
