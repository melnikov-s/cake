import { Effect, Path } from "effect";
import type { CheckoutRetentionKind } from "../../contracts/worktrees/managed-worktree-cleanup-data";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type { WorktreeRepository } from "./WorktreeRepository";

export const retainCheckout = (retentionKind: CheckoutRetentionKind, message: string) =>
  new ManagedWorktreeError({
    operation: "ManagedWorktrees.cleanupResolved",
    retentionKind,
    message,
  });

/** Read-only proof for retirement. In particular, never turn patch matches or a reflog
 * merge-base into a new landing exemption. Legacy divergence can retire the directory only. */
export const makeWorktreeRetirement = Effect.fn("ManagedWorktrees.makeRetirement")(function* (
  repository: WorktreeRepository,
) {
  const { git, exists, isAncestor, revListCount } = repository;
  const path = yield* Path.Path;
  const checkOperation = Effect.fn("ManagedWorktrees.checkRetirementOperation")(function* (
    cwd: string,
  ) {
    const markers = [
      "rebase-merge",
      "rebase-apply",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "sequencer",
      "BISECT_START",
      "index.lock",
    ];
    const gitPaths = (yield* git(
      cwd,
      "rev-parse",
      ...markers.flatMap((marker) => ["--git-path", marker]),
    ))
      .trimEnd()
      .split("\n");
    if (gitPaths.length !== markers.length || gitPaths.some((gitPath) => !gitPath))
      return yield* retainCheckout(
        "retryable",
        `Cake could not verify Git operation state in ${cwd}.`,
      );
    for (const [index, gitPath] of gitPaths.entries()) {
      if (yield* exists(path.resolve(cwd, gitPath)))
        return yield* retainCheckout(
          "protected",
          `Finish the Git operation in ${cwd} before retrying cleanup (${markers[index]}).`,
        );
    }
  });
  const head = Effect.fn("ManagedWorktrees.retirementHead")(function* (
    cwd: string,
    branch: string,
    role: "source" | "target",
  ) {
    if (
      (yield* git(cwd, "rev-parse", "--symbolic-full-name", "HEAD")).trim() !==
      `refs/heads/${branch}`
    )
      return yield* retainCheckout(
        "protected",
        `Switch the ${role} checkout back to ${branch} before retrying cleanup.`,
      );
    return (yield* git(cwd, "rev-parse", "--verify", "HEAD")).trim();
  });
  const inspect = Effect.fn("ManagedWorktrees.inspectRetirement")(function* (
    record: WorktreeRecord,
  ) {
    const cwd = record.checkoutPath ?? record.worktreePath;
    if (!(yield* exists(cwd))) {
      if (record.retiringSourceCommit) return { keepBranch: true };
      return yield* retainCheckout(
        "ambiguous",
        "The checkout is missing without a recorded removal attempt. Locate or restore it before retrying cleanup.",
      );
    }
    yield* checkOperation(cwd);
    const source = yield* head(cwd, record.branch, "source");
    const status = yield* git(
      cwd,
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignored=matching",
      "--ignore-submodules=none",
    );
    if (status.trim()) {
      const ignoredOnly = status
        .trimEnd()
        .split("\n")
        .every((line) => line.startsWith("!! "));
      return yield* retainCheckout(
        "protected",
        ignoredOnly
          ? "The checkout contains ignored files. Review them with git status --ignored before retrying cleanup."
          : "The checkout has unlanded work (local changes or untracked files). Commit or move it before retrying cleanup.",
      );
    }
    if (record.state !== "landed") {
      // Pull-request worktrees can retire without a Cake landing. Preserve any
      // source history not proven to be in the frozen creation base.
      return {
        source,
        keepBranch: !record.baseCommit || !(yield* isAncestor(cwd, source, record.baseCommit)),
      };
    }
    if (record.pendingStrategy || record.pendingAutomaticLanding)
      return yield* retainCheckout(
        "protected",
        "Finish or cancel the pending landing before retrying cleanup.",
      );
    const targetPath = record.parentWorktreePath ?? record.projectPath;
    if (!(yield* exists(targetPath)))
      return yield* retainCheckout(
        "retryable",
        `The landing target ${targetPath} is unavailable. Restore it before retrying cleanup.`,
      );
    yield* checkOperation(targetPath);
    const target = yield* head(targetPath, record.baseBranch, "target");
    const checkpoint = record.landedSourceCommit;
    const targetCheckpoint = record.landedTargetCommit ?? record.automaticLandingReceipt?.commit;
    if (targetCheckpoint && !(yield* isAncestor(cwd, targetCheckpoint, target)))
      return yield* retainCheckout(
        "protected",
        "The target no longer contains the confirmed landing. Verify the target history before retrying cleanup.",
      );
    if (checkpoint && (yield* revListCount(cwd, source, `^${target}`, `^${checkpoint}`)) > 0)
      return yield* retainCheckout(
        "protected",
        "The worktree has unlanded work (commits beyond its landing checkpoint). Land it before retrying cleanup.",
      );
    if (yield* isAncestor(cwd, source, target)) return { source, target, keepBranch: false };
    if (targetCheckpoint && checkpoint) return { source, target, keepBranch: false };

    // Old records may have survived a replay or squash without a durable target receipt.
    // Require exact net tracked content as well as plausible history. git cherry alone
    // ignores whitespace, and can match changes the target has since reverted.
    const ambiguous = () =>
      retainCheckout(
        "ambiguous",
        "Cake cannot verify this legacy landing on its current target. Restore the session and verify or land its source before retrying cleanup.",
      );
    if (!checkpoint) {
      if ((yield* revListCount(cwd, "--merges", `${target}..${source}`)) > 0)
        return yield* ambiguous();
      const matches = (yield* git(cwd, "cherry", target, source))
        .trim()
        .split("\n")
        .filter(Boolean);
      if (
        !matches.length ||
        matches.length !== (yield* revListCount(cwd, `${target}..${source}`)) ||
        !matches.every((line) => line.startsWith("- "))
      )
        return yield* ambiguous();
    }
    if (checkpoint && checkpoint !== source) return yield* ambiguous();
    const base = yield* Effect.result(git(cwd, "merge-base", "--all", target, source));
    if (base._tag === "Failure" || !base.success.trim() || base.success.trim().includes("\n"))
      return yield* ambiguous();
    const changedPaths = (left: string, right: string) =>
      git(
        cwd,
        "diff",
        "--no-relative",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
        "--no-renames",
        "--name-only",
        "-z",
        left,
        right,
        "--",
      ).pipe(Effect.map((output) => output.split("\0").filter(Boolean)));
    const sourcePaths = yield* changedPaths(base.success.trim(), source);
    const differingPaths = new Set(yield* changedPaths(source, target));
    // No checkout, replay, merge driver, or temporary Git objects: compare the
    // exact contents and modes of every path the source changed from the fork.
    if (!sourcePaths.length || sourcePaths.some((file) => differingPaths.has(file)))
      return yield* ambiguous();
    return { source, target, keepBranch: true };
  });
  return inspect;
});
