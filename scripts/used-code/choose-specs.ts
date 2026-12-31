import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { everythingCause, type Changes } from "../affected-changes.ts";
import { brokenImports, filesUsedBy, wayToChange } from "../affected-programs.ts";
import { outsideElectron } from "../affected-test-rules.ts";
import { affectedSpecs } from "./affected-specs.ts";
import { changedUiText, specsWithText } from "./changed-text.ts";
import { loadRecording } from "./recording.ts";

/**
 * Nearly every change touches code that runs whenever Cake starts, and every spec calls that. It
 * says nothing about which spec can fail, so only functions that at most this part of the specs
 * call choose one. See "End-to-end tests" in docs/development/agent-verification.md.
 */
const largestShare = 0.5;

/** These run when shared code changed: whether Cake starts, opens its chats and answers. */
const basicSpecs = ["main-lifecycle", "startup-errors", "new-session", "session", "cake-chat"].map(
  (name) => `tests/electron/${name}.smoke.spec.ts`,
);

/** Specs that `playwright.config.ts` runs. The others only have tests with a config of their own. */
export const electronSpecs = (root: string) =>
  globSync("tests/electron/**/*.spec.ts", { cwd: root })
    // session-switching.performance.spec.ts also has an ordinary, untagged regression test.
    .filter(
      (path) =>
        ![
          "user-performance.spec.ts",
          "session-churn.performance.spec.ts",
          "screen-capture-native-mode.smoke.spec.ts",
        ].includes(basename(path)),
    )
    .sort();

const gitPaths = (root: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1024 ** 3 })
    .split("\0")
    .filter(Boolean);

/** The end-to-end specs that the changes can break, with the reason for each. */
export async function chooseSpecs(
  changes: Changes,
  options?: Parameters<typeof loadRecording>[2],
): Promise<{ chosen: Map<string, string>; total: number; because?: string | undefined }> {
  const { root, base, files } = changes;
  const specs = electronSpecs(root);
  const all = (because: string) => ({
    chosen: new Map(specs.map((spec) => [spec, because])),
    total: specs.length,
    because,
  });
  const cause = everythingCause(root, base, "electron", files);
  if (cause) return all(`${cause} changed`);
  const loaded = loadRecording(root, base, options);
  if ("problem" in loaded) return all(loaded.problem);
  const { recording } = loaded;

  const chosen = new Map<string, string>();
  const choose = (spec: string, reason: string) => {
    if (!chosen.has(spec)) chosen.set(spec, reason);
  };
  const used = await filesUsedBy(root, specs, { builds: false });
  if (!used) return all(brokenImports);
  const sinceRecording = gitPaths(
    root,
    ...["diff", "--name-only", "--no-renames", "-z", recording.commit, base, "--", "tests"],
  );
  const ownFiles = files.filter((path) => !path.startsWith("src/"));
  const known = new Set(ownFiles.filter((path) => outsideElectron(path)));
  for (const [spec, from] of used) {
    // What a spec imports from `src` only prepares and compares data. Some also bundle a page of
    // their own from `src`, which the recording does not see.
    const way = wayToChange(root, from.files, [
      ...ownFiles,
      ...files.filter((path) => path.startsWith("src/") && from.pages.has(path)),
    ]);
    if (way) choose(spec, way.length === 1 ? "changed" : `uses ${way.join(" → ")}, which changed`);
    if (!recording.specs.includes(spec)) choose(spec, "has no recording");
    else if (wayToChange(root, from.files, sinceRecording))
      choose(spec, "changed since the recording");
    for (const path of from.files.keys()) known.add(path);
  }

  const affected = affectedSpecs(root, base, files, recording);
  for (const path of affected.importedFiles) known.add(path);
  const unknown = ownFiles.find((path) => !known.has(path));
  if (unknown) return all(`${unknown} changed, and nothing says who uses it`);

  const existing = new Set(specs);
  let shared = false;
  for (const [spec, { share, text }] of affected.reasons) {
    if (share > largestShare) shared = true;
    else if (existing.has(spec)) choose(spec, text);
  }
  if (shared)
    for (const spec of basicSpecs)
      if (existing.has(spec)) choose(spec, "covers the basics, and shared code changed");

  const diff = execFileSync("git", ["diff", "--no-renames", "-U0", base, "--", "src"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
  });
  const sources = specs.map((path) => ({ path, source: readFileSync(join(root, path), "utf8") }));
  for (const { path, text } of specsWithText(changedUiText(diff), sources))
    choose(path, `contains the changed text "${text}"`);
  return { chosen, total: specs.length };
}
