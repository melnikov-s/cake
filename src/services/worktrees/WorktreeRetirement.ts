import { Effect, FileSystem, Path } from "effect";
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

/** Folders that tools write and can write again from the branch. An ignored file that is not listed
 * keeps the checkout, because it may exist nowhere else. */
const generatedAtRoot = new Set([
  ".visual-captures",
  ".performance-captures",
  ".vitest-cache",
  ".pytest_cache",
  "test-results",
  "native/dictation/.build",
]);
const generatedAnywhere = new Set(["node_modules", "__pycache__"]);
/** Build output, in the root or in a package of a monorepo. Elsewhere it could be anything. */
const packageOutput = new Set(["dist", "out"]);
/** Relay records of the r-state-tree Vite plugin, and the file it writes before renaming it to one.
 * A dev server that is killed leaves them. They hold credentials for a relay that no longer runs. */
const inspectorRecord =
  /^\.r-state-tree-(?:browser-)?inspector\.json(?:\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.tmp)?$/;
const namedPaths = 5;

/** `git status --porcelain -z`. A rename or copy has its old path in a field of its own. */
function statusEntries(output: string) {
  const fields = output.split("\0").filter(Boolean);
  const entries: { readonly ignored: boolean; readonly path: string }[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] ?? "";
    const code = field.slice(0, 2);
    entries.push({ ignored: code === "!!", path: field.slice(3) });
    if (/[RC]/.test(code)) index++;
  }
  return entries;
}

const nameSome = (paths: readonly string[]) =>
  paths.length > namedPaths
    ? `${paths.slice(0, namedPaths).join(", ")} and ${paths.length - namedPaths} more`
    : paths.join(", ");

/** Read-only checks before Cake deletes a checkout. They fail if it holds anything that its branch
 * does not. Whether the work is merged decides only if the branch may go too. */
export const makeWorktreeRetirement = Effect.fn("ManagedWorktrees.makeRetirement")(function* (
  repository: WorktreeRepository,
) {
  const { git, gitOptional, exists, isAncestor, revListCount } = repository;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const isGeneratedName = Effect.fn("ManagedWorktrees.isGeneratedName")(function* (
    cwd: string,
    item: string,
  ) {
    const name = path.basename(item);
    if (generatedAtRoot.has(item) || generatedAnywhere.has(name)) return true;
    return (
      packageOutput.has(name) &&
      (name === item || (yield* exists(path.join(cwd, path.dirname(item), "package.json"))))
    );
  });
  /** An inspector record, or a folder that Git ignores as a whole or a symlink in its place. Git
   * reports a folder with a trailing slash, and lists the files instead when it also tracks some. */
  const isGenerated = Effect.fn("ManagedWorktrees.isGeneratedItem")(function* (
    cwd: string,
    item: string,
  ) {
    if (inspectorRecord.test(item)) return true;
    if (item.endsWith("/")) return yield* isGeneratedName(cwd, item.slice(0, -1));
    return (
      (yield* isGeneratedName(cwd, item)) &&
      (yield* Effect.result(fileSystem.readLink(path.join(cwd, item))))._tag === "Success"
    );
  });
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
  /** The commit of the target branch that has all of this work, if Cake can prove that. */
  const mergedInto = Effect.fn("ManagedWorktrees.mergedInto")(function* (
    record: WorktreeRecord,
    cwd: string,
    source: string,
  ) {
    if (record.parentWorktreePath && !(yield* exists(record.parentWorktreePath))) return undefined;
    const found = yield* gitOptional(cwd, [
      "rev-parse",
      "--verify",
      `refs/heads/${record.baseBranch}`,
    ]);
    const target = found._tag === "Some" ? found.value : "";
    if (!target) return undefined;
    if (yield* isAncestor(cwd, source, target)) return target;
    // A squash or a replay lands other commits than those of the branch.
    const landed = record.landedTargetCommit ?? record.automaticLandingReceipt?.commit;
    const checkpoint = record.landedSourceCommit;
    return record.state === "landed" &&
      landed &&
      checkpoint &&
      (yield* isAncestor(cwd, landed, target)) &&
      (yield* revListCount(cwd, source, `^${target}`, `^${checkpoint}`)) === 0
      ? target
      : undefined;
  });
  const inspect = Effect.fn("ManagedWorktrees.inspectRetirement")(function* (
    record: WorktreeRecord,
  ) {
    const cwd = record.checkoutPath ?? record.worktreePath;
    // Removal was interrupted after the folder was gone.
    if (record.retiringSourceCommit && !(yield* exists(cwd)))
      return { source: record.retiringSourceCommit, removed: true, target: undefined };
    yield* checkOperation(cwd);
    if (
      (yield* git(cwd, "rev-parse", "--symbolic-full-name", "HEAD")).trim() !==
      `refs/heads/${record.branch}`
    )
      return yield* retainCheckout(
        "protected",
        `The checkout is not on its branch. Switch it back to ${record.branch} before retrying cleanup.`,
      );
    const source = (yield* git(cwd, "rev-parse", "--verify", "HEAD")).trim();
    const entries = statusEntries(
      yield* git(
        cwd,
        "status",
        "--porcelain",
        "-z",
        "--untracked-files=all",
        "--ignored=matching",
        "--ignore-submodules=none",
      ),
    );
    const uncommitted = entries.filter((entry) => !entry.ignored).map((entry) => entry.path);
    if (uncommitted.length)
      return yield* retainCheckout(
        "protected",
        `The checkout has uncommitted changes or untracked files: ${nameSome(uncommitted)}. Commit or move them before retrying cleanup.`,
      );
    const kept: string[] = [];
    for (const { path: item } of entries) if (!(yield* isGenerated(cwd, item))) kept.push(item);
    if (kept.length)
      return yield* retainCheckout(
        "protected",
        `The checkout has ignored files that Cake does not delete: ${nameSome(kept)}. Move or delete them before retrying cleanup.`,
      );
    const target = yield* mergedInto(record, cwd, source).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    return { source, removed: false, target };
  });
  return inspect;
});
