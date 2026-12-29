import { createHash } from "node:crypto";
import { Effect } from "effect";
import { Git } from "../../services/git/Git";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { inferBase } from "./worktreeChangesBase";
import { outstandingRange } from "../../services/worktrees/worktree-branch-diff";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { parseNumstat } from "../../services/git/git-numstat";
import { semanticOutline } from "../../services/git/semantic-outline";
import type {
  BranchReviewComparison,
  BranchReviewRange,
  SemanticReviewFile,
  SemanticReviewSnapshot,
} from "../../contracts/reviews/semantic-review";

function reviewRevision(inputs: readonly unknown[]): string {
  return "v1:" + createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

const error = (message: string) =>
  new ManagedWorktreeError({ operation: "semanticReview", message });

/** Check the immutable comparison without reading worktree changes, blobs or review history. */
export const resolveBranchComparison = Effect.fn("SemanticReview.resolveBranchComparison")(
  function* (input: { workspacePath: string; base?: string | undefined }) {
    const { workspacePath } = input;
    if (!(yield* (yield* ProjectAccess).isAllowed(workspacePath)))
      return yield* error("Project path was not selected by the user");
    const records = yield* (yield* ManagedWorktrees).records();
    const normalized = workspacePath.replace(/\/+$/, "");
    const record = records.find(
      (entry) =>
        entry.worktreePath.replace(/\/+$/, "") === normalized &&
        ((entry.state ?? "active") === "active" || entry.state === "landed"),
    );
    const git = yield* Git;
    const run = (args: readonly string[]) => git.run(workspacePath, args);
    const branch = (yield* run(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    const base = record
      ? { name: record.baseBranch, ref: `refs/heads/${record.baseBranch}` }
      : (yield* inferBase(run, { branch, requested: input.base })).base;
    if (!base) return yield* error("No comparison base for this branch.");

    // Pin both commits before loading the patch.
    let range = yield* outstandingRange(
      workspacePath,
      "HEAD",
      base.ref,
      record?.landedSourceCommit,
      record?.combinedCommits,
    );
    // Without new work, a squash merge still leaves its commits to review.
    if (range.base === range.tip)
      range = yield* outstandingRange(
        workspacePath,
        "HEAD",
        base.ref,
        undefined,
        record?.combinedCommits,
      );
    const { base: mergeBase, tip } = range;
    return {
      branch,
      revision: reviewRevision([workspacePath, base.name, [{ base: mergeBase, tip }]]),
      range: { workspacePath, baseName: base.name, base: mergeBase, tip },
    } satisfies BranchReviewComparison;
  },
  Effect.mapError((cause) =>
    cause instanceof ManagedWorktreeError ? cause : error(cause.message),
  ),
);

/** Inspect immutable commits only. Restrict paths to the selected project, including subdirectory projects. */
export const inspect = Effect.fn("SemanticReview.inspect")(function* (input: BranchReviewRange) {
  const { workspacePath, baseName, base, tip } = input;
  if (!(yield* (yield* ProjectAccess).isAllowed(workspacePath)))
    return yield* error("Project path was not selected by the user");
  const git = yield* Git;
  const run = (args: string[]) =>
    git.run(workspacePath, args).pipe(Effect.mapError((e) => error(e.message)));
  const range = [base, tip];
  const commits = `${base}..${tip}`;
  const diff = [
    "--literal-pathspecs",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--relative",
  ];
  const raw = yield* run([...diff, "--raw", "--numstat", "-z", "--no-abbrev", ...range, "--", "."]);
  const rows = raw.split("\0");
  const statuses = new Map<string, string[]>();
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.startsWith(":")) statuses.set(rows[i + 1]!, rows[i++]!.slice(1).split(" "));
  }
  const stats = parseNumstat(raw);
  let budget = 2_000_000;
  const files = yield* Effect.forEach(
    stats,
    Effect.fnUntraced(function* (file) {
      const meta = statuses.get(file.path)!;
      const status = meta[4] === "A" ? "A" : meta[4] === "D" ? "D" : "M";
      const rationale = (yield* run([
        "--literal-pathspecs",
        "log",
        "-1",
        "--format=%s",
        commits,
        "--",
        file.path,
      ])).trim();
      const empty = { ...file, rationale, status, symbols: [], diff: "" } as const;
      if (file.additions === null)
        return { ...empty, note: "Binary file. No text diff available." };
      if (meta[0] === "160000" || meta[1] === "160000")
        return {
          ...empty,
          note: "Submodule revision changed.",
          diff: yield* run([...diff, ...range, "--", file.path]),
        };
      const blobs = meta.slice(2, 4);
      const sizes = yield* Effect.forEach(blobs, (oid) =>
        /^0+$/.test(oid)
          ? Effect.succeed(0)
          : run(["cat-file", "-s", oid]).pipe(Effect.map(Number)),
      );
      const cost = sizes.reduce((a, b) => a + b, 0);
      if (cost > 200_000 || cost > budget)
        return { ...empty, note: "File exceeds the inline review size limit." };
      budget -= cost;
      const [before = "", after = ""] = yield* Effect.forEach(blobs, (oid) =>
        /^0+$/.test(oid) ? Effect.succeed("") : run(["cat-file", "blob", oid]),
      );
      return {
        ...empty,
        ...semanticOutline(file.path, before, after),
        diff: yield* run([...diff, ...range, "--", file.path]),
      } satisfies SemanticReviewFile;
    }),
  );
  const subjects = [
    ...new Set(
      (yield* run(["log", "-20", "--format=%s", commits, "--", "."]))
        .trim()
        .split("\n")
        .filter(Boolean),
    ),
  ];
  const revision = reviewRevision([workspacePath, baseName, [{ base, tip }]]);
  return { revision, base, tip, subjects, files } satisfies SemanticReviewSnapshot;
});
