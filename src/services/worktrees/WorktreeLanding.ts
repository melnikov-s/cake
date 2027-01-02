import type { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { Effect, Ref } from "effect";
import type {
  MergePublication,
  WorktreeRecord,
} from "../../contracts/worktrees/managed-worktree-data";
import { Git } from "../git/Git";
import type { WorktreeLandRequest } from "../../contracts/worktrees/worktree-contract";
import type { WorktreeStorageError } from "../storage/WorktreeStorage";
import type { LandingPermission, ManagedWorktrees } from "./ManagedWorktrees";
import {
  hasOwnChanges,
  matchesMerge,
  mergeCommitsIn,
  MergeCommitChangesError,
} from "./merge-commit-changes";
import { internalError } from "./WorktreeRefused";
import type { WorktreeRepository } from "./WorktreeRepository";
import { outstandingStats } from "./worktree-branch-diff";

interface SquashProposal {
  readonly message: string;
  readonly head: string;
  readonly targetHead: string;
}

const resolveNormalized = (path: string) => path.replace(/\/+$/, "");
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

interface LandedWork {
  readonly source: string;
  readonly target: string;
  readonly stats?: WorktreeRecord["landedStats"];
  readonly automaticReceipt?: WorktreeRecord["automaticLandingReceipt"];
}
export type CloseRecord = (
  state: "landed" | "resolved" | "discarded" | "missing",
  landing?: LandedWork,
) => void;

/** What a record says once its work landed or its checkout is gone. */
export function closedRecord(
  current: WorktreeRecord,
  ...[state, landing]: Parameters<CloseRecord>
): WorktreeRecord {
  if (state === "missing" && current.retiringSourceCommit) return current;
  const retainPreviousState =
    (state === "resolved" && (current.state === "landed" || current.state === "discarded")) ||
    (state === "missing" && current.state === "landed");
  const closed = {
    ...current,
    state,
    resolvedFrom: retainPreviousState ? current.state : undefined,
  } satisfies WorktreeRecord;
  if (landing) {
    closed.landedSourceCommit = landing.source;
    closed.landedTargetCommit = landing.target;
    if (landing.stats) closed.landedStats = landing.stats;
  }
  Reflect.deleteProperty(closed, "retiringSourceCommit");
  Reflect.deleteProperty(closed, "pendingStrategy");
  Reflect.deleteProperty(closed, "pendingAutomaticLanding");
  Reflect.deleteProperty(closed, "pendingLandingOperationId");
  if (state === "landed") {
    Reflect.deleteProperty(closed, "pendingLandedSourceCommit");
    Reflect.deleteProperty(closed, "automaticLandingReceipt");
    if (landing?.automaticReceipt) {
      closed.automaticLandingReceipt = landing.automaticReceipt;
      // A prior manual attempt's intent isn't authorized for this automatic success.
      Reflect.deleteProperty(closed, "resolveAfterLanding");
    }
  }
  return closed;
}

/** What a record says once a merge batch landed its work. */
export const mergedRecord = (
  current: WorktreeRecord,
  member: MergePublication["members"][number],
): WorktreeRecord => ({
  ...closedRecord(current, "landed", {
    source: member.source,
    target: member.landed,
    ...(member.stats ? { stats: member.stats } : null),
    automaticReceipt: {
      operationId: member.operationId,
      sessionId: member.sessionId,
      commit: member.source,
      ...(member.staysOpen
        ? { staysOpen: true as const }
        : { resolutionAuthorized: true as const }),
    },
  }),
  ...(member.staysOpen ? null : { resolveAfterLanding: true }),
});

/** Landing execution and pause/proposal state; called under the catalog owner's locks. */
export const makeWorktreeLanding = Effect.fn("ManagedWorktrees.makeLanding")(function* (
  repository: WorktreeRepository,
  recordsRef: Ref.Ref<ReadonlyArray<WorktreeRecord>>,
  updateRecord: (
    record: WorktreeRecord,
    change: (record: WorktreeRecord) => WorktreeRecord,
  ) => Effect.Effect<void, WorktreeStorageError>,
  closeRecord: (
    record: WorktreeRecord,
    ...change: Parameters<CloseRecord>
  ) => Effect.Effect<void, WorktreeStorageError>,
) {
  const {
    git,
    gitMutation,
    gitOptional,
    exists,
    revParseExists,
    revListCount,
    dirtyFileCount,
    isAncestor,
    rebaseInProgress,
    unmergedFiles,
  } = repository;
  const squashProposals = yield* Ref.make(new Map<string, SquashProposal>());
  const awaitingSquashProposals = yield* Ref.make(new Set<string>());
  // Pre-checkpoint preserve landings can be recovered from target history, not patch IDs.
  // If that history has expired (or was squashed), retain the conservative target comparison.
  const withLandingCheckpoint = Effect.fn("ManagedWorktrees.withLandingCheckpoint")(function* (
    record: WorktreeRecord,
  ) {
    if (record.state !== "landed") return record;
    const pending = record.pendingLandedSourceCommit;
    if (pending && !(yield* rebaseInProgress(record.worktreePath))) {
      const completed = yield* isAncestor(record.worktreePath, pending, "HEAD");
      yield* updateRecord(record, (current) => {
        if (current.pendingLandedSourceCommit !== pending) return current;
        const next = { ...current };
        if (completed) next.landedSourceCommit = pending;
        Reflect.deleteProperty(next, "pendingLandedSourceCommit");
        return next;
      });
      record =
        (yield* Ref.get(recordsRef)).find(
          (current) => current.worktreePath === record.worktreePath,
        ) ?? record;
    }
    if (record.landedSourceCommit) return record;
    const history = yield* gitOptional(record.worktreePath, [
      "reflog",
      "show",
      "--format=%H",
      record.baseBranch,
    ]);
    // The ordinary fork point is not evidence of a landing. Persisting it would
    // misclassify replayed legacy history as new work on every later cleanup.
    const fork = yield* gitOptional(record.worktreePath, ["merge-base", "HEAD", record.baseBranch]);
    let checkpoint: string | undefined;
    if (history._tag === "Some") {
      for (const tip of new Set(history.value.split("\n").filter(Boolean))) {
        const common = yield* gitOptional(record.worktreePath, ["merge-base", "HEAD", tip]);
        if (
          common._tag !== "Some" ||
          !common.value ||
          (fork._tag === "Some" && common.value === fork.value)
        )
          continue;
        if (!checkpoint || (yield* isAncestor(record.worktreePath, checkpoint, common.value)))
          checkpoint = common.value;
      }
    }
    if (!checkpoint) return record;
    const recovered = checkpoint;
    yield* updateRecord(record, (current) =>
      current.landedSourceCommit ? current : { ...current, landedSourceCommit: recovered },
    );
    return (
      (yield* Ref.get(recordsRef)).find(
        (current) => current.worktreePath === record.worktreePath,
      ) ?? record
    );
  });
  const newCommitCount = Effect.fn("ManagedWorktrees.newCommitCount")(function* (
    record: WorktreeRecord,
    source = "HEAD",
  ) {
    // Exclude both acknowledged source history and work already present on the target.
    return yield* revListCount(
      record.worktreePath,
      ...(record.landedSourceCommit
        ? [source, `^${record.landedSourceCommit}`, `^${record.baseBranch}`]
        : [`${record.baseBranch}..${source}`]),
    );
  });

  const rememberPendingLanding = Effect.fn("ManagedWorktrees.rememberPendingLanding")(function* (
    record: WorktreeRecord,
    strategy: WorktreeLandRequest["strategy"],
  ) {
    if (record.pendingStrategy !== strategy)
      yield* updateRecord(record, (current) => ({ ...current, pendingStrategy: strategy }));
  });
  const dryRunConflicts = Effect.fn("ManagedWorktrees.dryRunConflicts")(function* (
    root: string,
    baseBranch: string,
    branch: string,
  ) {
    const result = yield* Effect.result(
      gitMutation(root, "merge-tree", "--write-tree", "--name-only", baseBranch, branch),
    );
    if (result._tag === "Success") return [];
    const cause = result.failure;
    const stdout = cause instanceof Error && "stdout" in cause ? String(cause.stdout) : "";
    if (!stdout) return null;
    return stdout
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter(Boolean);
  });
  const statsBeforeMerge = (record: WorktreeRecord, source: string) =>
    outstandingStats(record, source).pipe(Effect.provideService(Git, repository.gitService));
  /** Replays the branch, or fails and leaves it as it was if that would lose changes. */
  const rebaseOntoTarget = Effect.fn("ManagedWorktrees.rebaseOntoTarget")(function* (
    record: WorktreeRecord,
    target = record.baseBranch,
  ) {
    const current =
      (yield* Ref.get(recordsRef)).find((entry) => entry.worktreePath === record.worktreePath) ??
      record;
    const cwd = record.worktreePath;
    const targetHead = (yield* git(cwd, "rev-parse", target)).trim();
    const source = (yield* git(cwd, "rev-parse", "HEAD")).trim();
    const range = { source, base: current.landedSourceCommit ?? targetHead, onto: targetHead };
    const merges = yield* mergeCommitsIn(repository, cwd, range);
    const result = yield* Effect.result(
      gitMutation(
        cwd,
        "rebase",
        ...(current.landedSourceCommit
          ? ["--onto", targetHead, current.landedSourceCommit]
          : [targetHead]),
      ),
    );
    const resolving = result._tag === "Failure" && (yield* rebaseInProgress(cwd));
    if (merges.length && result._tag === "Success") {
      const tip = (yield* git(cwd, "rev-parse", "HEAD")).trim();
      if (!(yield* matchesMerge(repository, cwd, range, tip))) {
        // Someone may have committed meanwhile. Resetting would drop that commit.
        if ((yield* git(cwd, "rev-parse", "HEAD")).trim() !== tip)
          return yield* internalError(
            `The branch changed while Cake replayed it. Before that it was at ${source}.`,
          );
        yield* gitMutation(cwd, "reset", "--keep", source);
        return yield* new MergeCommitChangesError({ merges, target: record.baseBranch });
      }
    }
    // Whoever resolves these conflicts would not see what the replay drops.
    if (resolving)
      for (const merge of merges)
        if (yield* hasOwnChanges(repository, cwd, merge)) {
          yield* gitMutation(cwd, "rebase", "--abort");
          return yield* new MergeCommitChangesError({ merges, target: record.baseBranch });
        }
    if (current.landedSourceCommit && (result._tag === "Success" || resolving))
      yield* updateRecord(current, (entry) => {
        const next = { ...entry };
        if (resolving) next.pendingLandedSourceCommit = targetHead;
        else {
          next.landedSourceCommit = targetHead;
          Reflect.deleteProperty(next, "pendingLandedSourceCommit");
        }
        return next;
      });
    if (result._tag === "Success") return null;
    if (resolving) return yield* unmergedFiles(cwd);
    return yield* internalError(
      `Cake could not replay the worktree commits onto the target branch: ${messageOf(result.failure)}`,
    );
  }, Effect.uninterruptible);
  const hasFreshProposal = Effect.fn("ManagedWorktrees.hasFreshProposal")(function* (
    record: WorktreeRecord,
  ) {
    const proposal = (yield* Ref.get(squashProposals)).get(resolveNormalized(record.worktreePath));
    if (!proposal) return false;
    const head = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
    if (proposal.head !== head) return false;
    const targetHead = (yield* git(
      record.parentWorktreePath ?? record.projectPath,
      "rev-parse",
      "HEAD",
    )).trim();
    return proposal.targetHead === targetHead;
  });
  const consumeProposal = Effect.fn("ManagedWorktrees.consumeProposal")(function* (
    record: WorktreeRecord,
    targetPath: string,
  ) {
    const normalized = resolveNormalized(record.worktreePath);
    const proposal = yield* Ref.modify(squashProposals, (proposals) => {
      const current = proposals.get(normalized);
      const next = new Map(proposals);
      next.delete(normalized);
      return [current, next] as const;
    });
    if (!proposal) return undefined;
    const head = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
    const targetHead = (yield* git(targetPath, "rev-parse", "HEAD")).trim();
    return proposal.head === head && proposal.targetHead === targetHead
      ? proposal.message
      : undefined;
  });
  const squashMerge = Effect.fn("ManagedWorktrees.squashMerge")(function* (
    record: WorktreeRecord,
    message: string,
  ) {
    const targetPath = record.parentWorktreePath ?? record.projectPath;
    const sourceCommit = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
    const stats = yield* statsBeforeMerge(record, sourceCommit);
    return yield* Effect.gen(function* () {
      yield* gitMutation(targetPath, "merge", "--squash", sourceCommit)
        .pipe(Effect.andThen(gitMutation(targetPath, "commit", "-m", message)))
        .pipe(
          Effect.tapCause(() => gitMutation(targetPath, "reset", "--merge").pipe(Effect.ignore)),
        );
      const commit = (yield* git(targetPath, "rev-parse", "HEAD")).trim();
      yield* closeRecord(record, "landed", { source: sourceCommit, target: commit, stats });
      return commit;
    }).pipe(Effect.uninterruptible);
  });
  const landSquash = Effect.fn("ManagedWorktrees.landSquash")(function* (
    record: WorktreeRecord,
    message: string | undefined,
    prepareOnly: boolean,
    whilePermitted: LandingPermission,
  ) {
    const normalized = resolveNormalized(record.worktreePath);
    const targetPath = record.parentWorktreePath ?? record.projectPath;
    if (message) {
      const head = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
      const targetHead = (yield* git(targetPath, "rev-parse", "HEAD")).trim();
      yield* Ref.update(squashProposals, (proposals) =>
        new Map(proposals).set(normalized, { message, head, targetHead }),
      );
    }
    const conflicts = yield* dryRunConflicts(targetPath, record.baseBranch, record.branch);
    if (conflicts === null || conflicts.length > 0) {
      yield* gitMutation(
        record.worktreePath,
        "merge",
        "--no-ff",
        "--no-edit",
        record.baseBranch,
      ).pipe(Effect.ignore);
      if (yield* revParseExists(record.worktreePath, "MERGE_HEAD")) {
        yield* Ref.update(awaitingSquashProposals, (items) => new Set(items).add(normalized));
        return {
          outcome: "resolving" as const,
          files: conflicts ?? (yield* unmergedFiles(record.worktreePath)),
        };
      }
    }
    if (prepareOnly && (yield* hasFreshProposal(record))) return { outcome: "ready" as const };
    const requested = prepareOnly ? undefined : yield* consumeProposal(record, targetPath);
    if (!requested) {
      yield* Ref.update(awaitingSquashProposals, (items) => new Set(items).add(normalized));
      return { outcome: "proposal" as const };
    }
    return {
      outcome: "landed" as const,
      commit: yield* whilePermitted(squashMerge(record, requested)),
    };
  });
  const resolvingOutcome = Effect.fn("ManagedWorktrees.resolvingOutcome")(function* (
    record: WorktreeRecord,
    request: WorktreeLandRequest,
    files: ReadonlyArray<string>,
  ) {
    if (request.strategy !== "preserve" || !request.expectedSourceCommit)
      return { outcome: "resolving" as const, files };
    // Commit-only rewrites are not repair progress. Compare immutable content plus
    // the target and actual conflict stages, rather than prompt text or turn counts.
    const sourceTree = (yield* git(
      record.worktreePath,
      "rev-parse",
      `${request.expectedSourceCommit}^{tree}`,
    )).trim();
    const target = (yield* git(record.worktreePath, "rev-parse", record.baseBranch)).trim();
    const unmerged = yield* git(record.worktreePath, "ls-files", "--unmerged", "-z");
    return {
      outcome: "resolving" as const,
      files,
      repairFingerprint: JSON.stringify([sourceTree, target, unmerged]),
    };
  });
  const requireSourceBranch = Effect.fn("ManagedWorktrees.requireSourceBranch")(function* (
    record: WorktreeRecord,
  ) {
    const branch = (yield* git(record.worktreePath, "rev-parse", "--abbrev-ref", "HEAD")).trim();
    if (branch !== record.branch)
      return yield* internalError(`Switch the source worktree back to "${record.branch}" first.`);
  });
  /**
   * True only if the rebase combined the validated commit with target work in other files.
   * Any doubt is false, and the owner validates the rebased HEAD.
   */
  const readinessCarriesOver = Effect.fn("ManagedWorktrees.readinessCarriesOver")(
    function* (record: WorktreeRecord, validated: string, rebased: string) {
      const read = (...args: ReadonlyArray<string>) =>
        git(record.worktreePath, ...args).pipe(Effect.map((value) => value.trim()));
      const target = yield* read("merge-base", record.baseBranch, rebased);
      const base = yield* read("merge-base", target, validated);
      // Without rename detection, a renamed file counts under its old and new path.
      const changed = (commit: string) =>
        git(
          record.worktreePath,
          "diff-tree",
          "-r",
          "-z",
          "--no-renames",
          "--name-only",
          base,
          commit,
        ).pipe(Effect.map((value) => value.split("\0").filter(Boolean)));
      const onTarget = new Set(yield* changed(target));
      if ((yield* changed(validated)).some((file) => onTarget.has(file))) return false;
      // A commit added while Git rebased is part of the rebased HEAD, but not of this tree.
      return (
        (yield* read("merge-tree", "--write-tree", target, validated)) ===
        (yield* read("rev-parse", `${rebased}^{tree}`))
      );
    },
    Effect.catch(() => Effect.succeed(false)),
  );
  const landRecord = Effect.fn("ManagedWorktrees.landRecord")(function* (
    record: WorktreeRecord,
    request: WorktreeLandRequest,
    prepareOnly = false,
    operationId?: string,
    authorize: Effect.Effect<void, ManagedWorktreeError> = Effect.void,
    whilePermitted: LandingPermission = (transition) => transition,
  ) {
    // Queue waiters must use the checkpoint committed by the preceding landing.
    const current = (yield* Ref.get(recordsRef)).find(
      (entry) => entry.worktreePath === record.worktreePath,
    );
    if (!current || !["active", "landed"].includes(current.state ?? "active"))
      return yield* internalError(
        "The worktree is unavailable or already resolved; no landing was replayed",
      );
    record = current;
    if (
      request.strategy === "preserve" &&
      request.expectedSourceCommit &&
      !record.pendingAutomaticLanding
    ) {
      yield* updateRecord(record, (current) => ({
        ...current,
        pendingAutomaticLanding: true,
        pendingStrategy: request.strategy,
      }));
      record = { ...record, pendingAutomaticLanding: true, pendingStrategy: request.strategy };
    }
    if (
      record.pendingAutomaticLanding &&
      !(request.strategy === "preserve" && request.expectedSourceCommit)
    ) {
      // Admission belongs to the coordinator/landing queue, not this durable
      // recovery marker. An explicit manual attempt needs no agent readiness.
      // Clear automatic recovery intent under the same locks as Git execution;
      // a later automatic attempt still supplies and validates its own HEAD.
      yield* updateRecord(record, (current) => {
        const next = { ...current };
        Reflect.deleteProperty(next, "pendingAutomaticLanding");
        return next;
      });
      record = { ...record };
      Reflect.deleteProperty(record, "pendingAutomaticLanding");
    }
    if (
      request.strategy === "preserve" &&
      request.expectedSourceCommit &&
      (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim() !== request.expectedSourceCommit
    )
      return yield* internalError("Merge readiness is stale: HEAD changed after validation");
    if (!(yield* exists(record.worktreePath))) {
      yield* closeRecord(record, "missing");
      return yield* internalError("The worktree no longer exists on disk");
    }
    if (
      (yield* rebaseInProgress(record.worktreePath)) ||
      (yield* revParseExists(record.worktreePath, "MERGE_HEAD"))
    ) {
      yield* rememberPendingLanding(record, request.strategy);
      return yield* resolvingOutcome(record, request, yield* unmergedFiles(record.worktreePath));
    }
    if ((yield* dirtyFileCount(record.worktreePath)) > 0)
      return yield* internalError(
        "The worktree has uncommitted changes. Commit or discard them first.",
      );
    yield* requireSourceBranch(record);
    const targetPath = record.parentWorktreePath ?? record.projectPath;
    if (!(yield* exists(targetPath)))
      return yield* internalError("The worktree landing target no longer exists");
    if (
      !prepareOnly &&
      (yield* git(targetPath, "rev-parse", "--abbrev-ref", "HEAD")).trim() !== record.baseBranch
    )
      return yield* internalError(
        `Switch the landing target back to "${record.baseBranch}" first.`,
      );
    // Squash commits the target index wholesale; it cannot preserve unrelated staged work.
    if (
      !prepareOnly &&
      (yield* dirtyFileCount(targetPath)) > 0 &&
      (!request.allowDirtyTarget || request.strategy === "squash")
    )
      return yield* internalError(
        "The landing target has uncommitted changes. Commit or stash them first.",
      );
    record = yield* withLandingCheckpoint(record);
    const sourceCommit = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
    const expected = request.strategy === "preserve" ? request.expectedSourceCommit : undefined;
    if (expected && sourceCommit !== expected)
      return yield* internalError("Merge readiness is stale: HEAD changed after validation");
    const automaticReceipt =
      expected && request.strategy === "preserve" && request.automaticSessionId && operationId
        ? { operationId, sessionId: request.automaticSessionId, commit: expected }
        : undefined;
    if ((yield* newCommitCount(record, sourceCommit)) === 0) {
      if (prepareOnly) return { outcome: "ready" as const };
      const target = (yield* git(targetPath, "rev-parse", "HEAD")).trim();
      const priorTarget = record.landedTargetCommit ?? record.automaticLandingReceipt?.commit;
      if (!(yield* isAncestor(targetPath, priorTarget ?? sourceCommit, target))) {
        // A real nested landing can survive a target rebase, including owner
        // conflict repairs. A manual no-op stays a no-op; it must not mint a
        // new receipt for history Cake did not land on this target.
        if (!expected && record.state === "landed") return { outcome: "landed" as const };
        return yield* internalError(
          "Cake could not confirm the previous landing on the current target.",
        );
      }
      yield* closeRecord(record, "landed", { source: sourceCommit, target, automaticReceipt });
      return expected
        ? { outcome: "landed" as const, commit: expected }
        : { outcome: "landed" as const };
    }
    if (request.strategy === "squash") {
      if (record.landedSourceCommit) {
        const conflicts = yield* rebaseOntoTarget(record);
        if (conflicts) {
          yield* rememberPendingLanding(record, "squash");
          return { outcome: "resolving" as const, files: conflicts };
        }
      }
      const outcome = yield* landSquash(record, request.message, prepareOnly, whilePermitted);
      if (outcome.outcome !== "landed" && outcome.outcome !== "ready")
        yield* rememberPendingLanding(record, "squash");
      return outcome;
    }
    let lastError = "unknown Git failure";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const conflicts = yield* rebaseOntoTarget(record).pipe(
        Effect.catch((error) =>
          request.expectedSourceCommit && error instanceof MergeCommitChangesError
            ? Effect.succeed(error)
            : Effect.fail(error),
        ),
      );
      // Auto-merge hands this back to the owner. Everyone else gets it as the error.
      if (conflicts instanceof MergeCommitChangesError)
        return {
          outcome: "merge-commit-changes" as const,
          message: conflicts.message,
          repairFingerprint: JSON.stringify([
            request.expectedSourceCommit,
            (yield* git(record.worktreePath, "rev-parse", record.baseBranch)).trim(),
          ]),
        };
      if (conflicts) {
        yield* rememberPendingLanding(record, "preserve");
        return yield* resolvingOutcome(record, request, conflicts);
      }
      const rebasedHead = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
      if (request.expectedSourceCommit && rebasedHead !== request.expectedSourceCommit) {
        if (!(yield* readinessCarriesOver(record, request.expectedSourceCommit, rebasedHead))) {
          // Hand back to the owner before touching the target; the old readiness must
          // never authorize these commits.
          yield* rememberPendingLanding(record, "preserve");
          return { outcome: "revalidation-required" as const, commit: rebasedHead };
        }
        // Readiness can be withdrawn, or a commit added, while Git rebased.
        yield* authorize;
        if ((yield* git(record.worktreePath, "rev-parse", "HEAD")).trim() !== rebasedHead)
          return yield* internalError("Merge readiness is stale: HEAD changed after the rebase");
        yield* Effect.logInfo("Merging a rebased branch without repeating its checks", {
          worktreePath: record.worktreePath,
          validatedCommit: request.expectedSourceCommit,
          rebasedCommit: rebasedHead,
        });
      }
      if (prepareOnly) return { outcome: "ready" as const };
      const stats = yield* statsBeforeMerge(record, rebasedHead);
      const merge = yield* whilePermitted(
        Effect.gen(function* () {
          // External Git writers are not bound by Cake's locks. Land and acknowledge
          // exactly the inspected source, never the mutable source or target ref.
          const result = yield* Effect.result(
            gitMutation(targetPath, "merge", "--ff-only", rebasedHead),
          );
          if (result._tag === "Success")
            yield* closeRecord(record, "landed", {
              source: rebasedHead,
              target: rebasedHead,
              stats,
              automaticReceipt,
            });
          return result;
        }).pipe(Effect.uninterruptible),
      );
      if (merge._tag === "Success") return { outcome: "landed" as const, commit: rebasedHead };
      lastError = messageOf(merge.failure);
    }
    return yield* internalError(`Cake could not fast-forward the landing target: ${lastError}`);
  });
  const clearProposal = Effect.fn("ManagedWorktrees.clearProposal")(function* (
    record: WorktreeRecord,
  ) {
    const normalized = resolveNormalized(record.worktreePath);
    yield* Ref.update(awaitingSquashProposals, (items) => {
      const next = new Set(items);
      next.delete(normalized);
      return next;
    });
    yield* Ref.update(squashProposals, (items) => {
      const next = new Map(items);
      next.delete(normalized);
      return next;
    });
  });
  const proposeSquashMessage = Effect.fn("ManagedWorktrees.proposeSquashMessageInternal")(
    function* (input: Parameters<ManagedWorktrees["Service"]["proposeSquashMessage"]>[0]) {
      const normalized = resolveNormalized(input.workspacePath);
      const record = (yield* Ref.get(recordsRef)).find(
        (entry) =>
          ["active", "landed"].includes(entry.state ?? "active") &&
          resolveNormalized(entry.worktreePath) === normalized,
      );
      if (!record) return yield* internalError("Cake could not find a worktree for this workspace");
      if (yield* revParseExists(record.worktreePath, "MERGE_HEAD"))
        return yield* internalError(
          "Complete the in-progress merge before proposing the squash message",
        );
      if (yield* rebaseInProgress(record.worktreePath))
        return yield* internalError(
          "Complete the in-progress rebase before proposing the squash message",
        );
      const awaiting = yield* Ref.modify(awaitingSquashProposals, (items) => {
        const found = items.has(normalized);
        const next = new Set(items);
        next.delete(normalized);
        return [found, next] as const;
      });
      if (!awaiting && record.pendingStrategy !== "squash")
        return yield* internalError("No worktree landing is waiting for a squash commit message");
      const head = (yield* git(record.worktreePath, "rev-parse", "HEAD")).trim();
      const targetHead = (yield* git(
        record.parentWorktreePath ?? record.projectPath,
        "rev-parse",
        "HEAD",
      )).trim();
      yield* Ref.update(squashProposals, (proposals) =>
        new Map(proposals).set(normalized, {
          message: input.body ? `${input.subject}\n\n${input.body}` : input.subject,
          head,
          targetHead,
        }),
      );
    },
  );
  return {
    withLandingCheckpoint,
    newCommitCount,
    rebaseOntoTarget,
    requireSourceBranch,
    hasFreshProposal,
    landRecord,
    clearProposal,
    proposeSquashMessage,
  };
});
