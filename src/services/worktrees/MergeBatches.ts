import { Effect, FileSystem, Path, Ref } from "effect";
import type {
  MergePublication,
  WorktreeRecord,
} from "../../contracts/worktrees/managed-worktree-data";
import { Git } from "../git/Git";
import type { WorktreeStorageError } from "../storage/WorktreeStorage";
import type { BranchReplay, MergeCheckResult, PublishResult } from "./ManagedWorktrees";
import { WorktreeCommands } from "./WorktreeCommands";
import { outstandingStats } from "./worktree-branch-diff";
import { closedRecord, type makeWorktreeLanding } from "./WorktreeLanding";
import type { makeWorktreeLandingQueue } from "./WorktreeLandingQueue";
import type { WorktreeRepository } from "./WorktreeRepository";

const internalError = (message: string) => Effect.fail(new Error(message));
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const cwdOf = (record: WorktreeRecord) => record.checkoutPath ?? record.worktreePath;
const named = (files: ReadonlyArray<string>) =>
  `${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""}`;

/**
 * Git work of the merge queue. Branches are combined and checked in checkouts of their own; the
 * target checkout only ever fast-forwards to a commit that passed, and keeps the user's files.
 */
export const makeMergeBatches = Effect.fn("ManagedWorktrees.makeMergeBatches")(function* (
  repository: WorktreeRepository,
  recordsRef: Ref.Ref<ReadonlyArray<WorktreeRecord>>,
  mutateRecords: (
    change: (records: ReadonlyArray<WorktreeRecord>) => ReadonlyArray<WorktreeRecord>,
  ) => Effect.Effect<void, WorktreeStorageError>,
  publishRecord: (worktreePath: string) => Effect.Effect<void>,
  { withLandingCheckpoint }: Effect.Success<ReturnType<typeof makeWorktreeLanding>>,
  {
    acquireLanding,
    cancelLandingInternal,
  }: Effect.Success<ReturnType<typeof makeWorktreeLandingQueue>>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commands = yield* WorktreeCommands;
  const { git, gitMutation, gitOptional, isAncestor } = repository;
  /** Files that setup left untracked in a batch checkout, as patterns that `git clean` keeps. */
  const setupFiles = yield* Ref.make(new Map<string, ReadonlyArray<string>>());

  const find = Effect.fn("MergeBatches.find")(function* (worktreePath: string) {
    const record = (yield* Ref.get(recordsRef)).find((item) => item.worktreePath === worktreePath);
    return record ?? (yield* internalError(`Cake could not find the worktree ${worktreePath}`));
  });
  const commitOf = (cwd: string, ref: string) =>
    git(cwd, "rev-parse", "--verify", `${ref}^{commit}`).pipe(Effect.map((value) => value.trim()));
  const targetOf = Effect.fn("MergeBatches.targetOf")(function* (record: WorktreeRecord) {
    const root = yield* repository.repositoryRoot(record.projectPath);
    const branch = record.baseBranch;
    return { path: root, branch, commit: yield* commitOf(root, `refs/heads/${branch}`) };
  });
  const changedFiles = Effect.fn("MergeBatches.changedFiles")(function* (cwd: string) {
    const output = yield* git(
      cwd,
      "status",
      "--porcelain",
      "-z",
      "--no-renames",
      "--untracked-files=all",
    );
    return output
      .split("\0")
      .filter(Boolean)
      .map((entry) => ({ unstaged: entry[1] !== " ", file: entry.slice(3) }));
  });

  const changesBetween = Effect.fn("MergeBatches.changesBetween")(function* (
    cwd: string,
    from: string,
    to: string,
  ) {
    const fields = (yield* git(cwd, "diff-tree", "-r", "-z", "--no-renames", from, to)).split("\0");
    const changes = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const [, mode = "", , blob = "", status = ""] = (fields[index] ?? "").split(" ");
      changes.push({ mode, blob, status, file: fields[index + 1] ?? "" });
    }
    return changes;
  });

  /** Puts a batch checkout on a commit, without what an earlier check or branch left behind. */
  const checkOut = Effect.fn("MergeBatches.checkOut")(function* (cwd: string, commit: string) {
    let kept = (yield* Ref.get(setupFiles)).get(cwd);
    if (!kept) {
      const untracked = yield* git(cwd, "ls-files", "-z", "--others", "--exclude-standard");
      kept = untracked
        .split("\0")
        .filter(Boolean)
        .flatMap((file) => ["-e", `/${file.replace(/[\\*?[\]!# ]/g, "\\$&")}`]);
      const next = kept;
      yield* Ref.update(setupFiles, (files) => new Map(files).set(cwd, next));
    }
    if (yield* repository.rebaseInProgress(cwd)) yield* gitMutation(cwd, "rebase", "--abort");
    yield* gitMutation(cwd, "reset", "--hard", "--quiet");
    yield* gitMutation(cwd, "clean", "-ffdq", ...kept);
    yield* gitMutation(cwd, "checkout", "--quiet", "--detach", commit);
  });

  const replay = Effect.fn("MergeBatches.replay")(function* (
    batchPath: string,
    source: { readonly worktreePath: string; readonly commit: string },
    onto: string,
  ): Effect.fn.Return<BranchReplay, unknown> {
    const cwd = cwdOf(yield* find(batchPath));
    const record = yield* withLandingCheckpoint(yield* find(source.worktreePath));
    yield* checkOut(cwd, onto);
    // The user's Git preferences must not keep merge commits or move other branches.
    const result = yield* Effect.result(
      gitMutation(
        cwd,
        "-c",
        "rebase.rebaseMerges=false",
        "-c",
        "rebase.updateRefs=false",
        "-c",
        "rebase.autoStash=false",
        "rebase",
        "--onto",
        onto,
        record.landedSourceCommit ?? onto,
        source.commit,
      ),
    );
    if (result._tag === "Success") return { tip: yield* commitOf(cwd, "HEAD") };
    if (!(yield* repository.rebaseInProgress(cwd))) return yield* Effect.fail(result.failure);
    return { conflicts: yield* repository.unmergedFiles(cwd) };
  });

  const check = Effect.fn("MergeBatches.check")(function* (
    batchPath: string,
    commit: string,
    command: { readonly script: string; readonly timeoutSeconds: number },
  ): Effect.fn.Return<MergeCheckResult, unknown> {
    const record = yield* find(batchPath);
    yield* checkOut(cwdOf(record), commit);
    const result = yield* commands
      .run({
        label: "check",
        script: command.script,
        workingDirectory: record.worktreePath,
        logName: `merge-check-${commit.slice(0, 12)}`,
        timeout: `${command.timeoutSeconds} seconds`,
      })
      .pipe(Effect.result);
    if (result._tag === "Failure")
      return { passed: false, reason: result.failure.reason, message: result.failure.message };
    // Only the output of failed checks is worth keeping.
    yield* fileSystem.remove(result.success, { force: true }).pipe(Effect.ignore);
    return { passed: true };
  });

  const writeReceipts = Effect.fn("MergeBatches.writeReceipts")(function* (
    batchPath: string,
    { members }: MergePublication,
  ) {
    yield* mutateRecords((records) =>
      records.map((record) => {
        if (record.worktreePath === batchPath) return { ...record, mergeBatch: {} };
        const member = members.find((item) => item.worktreePath === record.worktreePath);
        if (!member) return record;
        return {
          ...closedRecord(record, "landed", {
            source: member.source,
            target: member.landed,
            stats: member.stats,
            automaticReceipt: {
              operationId: member.operationId,
              sessionId: member.sessionId,
              commit: member.source,
              resolutionAuthorized: true,
            },
          }),
          resolveAfterLanding: true,
        };
      }),
    );
    for (const { worktreePath } of members) yield* publishRecord(worktreePath);
  });
  const setPublishing = (batchPath: string, publishing: MergePublication | undefined) =>
    mutateRecords((records) =>
      records.map((record) =>
        record.worktreePath === batchPath
          ? { ...record, mergeBatch: publishing ? { publishing } : {} }
          : record,
      ),
    );

  /**
   * Undoes what an unfinished fast-forward wrote. Git writes the files, then the index, then moves
   * the branch. Only files with exactly the content of `commit` count as Git's. A file with other
   * content is the user's: it stays, and only its index entry goes back. The two-tree read-tree
   * leaves all other staged, changed and untracked files alone, or refuses.
   */
  const undoFastForward = Effect.fn("MergeBatches.undoFastForward")(
    function* (root: string, { from, commit }: MergePublication) {
      yield* adoptWrittenFiles(root, from, commit);
      const written = new Set((yield* changesBetween(root, from, commit)).map((item) => item.file));
      const edited = (yield* changedFiles(root)).flatMap((item) =>
        item.unstaged && written.has(item.file) ? [item.file] : [],
      );
      if (edited.length)
        yield* gitMutation(root, "--literal-pathspecs", "reset", "-q", "HEAD", "--", ...edited);
      yield* gitOptional(root, ["update-index", "-q", "--refresh"]);
      yield* gitMutation(root, "read-tree", "-m", "-u", commit, "HEAD");
    },
    Effect.catch((error) =>
      Effect.logWarning("Cake could not undo an unfinished merge in the target checkout", {
        message: messageOf(error),
      }),
    ),
  );
  /** Git refuses files it finds without an index entry for them, even the ones it wrote itself. */
  const adoptWrittenFiles = Effect.fn("MergeBatches.adoptWrittenFiles")(function* (
    root: string,
    from: string,
    commit: string,
  ) {
    const unstaged = new Set(
      (yield* changedFiles(root)).flatMap((item) => (item.unstaged ? [item.file] : [])),
    );
    for (const { file, status, mode, blob } of yield* changesBetween(root, from, commit)) {
      // An added file that Git ignores is missing from the status.
      if (!unstaged.has(file) && status !== "A") continue;
      if (status === "D") {
        if (!(yield* repository.exists(path.join(root, file))))
          yield* gitMutation(root, "update-index", "--force-remove", "--", file);
      } else if (mode.startsWith("100")) {
        const written = yield* gitOptional(root, ["hash-object", "--", file]);
        if (written._tag === "Some" && written.value === blob)
          yield* gitMutation(
            root,
            "update-index",
            "--add",
            "--cacheinfo",
            `${mode},${blob},${file}`,
          );
      }
    }
  });
  const fastForward = (root: string, commit: string) =>
    gitMutation(root, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", commit).pipe(
      // A failing post-merge hook does not undo the merge.
      Effect.catch((error) =>
        isAncestor(root, commit, "HEAD").pipe(
          Effect.flatMap((merged) => (merged ? Effect.void : Effect.fail(error))),
        ),
      ),
      Effect.result,
    );

  /** Same admission and locks as every other landing in the repository. */
  const admitted = <A>(
    record: WorktreeRecord,
    members: MergePublication["members"],
    effect: Effect.Effect<A, unknown>,
  ) => {
    const operationId = `merge-batch:${record.branch}`;
    return Effect.acquireUseRelease(
      acquireLanding(record, operationId, undefined, false),
      () =>
        Effect.gen(function* () {
          yield* acquireLanding(record, operationId);
          const records = yield* Ref.get(recordsRef);
          const targets = new Set([
            record.projectPath,
            ...records
              .filter((item) => members.some((member) => member.worktreePath === item.worktreePath))
              .map((item) => item.projectPath),
          ]);
          return yield* [...targets]
            .sort()
            .reduceRight(
              (inner, target) => repository.withWorktreeLock(target, inner),
              repository.withRepositoryLock(record.projectPath, effect),
            );
        }),
      () => cancelLandingInternal(record, operationId, false).pipe(Effect.asVoid),
    );
  };

  const publish = Effect.fn("MergeBatches.publish")(function* (
    batchPath: string,
    { from, commit, members }: MergePublication,
    authorize: Effect.Effect<boolean, unknown>,
  ): Effect.fn.Return<PublishResult, unknown> {
    const record = yield* find(batchPath);
    return yield* admitted(
      record,
      members,
      Effect.gen(function* (): Effect.fn.Return<PublishResult, unknown> {
        const target = yield* targetOf(record);
        if (target.commit !== from || !(yield* authorize)) return { outcome: "changed" };
        const publication = {
          from,
          commit,
          members: yield* Effect.forEach(members, (member) =>
            find(member.worktreePath).pipe(
              Effect.flatMap((source) => outstandingStats(source, member.source)),
              Effect.provideService(Git, repository.gitService),
              Effect.map((stats) => (stats ? { ...member, stats } : member)),
            ),
          ),
        };
        if (commit !== from) {
          const head = (yield* git(target.path, "rev-parse", "--abbrev-ref", "HEAD")).trim();
          if (head !== target.branch)
            return {
              outcome: "blocked",
              summary: `Waiting for ${target.branch}`,
              detail: `${target.path} is on ${head}. Switch it back to ${target.branch}, and the batch merges.`,
            };
          const local = new Set((yield* changedFiles(target.path)).map((item) => item.file));
          const files: string[] = [];
          for (const { file, status } of yield* changesBetween(target.path, from, commit))
            // Git does not list a file that it ignores, but merging would write over it.
            if (
              local.has(file) ||
              (status === "A" && (yield* repository.exists(path.join(target.path, file))))
            )
              files.push(file);
          if (files.length)
            return {
              outcome: "blocked",
              summary: `Waiting for ${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`,
              detail: `The batch changes files that are not committed in ${target.path}: ${named(files)}. Commit them or move them away, and the batch merges.`,
            };
        }
        return yield* Effect.gen(function* (): Effect.fn.Return<PublishResult, unknown> {
          if (commit !== from) {
            yield* setPublishing(batchPath, publication);
            const merged = yield* fastForward(target.path, commit);
            if (merged._tag === "Failure") {
              yield* undoFastForward(target.path, publication);
              yield* setPublishing(batchPath, undefined);
              return {
                outcome: "blocked",
                summary: "Waiting for the main checkout",
                detail: `Git could not merge into ${target.path}: ${messageOf(merged.failure)}`,
              };
            }
          }
          yield* writeReceipts(batchPath, publication);
          return { outcome: "landed" };
        }).pipe(Effect.uninterruptible);
      }),
    );
  });

  const recover = Effect.fn("MergeBatches.recover")(function* (
    batchPath: string,
    authorize: Effect.Effect<boolean, unknown>,
  ) {
    const record = yield* find(batchPath);
    const publication = record.mergeBatch?.publishing;
    if (!publication) return;
    yield* admitted(
      record,
      publication.members,
      Effect.gen(function* () {
        const { from, commit } = publication;
        const target = yield* targetOf(record);
        const onBranch =
          (yield* git(target.path, "rev-parse", "--abbrev-ref", "HEAD")).trim() === target.branch;
        let landed = yield* isAncestor(target.path, commit, target.commit);
        if (!landed && onBranch && target.commit === from && (yield* authorize)) {
          yield* adoptWrittenFiles(target.path, from, commit);
          landed = (yield* fastForward(target.path, commit))._tag === "Success";
        }
        if (landed) return yield* writeReceipts(batchPath, publication);
        yield* undoFastForward(target.path, publication);
        yield* setPublishing(batchPath, undefined);
      }).pipe(Effect.uninterruptible),
    );
  });

  return {
    batchTarget: (worktreePath: string) => find(worktreePath).pipe(Effect.flatMap(targetOf)),
    replayInBatch: replay,
    checkBatch: check,
    publishBatch: publish,
    recoverBatch: recover,
    forget: (batchPath: string) =>
      Ref.update(setupFiles, (files) => {
        const next = new Map(files);
        next.delete(batchPath);
        return next;
      }).pipe(
        Effect.andThen(
          mutateRecords((records) => records.filter((item) => item.worktreePath !== batchPath)),
        ),
      ),
  };
});
