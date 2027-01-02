import { Deferred, Effect, FileSystem, Layer, Path, Ref, Schema, Semaphore, Stream } from "effect";
import {
  isOpenWorktree,
  type ManagedWorktreeCatalogUpdate,
  type WorktreeRecord,
} from "../../contracts/worktrees/managed-worktree-data";
import { worktreeStatusSchema } from "../../contracts/worktrees/worktree-contract";
import { Git } from "../git/Git";
import { WorktreeStorage, type WorktreeStorageError } from "../storage/WorktreeStorage";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import {
  ManagedWorktrees,
  type WorktreeCheckoutPlan,
  type WorktreeLifecycle,
} from "./ManagedWorktrees";
import type { MergeCheckProcesses } from "./MergeCheckProcesses";
import type { WorktreeCommands } from "./WorktreeCommands";
import { internalError } from "./WorktreeRefused";
import { makeWorktreeRepository } from "./WorktreeRepository";
import { makeWorktreeCheckout } from "./WorktreeCheckout";
import { makeMergeBatches } from "./MergeBatches";
import { closedRecord, makeWorktreeLanding, type CloseRecord } from "./WorktreeLanding";
import { makeWorktreeLandingQueue } from "./WorktreeLandingQueue";
import { makeWorktreeRetirement, retainCheckout } from "./WorktreeRetirement";
import { measureLanding } from "../diagnostics/responsiveness-diagnostics";
import { isChangeFeedResync, makeChangeFeed } from "../change-feeds/ChangeFeed";

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const resolveNormalized = (path: string) => path.replace(/\/+$/, "");
/** Effect-native Managed Worktree capability. Mutable authority is held in Refs,
 * repository mutations use keyed Effect Semaphores, and landing reservations use
 * interruptible Deferred queues with exact FIFO promotion. */
export const ManagedWorktreesLive: Layer.Layer<
  ManagedWorktrees,
  WorktreeStorageError,
  Git | WorktreeStorage | FileSystem.FileSystem | Path.Path | WorktreeCommands | MergeCheckProcesses
> = Layer.effect(
  ManagedWorktrees,
  Effect.gen(function* () {
    const gitService = yield* Git;
    const storage = yield* WorktreeStorage;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scope = yield* Effect.scope;
    const initialRecords = yield* storage.load();
    const recordsRef = yield* Ref.make<ReadonlyArray<WorktreeRecord>>(initialRecords);
    const recordsLock = yield* Semaphore.make(1);
    const repository = yield* makeWorktreeRepository();
    const {
      git,
      gitMutation,
      keepRetiringSource,
      releaseRetiringSource,
      gitOptional,
      exists,
      repositoryRoot,
      repositoryIdentity,
      withRepositoryLock,
      withWorktreeLock,
      revParseExists,
      revListCount,
      dirtyFileCount,
      isAncestor,
      rebaseInProgress,
      unmergedFiles,
    } = repository;
    const deferredSetups = yield* Ref.make(
      new Map<string, Deferred.Deferred<void, ManagedWorktreeError>>(),
    );
    // Never waits on a stalled catalog observer: publishing happens inside record mutations.
    const changes = yield* makeChangeFeed<ManagedWorktreeCatalogUpdate>({
      name: "managed-worktrees",
      capacity: 1_024,
    });

    const mapError = <A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause instanceof ManagedWorktreeError
            ? cause
            : new ManagedWorktreeError({ operation, message: messageOf(cause) }),
        ),
      );
    const mutateRecords = Effect.fn("ManagedWorktrees.mutateRecords")(function* (
      change: (records: ReadonlyArray<WorktreeRecord>) => ReadonlyArray<WorktreeRecord>,
    ) {
      yield* recordsLock.withPermits(1)(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(recordsRef);
            const next = change(current);
            if (next === current) return;
            yield* restore(storage.save(next)).pipe(
              Effect.onInterrupt(() => storage.save(current).pipe(Effect.ignore)),
            );
            yield* Ref.set(recordsRef, next);
          }),
        ),
      );
    });
    const updateRecord = Effect.fn("ManagedWorktrees.updateRecord")(function* (
      record: WorktreeRecord,
      change: (record: WorktreeRecord) => WorktreeRecord,
    ) {
      yield* mutateRecords((records) => {
        const index = records.findIndex(
          (current) =>
            resolveNormalized(current.worktreePath) === resolveNormalized(record.worktreePath),
        );
        const current = records[index];
        return index < 0 || !current ? records : records.with(index, change(current));
      });
    });
    const closeRecord = (record: WorktreeRecord, ...change: Parameters<CloseRecord>) =>
      updateRecord(record, (current) => closedRecord(current, ...change));
    const publish = Effect.fn("ManagedWorktrees.publish")(function* (worktreePath: string) {
      const record = (yield* Ref.get(recordsRef)).find(
        (item) => item.worktreePath === worktreePath,
      );
      if (record && !record.mergeBatch)
        yield* changes.publish({
          _tag: "Event",
          event: { _tag: "Upserted", worktree: record },
        });
    });
    const checkout = yield* makeWorktreeCheckout(
      repository,
      recordsRef,
      mutateRecords,
      updateRecord,
    );
    const { factsOf, checkoutForBranch, removeCheckout, runSetup, createRecord, rollbackCreation } =
      checkout;

    const landingQueue = yield* makeWorktreeLandingQueue(repositoryIdentity);
    const { landingState, acquireLanding, cancelLandingInternal } = landingQueue;

    const landing = yield* makeWorktreeLanding(repository, recordsRef, updateRecord, closeRecord);
    const {
      withLandingCheckpoint,
      newCommitCount,
      rebaseOntoTarget,
      requireSourceBranch,
      hasFreshProposal,
      landRecord,
    } = landing;
    const checkDependents = Effect.fn("ManagedWorktrees.checkDependents")(function* (
      record: WorktreeRecord,
    ) {
      const normalized = resolveNormalized(record.worktreePath);
      const dependents = (yield* Ref.get(recordsRef)).filter(
        (entry) =>
          entry.parentWorktreePath !== undefined &&
          resolveNormalized(entry.parentWorktreePath) === normalized &&
          ["active", "landed"].includes(entry.state ?? "active"),
      );
      for (const child of dependents)
        if (yield* exists(child.checkoutPath ?? child.worktreePath))
          return yield* retainCheckout(
            "protected",
            `Remove child worktrees before removing their landing target: ${child.worktreePath}`,
          );
    });
    /** Explicit discard retains its own (forced) removal policy. */
    const discard = Effect.fn("ManagedWorktrees.discardCheckout")(function* (
      record: WorktreeRecord,
      keepBranch: boolean,
      lifecycle: WorktreeLifecycle,
    ) {
      yield* checkDependents(record);
      yield* landing.clearProposal(record);
      const facts = factsOf(record);
      if (yield* exists(facts.checkoutPath)) yield* removeCheckout(facts, lifecycle, "discard");
      else if (!lifecycle.removeCommand)
        yield* gitMutation(record.projectPath, "worktree", "prune");
      yield* withRepositoryLock(
        record.projectPath,
        Effect.gen(function* () {
          if (
            !keepBranch &&
            (yield* revParseExists(record.projectPath, `refs/heads/${record.branch}`))
          )
            yield* gitMutation(record.projectPath, "branch", "-D", record.branch);
          yield* closeRecord(record, "discarded");
          if (record.retiringSourceCommit) yield* releaseRetiringSource(record);
        }),
      );
      // Removed checkouts cannot retain reservations, including a paused squash landing.
      yield* landingQueue.remove(record);
    });

    const mergeBatches = yield* makeMergeBatches(
      repository,
      recordsRef,
      mutateRecords,
      publish,
      landing,
      landingQueue,
    );

    const inspectRetirement = yield* makeWorktreeRetirement(repository);
    const landingUnfinished = Effect.fn("ManagedWorktrees.landingUnfinished")(function* (
      record: WorktreeRecord,
    ) {
      return Boolean(
        record.pendingStrategy ||
        record.pendingAutomaticLanding ||
        record.pendingLandingOperationId ||
        (yield* landingState(record)) ||
        (yield* Ref.get(recordsRef)).some((entry) =>
          entry.mergeBatch?.publishing?.members.some(
            (member) => member.worktreePath === record.worktreePath,
          ),
        ),
      );
    });
    const checkRetirement = Effect.fn("ManagedWorktrees.checkRetirement")(function* (
      record: WorktreeRecord,
    ) {
      yield* checkDependents(record);
      if (yield* landingUnfinished(record))
        return yield* retainCheckout(
          "protected",
          "Finish or cancel the pending landing before retrying cleanup.",
        );
      const setup = (yield* Ref.get(deferredSetups)).get(record.worktreePath);
      if (setup && !(yield* Deferred.isDone(setup)))
        return yield* retainCheckout(
          "retryable",
          "Worktree setup is still running. Retry cleanup after it finishes.",
        );
      return yield* inspectRetirement(record);
    });
    const cleanupCandidate = Effect.fn("ManagedWorktrees.cleanupCandidate")(function* (
      worktreePath: string,
    ) {
      const normalized = resolveNormalized(worktreePath);
      const record = (yield* Ref.get(recordsRef)).find(
        (entry) => resolveNormalized(entry.worktreePath) === normalized,
      );
      return record && (isOpenWorktree(record) || record.state === "discarded")
        ? record
        : undefined;
    });
    /** Whether the checkout was deleted without Cake. An interrupted removal keeps its own evidence,
     * and without the project folder, for example on an unmounted disk, nothing is certain. */
    const disappeared = Effect.fn("ManagedWorktrees.disappeared")(function* (
      record: WorktreeRecord,
    ) {
      return (
        isOpenWorktree(record) &&
        !record.mergeBatch &&
        !record.retiringSourceCommit &&
        !(yield* exists(record.checkoutPath ?? record.worktreePath)) &&
        (yield* exists(record.projectPath))
      );
    });

    const records = Effect.fn("ManagedWorktrees.records")(function* () {
      return [...(yield* Ref.get(recordsRef))];
    });
    const statusInternal = Effect.fn("ManagedWorktrees.statusInternal")(function* (
      worktreePath: string,
    ) {
      const normalized = resolveNormalized(worktreePath);
      let record = (yield* Ref.get(recordsRef)).find(
        (entry) => resolveNormalized(entry.worktreePath) === normalized,
      );
      if (!record) return undefined;
      if (!["active", "landed"].includes(record.state ?? "active")) {
        yield* landingQueue.remove(record);
        return undefined;
      }
      if (!(yield* exists(record.worktreePath))) {
        // A removal may have completed before its final catalog write. Leave the
        // recorded intent available for retry or restoration.
        if (record.retiringSourceCommit) return undefined;
        yield* closeRecord(record, "missing");
        yield* landingQueue.remove(record);
        return undefined;
      }
      const targetPath = record.parentWorktreePath ?? record.projectPath;
      if (!(yield* exists(targetPath)))
        return yield* internalError("The worktree landing target no longer exists");
      record = yield* withLandingCheckpoint(record);
      const [
        dirtyCount,
        aheadCount,
        behindCount,
        merged,
        targetDirty,
        targetBranch,
        merging,
        rebasing,
      ] = yield* Effect.all(
        [
          dirtyFileCount(record.worktreePath),
          newCommitCount(record),
          revListCount(record.worktreePath, `HEAD..${record.baseBranch}`),
          record.state === "landed"
            ? Effect.succeed(true)
            : isAncestor(record.worktreePath, "HEAD", record.baseBranch),
          dirtyFileCount(targetPath).pipe(Effect.map((count) => count > 0)),
          gitOptional(targetPath, ["rev-parse", "--abbrev-ref", "HEAD"]).pipe(
            Effect.map((value) => (value._tag === "Some" ? value.value : undefined)),
          ),
          revParseExists(record.worktreePath, "MERGE_HEAD"),
          rebaseInProgress(record.worktreePath),
        ] as const,
        { concurrency: "unbounded" },
      );
      const landing = yield* landingState(record);
      return yield* Schema.decodeUnknownEffect(worktreeStatusSchema)({
        record,
        targetBranch: record.baseBranch,
        dirtyCount,
        aheadCount,
        behindCount,
        merged,
        targetDirty,
        targetOnBranch: targetBranch === record.baseBranch,
        merging,
        rebasing,
        squashMessageReady: yield* hasFreshProposal(record),
        ...(landing?.state === "queued"
          ? {
              landingState: landing.state,
              landingOperationId: landing.operationId,
              landingQueuePosition: landing.position,
            }
          : landing
            ? { landingState: landing.state, landingOperationId: landing.operationId }
            : record.pendingLandingOperationId
              ? { landingOperationId: record.pendingLandingOperationId }
              : {}),
      });
    });

    const headStateInternal = Effect.fn("ManagedWorktrees.headStateInternal")(function* (
      worktreePath: string,
    ) {
      const normalized = resolveNormalized(worktreePath);
      const record = (yield* Ref.get(recordsRef)).find(
        (entry) =>
          ["active", "landed"].includes(entry.state ?? "active") &&
          resolveNormalized(entry.worktreePath) === normalized,
      );
      if (!record || !(yield* exists(record.worktreePath))) return undefined;
      const [head, porcelain, merging, rebasing] = yield* Effect.all(
        [
          git(record.worktreePath, "rev-parse", "HEAD"),
          git(record.worktreePath, "status", "--porcelain"),
          revParseExists(record.worktreePath, "MERGE_HEAD"),
          rebaseInProgress(record.worktreePath),
        ] as const,
        { concurrency: "unbounded" },
      );
      return {
        head: head.trim(),
        changedFiles: porcelain
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => line.replace(/^[ MTADRCU?!]{1,2} /, "")),
        merging,
        rebasing,
      };
    });

    // Older versions recorded contributions in private refs. Records name them until they are gone,
    // so this runs once. An interrupted removal still needs its ref to restore the branch.
    const staleRefs = initialRecords.filter((record) => record.contributionRef);
    const neededRefs = new Set(
      staleRefs.filter((record) => record.retiringSourceCommit).map((r) => r.contributionRef),
    );
    const removeContributionRefs = Effect.fn("ManagedWorktrees.removeContributionRefs")(function* (
      projectPath: string,
    ) {
      const refs = yield* git(
        projectPath,
        "for-each-ref",
        "--format=%(refname)",
        "refs/cake/contributions",
        "refs/cake/contribution-views",
      );
      for (const ref of refs.split("\n"))
        if (ref && !neededRefs.has(ref)) yield* gitMutation(projectPath, "update-ref", "-d", ref);
      yield* mutateRecords((current) =>
        current.map((record) => {
          if (record.projectPath !== projectPath || neededRefs.has(record.contributionRef))
            return record;
          const next = { ...record };
          Reflect.deleteProperty(next, "contributionRef");
          return next;
        }),
      );
    });
    yield* Effect.forEach(
      new Set(staleRefs.map((record) => record.projectPath)),
      (projectPath) =>
        removeContributionRefs(projectPath).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Cake could not remove old contribution refs", {
              projectPath,
              message: messageOf(error),
            }),
          ),
        ),
      { discard: true },
    ).pipe(Effect.forkIn(scope));

    // Before anything reads the records, so that restoring a session recreates its checkout.
    const gone = new Set(
      (yield* Effect.filter(
        initialRecords,
        (record) => disappeared(record).pipe(Effect.orElseSucceed(() => false)),
        { concurrency: 32 },
      )).map((record) => record.worktreePath),
    );
    if (gone.size)
      yield* mutateRecords((current) =>
        current.map((record) =>
          gone.has(record.worktreePath) && isOpenWorktree(record)
            ? closedRecord(record, "missing")
            : record,
        ),
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Cake could not correct the records of deleted worktrees", {
            message: messageOf(error),
          }),
        ),
      );

    const service = ManagedWorktrees.of({
      observeLandingQueue: landingQueue.observe,
      records,
      observe: () =>
        Stream.unwrap(
          changes.subscribe().pipe(
            Effect.map((subscription) => {
              const snapshot = Stream.fromEffect(
                records().pipe(
                  Effect.map((worktrees): ManagedWorktreeCatalogUpdate => ({
                    _tag: "Snapshot",
                    worktrees: worktrees.filter((record) => !record.mergeBatch),
                  })),
                ),
              );
              // An observer that fell behind replaces its missed events with a fresh snapshot.
              return snapshot.pipe(
                Stream.concat(
                  subscription.pipe(
                    Stream.flatMap((update) =>
                      isChangeFeedResync(update) ? snapshot : Stream.succeed(update),
                    ),
                  ),
                ),
              );
            }),
          ),
        ),
      createCheckout: Effect.fn("ManagedWorktrees.createCheckout")(function* (
        projectPath: string,
        prepare: (
          repository: string,
          registeredProjectPath: string,
          records: ReadonlyArray<WorktreeRecord>,
        ) => Effect.Effect<
          WorktreeCheckoutPlan,
          ManagedWorktreeError,
          Git | FileSystem.FileSystem | Path.Path
        >,
        backgroundSetup: boolean,
        baseWorktreePath?: string,
      ) {
        const operation = backgroundSetup
          ? "ManagedWorktrees.createWithBackgroundSetup"
          : "ManagedWorktrees.create";
        return yield* mapError(
          operation,
          Effect.gen(function* () {
            const registered = path.resolve(projectPath);
            const root = yield* fileSystem.realPath(yield* repositoryRoot(projectPath));
            // Planning and the branch that reserves its name share the repository lock; the
            // checkout and setup commands, which can be slow, run outside it.
            const plan = yield* withRepositoryLock(
              root,
              Effect.gen(function* () {
                const plan = yield* prepare(root, registered, yield* Ref.get(recordsRef)).pipe(
                  Effect.provideService(Git, gitService),
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                );
                yield* gitMutation(root, "branch", "--no-track", plan.branch, plan.baseCommit);
                return plan;
              }),
            );
            const record = yield* createRecord(root, plan, backgroundSetup);
            if (backgroundSetup) {
              const completion = yield* Deferred.make<void, ManagedWorktreeError>();
              yield* Ref.update(deferredSetups, (setups) =>
                new Map(setups).set(record.worktreePath, completion),
              );
              yield* runSetup(record, plan.lifecycle).pipe(
                (effect) => mapError("ManagedWorktrees.setup", effect),
                Effect.matchEffect({
                  onSuccess: () =>
                    Deferred.succeed(completion, undefined).pipe(
                      Effect.andThen(
                        Ref.update(deferredSetups, (setups) => {
                          const next = new Map(setups);
                          next.delete(record.worktreePath);
                          return next;
                        }),
                      ),
                      Effect.asVoid,
                    ),
                  onFailure: (error) =>
                    Deferred.fail(completion, error).pipe(
                      Effect.andThen(Effect.logError("Managed Worktree setup failed", error)),
                      Effect.asVoid,
                    ),
                }),
                Effect.forkIn(scope),
              );
            }
            yield* publish(record.worktreePath);
            return record;
          }).pipe((create) =>
            // Register the child before its prospective landing target can retire.
            baseWorktreePath ? withWorktreeLock(baseWorktreePath, create) : create,
          ),
        );
      }),
      awaitSetup: Effect.fn("ManagedWorktrees.awaitSetup")(function* (worktreePath) {
        const completion = (yield* Ref.get(deferredSetups)).get(worktreePath);
        if (!completion) return;
        // A failed setup is reported to the starts already waiting, then forgotten so a later
        // start can use the worktree as it is.
        yield* Deferred.await(completion).pipe(
          Effect.tapError(() =>
            Ref.update(deferredSetups, (setups) => {
              if (setups.get(worktreePath) !== completion) return setups;
              const next = new Map(setups);
              next.delete(worktreePath);
              return next;
            }),
          ),
        );
      }),
      status: (worktreePath) =>
        mapError(
          "ManagedWorktrees.status",
          statusInternal(worktreePath).pipe(Effect.tap(() => publish(worktreePath))),
        ),
      headState: (worktreePath) =>
        mapError("ManagedWorktrees.headState", headStateInternal(worktreePath)),
      prepareLanding: Effect.fn("ManagedWorktrees.prepareLanding")((worktreePath, operationId) =>
        mapError(
          "ManagedWorktrees.prepareLanding",
          Effect.gen(function* () {
            const record = (yield* Ref.get(recordsRef)).find(
              (entry) =>
                ["active", "landed"].includes(entry.state ?? "active") &&
                resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
            );
            if (!record) return yield* internalError("Cake could not find that worktree");
            yield* acquireLanding(record, operationId, undefined, false);
          }),
        ),
      ),
      releaseLanding: Effect.fn("ManagedWorktrees.releaseLanding")((worktreePath, operationId) =>
        mapError(
          "ManagedWorktrees.releaseLanding",
          Effect.gen(function* () {
            const record = (yield* Ref.get(recordsRef)).find(
              (entry) => resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
            );
            if (record) yield* cancelLandingInternal(record, operationId, false);
          }),
        ),
      ),
      setResolveAfterLanding: Effect.fn("ManagedWorktrees.setResolveAfterLanding")(
        (worktreePath, enabled, automaticOperationId) =>
          mapError(
            "ManagedWorktrees.setResolveAfterLanding",
            Effect.gen(function* () {
              const record = (yield* Ref.get(recordsRef)).find(
                (entry) =>
                  resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
              );
              if (!record) return yield* internalError("Cake could not find that worktree");
              let matched = false;
              yield* updateRecord(record, (current) => {
                const receipt = current.automaticLandingReceipt;
                if (
                  automaticOperationId &&
                  (current.state !== "landed" || receipt?.operationId !== automaticOperationId)
                )
                  return current;
                matched = true;
                const next = { ...current };
                if (enabled) next.resolveAfterLanding = true;
                else Reflect.deleteProperty(next, "resolveAfterLanding");
                if (receipt) {
                  const changed = { ...receipt };
                  if (enabled && automaticOperationId) changed.resolutionAuthorized = true;
                  else Reflect.deleteProperty(changed, "resolutionAuthorized");
                  next.automaticLandingReceipt = changed;
                }
                return next;
              });
              if (!matched)
                return yield* internalError(
                  "Confirmed automatic landing receipt no longer matches",
                );
              yield* publish(worktreePath);
            }),
          ),
      ),
      land: Effect.fn("ManagedWorktrees.land")(
        (worktreePath, operationId, request, onProgress, authorize, whilePermitted) =>
          mapError(
            "ManagedWorktrees.land",
            Effect.gen(function* () {
              const record = (yield* Ref.get(recordsRef)).find(
                (entry) =>
                  ["active", "landed"].includes(entry.state ?? "active") &&
                  resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
              );
              if (!record) return yield* internalError("Cake could not find that worktree");
              return yield* Effect.acquireUseRelease(
                acquireLanding(record, operationId, undefined, false),
                () =>
                  Effect.gen(function* () {
                    // Waiting entries may replay and request owner repairs without taking the
                    // repository lock or waiting for the head's commit/conflict turn.
                    if (
                      (yield* landingState(record))?.state === "queued" &&
                      !(request.strategy === "preserve" && request.expectedSourceCommit)
                    ) {
                      const prepared = yield* withWorktreeLock(
                        record.worktreePath,
                        (authorize ?? Effect.void).pipe(
                          Effect.andThen(
                            measureLanding(
                              operationId,
                              "git-preparation",
                              landRecord(record, request, true),
                            ),
                          ),
                        ),
                      );
                      if (prepared.outcome !== "ready") {
                        yield* updateRecord(record, (current) => ({
                          ...current,
                          pendingLandingOperationId: operationId,
                        }));
                        yield* publish(worktreePath);
                        return prepared;
                      }
                    }
                    // Never hold a worktree lock while waiting for FIFO promotion.
                    yield* acquireLanding(record, operationId, onProgress?.("queued"));
                    yield* onProgress?.("landing") ?? Effect.void;
                    const outcome = yield* measureLanding(
                      operationId,
                      "git-locks-and-execution",
                      withWorktreeLock(
                        record.worktreePath,
                        withWorktreeLock(
                          record.parentWorktreePath ?? record.projectPath,
                          withRepositoryLock(
                            record.projectPath,
                            (authorize ?? Effect.void).pipe(
                              Effect.andThen(
                                measureLanding(
                                  operationId,
                                  "git-execution",
                                  landRecord(
                                    record,
                                    request,
                                    false,
                                    operationId,
                                    authorize,
                                    whilePermitted,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    );
                    // landRecord refreshes source, checkpoint and target under the final locks.
                    if (outcome.outcome !== "landed" && outcome.outcome !== "ready")
                      yield* updateRecord(record, (current) => ({
                        ...current,
                        pendingLandingOperationId: operationId,
                      }));
                    yield* publish(worktreePath);
                    if (outcome.outcome === "ready")
                      return yield* internalError("Landing unexpectedly stopped after preparation");
                    return outcome;
                  }),
                // Admission lasts for one attempt, never for an owner repair turn. This
                // finalizer also removes queued preparation pauses and interrupted attempts.
                () => cancelLandingInternal(record, operationId, false).pipe(Effect.asVoid),
              );
            }),
          ),
      ),
      cancelLanding: Effect.fn("ManagedWorktrees.cancelLanding")(
        (worktreePath, operationId, onlyIfQueued = false) =>
          mapError(
            "ManagedWorktrees.cancelLanding",
            Effect.gen(function* () {
              const record = (yield* Ref.get(recordsRef)).find(
                (entry) =>
                  resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
              );
              if (record) {
                const owner =
                  (yield* landingState(record))?.operationId ?? record.pendingLandingOperationId;
                yield* cancelLandingInternal(record, operationId, onlyIfQueued);
                if (!onlyIfQueued && (!owner || owner === operationId)) {
                  // Dismissal must abandon the durable pause too, or inspect will adopt it again.
                  yield* updateRecord(record, (current) => {
                    const next = { ...current };
                    Reflect.deleteProperty(next, "pendingStrategy");
                    Reflect.deleteProperty(next, "pendingAutomaticLanding");
                    Reflect.deleteProperty(next, "pendingLandingOperationId");
                    return next;
                  });
                  yield* landing.clearProposal(record);
                  yield* publish(worktreePath);
                }
              } else if (onlyIfQueued)
                return yield* internalError(
                  "This merge has already started and cannot be canceled.",
                );
            }),
          ),
      ),
      rebase: Effect.fn("ManagedWorktrees.rebase")((worktreePath) =>
        mapError(
          "ManagedWorktrees.rebase",
          Effect.gen(function* () {
            const record = (yield* Ref.get(recordsRef)).find(
              (entry) =>
                ["active", "landed"].includes(entry.state ?? "active") &&
                resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
            );
            if (!record) return yield* internalError("Cake could not find that worktree");
            return yield* withWorktreeLock(
              record.worktreePath,
              Effect.gen(function* () {
                if (!(yield* exists(record.worktreePath))) {
                  yield* closeRecord(record, "missing");
                  return yield* internalError("The worktree no longer exists on disk");
                }
                if (yield* rebaseInProgress(record.worktreePath))
                  return {
                    outcome: "resolving" as const,
                    files: yield* unmergedFiles(record.worktreePath),
                  };
                if ((yield* dirtyFileCount(record.worktreePath)) > 0)
                  return yield* internalError(
                    "The worktree has uncommitted changes. Commit or discard them first.",
                  );
                yield* requireSourceBranch(record);
                const targetPath = record.parentWorktreePath ?? record.projectPath;
                if (!(yield* exists(targetPath)))
                  return yield* internalError("The worktree rebase target no longer exists");
                const targetHead = (yield* git(
                  record.worktreePath,
                  "rev-parse",
                  record.baseBranch,
                )).trim();
                if ((yield* revListCount(record.worktreePath, `HEAD..${targetHead}`)) === 0)
                  return { outcome: "rebased" as const };
                const checkpointRecord = yield* withLandingCheckpoint(record);
                const conflicts = yield* rebaseOntoTarget(checkpointRecord, targetHead);
                return conflicts
                  ? ({ outcome: "resolving", files: conflicts } as const)
                  : ({ outcome: "rebased" } as const);
              }),
            );
          }),
        ),
      ),
      undoCreation: Effect.fn("ManagedWorktrees.undoCreation")((projectPath, branch, lifecycle) =>
        mapError(
          "ManagedWorktrees.undoCreation",
          Effect.gen(function* () {
            const registered = path.resolve(projectPath);
            const root = yield* fileSystem.realPath(yield* repositoryRoot(projectPath));
            const record = (yield* Ref.get(recordsRef)).find(
              (entry) => entry.projectPath === registered && entry.branch === branch,
            );
            const subpath = (yield* git(registered, "rev-parse", "--show-prefix"))
              .trim()
              .replace(/\/+$/, "");
            const facts = {
              projectPath: registered,
              branch,
              baseBranch: record?.baseBranch ?? "",
              baseCommit: record?.baseCommit ?? "",
              checkoutPath: "",
              worktreePath: "",
            };
            yield* rollbackCreation(root, facts, subpath, lifecycle);
            const left = yield* checkoutForBranch(registered, branch);
            if (left) return yield* internalError(`Cake could not remove the worktree at ${left}`);
            if (record) yield* publish(record.worktreePath);
          }),
        ),
      ),
      discard: Effect.fn("ManagedWorktrees.discard")((worktreePath, keepBranch, lifecycle) =>
        mapError(
          "ManagedWorktrees.discard",
          Effect.gen(function* () {
            const record = (yield* Ref.get(recordsRef)).find(
              (entry) =>
                ["active", "landed"].includes(entry.state ?? "active") &&
                resolveNormalized(entry.worktreePath) === resolveNormalized(worktreePath),
            );
            if (!record) return yield* internalError("Cake could not find that worktree");
            yield* withWorktreeLock(record.worktreePath, discard(record, keepBranch, lifecycle));
            yield* publish(worktreePath);
          }),
        ),
      ),
      inspectResolvedCleanup: Effect.fn("ManagedWorktrees.inspectResolvedCleanup")((worktreePath) =>
        mapError(
          "ManagedWorktrees.inspectResolvedCleanup",
          Effect.gen(function* () {
            const record = yield* cleanupCandidate(worktreePath);
            if (!record || (yield* disappeared(record))) return false;
            if (record.state !== "discarded") yield* checkRetirement(record);
            return true;
          }),
        ),
      ),
      cleanupResolved: Effect.fn("ManagedWorktrees.cleanupResolved")((worktreePath, options) =>
        mapError(
          "ManagedWorktrees.cleanupResolved",
          Effect.gen(function* () {
            const pending = yield* cleanupCandidate(worktreePath);
            if (!pending) return false;
            const retired = yield* withWorktreeLock(
              pending.worktreePath,
              withWorktreeLock(
                pending.parentWorktreePath ?? pending.projectPath,
                Effect.gen(function* () {
                  const record = yield* cleanupCandidate(worktreePath);
                  if (!record) return false;
                  if (yield* disappeared(record)) {
                    yield* closeRecord(record, "missing");
                    yield* landingQueue.remove(record);
                    return false;
                  }
                  if (record.state === "discarded") {
                    yield* options.admit ?? Effect.void;
                    yield* closeRecord(record, "resolved");
                    return true;
                  }
                  const decision = yield* withRepositoryLock(
                    record.projectPath,
                    Effect.gen(function* () {
                      const inspected = yield* checkRetirement(record);
                      if (!inspected.removed) {
                        yield* keepRetiringSource(record, inspected.source);
                        yield* updateRecord(record, (current) => ({
                          ...current,
                          retiringSourceCommit: inspected.source,
                        }));
                      }
                      return inspected;
                    }),
                  );
                  const source = decision.source;
                  let target = decision.target;
                  if (decision.removed) yield* options.admit ?? Effect.void;
                  else {
                    yield* options.beforeRemoval ?? Effect.void;
                    // The first admission closes terminals, whose programs can still write files
                    // that the check then finds. The second finds a session that started since.
                    yield* options.admit ?? Effect.void;
                    const current = yield* checkRetirement(record);
                    if (current.removed || current.source !== source)
                      return yield* retainCheckout(
                        "retryable",
                        "The checkout changed while preparing cleanup. Retry with its current state.",
                      );
                    target = current.target;
                    yield* options.admit ?? Effect.void;
                    // No repository lock across user commands. Source and target
                    // remain locked against Cake operations, not external Git.
                    yield* removeCheckout(factsOf(record), options.lifecycle, "resolve");
                  }
                  const branch = `refs/heads/${record.branch}`;
                  // A configured remove command may have deleted the branch with the checkout.
                  if (!target)
                    yield* withRepositoryLock(
                      record.projectPath,
                      Effect.gen(function* () {
                        if (!(yield* revParseExists(record.projectPath, branch)))
                          yield* gitMutation(
                            record.projectPath,
                            "branch",
                            "--no-track",
                            record.branch,
                            source,
                          );
                      }),
                    );
                  yield* updateRecord(record, (current) => {
                    const closed = closedRecord(current, "resolved");
                    return target ? closed : { ...closed, keptSourceCommit: source };
                  });
                  yield* releaseRetiringSource(record);
                  // Checkout retirement is committed. A failed branch CAS is not a
                  // failure to retire it and must never delete the newer branch.
                  if (target)
                    yield* withRepositoryLock(
                      record.projectPath,
                      Effect.gen(function* () {
                        const registrations = yield* git(
                          record.projectPath,
                          "worktree",
                          "list",
                          "--porcelain",
                          "-z",
                        );
                        if (registrations.split("\0").includes(`branch ${branch}`)) return;
                        const current = yield* git(
                          record.projectPath,
                          "rev-parse",
                          "--verify",
                          `refs/heads/${record.baseBranch}`,
                        );
                        if (current.trim() !== target) return;
                        yield* gitMutation(record.projectPath, "update-ref", "-d", branch, source);
                      }),
                    ).pipe(
                      Effect.catch((error) =>
                        Effect.logWarning(
                          "Checkout retired; Cake kept the source branch because it could not delete the inspected revision",
                          error,
                        ),
                      ),
                    );
                  yield* landing.clearProposal(record);
                  yield* landingQueue.remove(record);
                  return true;
                }),
              ),
            );
            yield* publish(worktreePath);
            return retired;
          }),
        ),
      ),
      restoreResolved: (worktreePath, lifecycle) =>
        mapError(
          "ManagedWorktrees.restoreResolved",
          checkout
            .restoreResolved(worktreePath, lifecycle)
            .pipe(Effect.tap(() => publish(worktreePath))),
        ),
      proposeSquashMessage: (input) =>
        mapError("ManagedWorktrees.proposeSquashMessage", landing.proposeSquashMessage(input)),
      repositoryIdentity: (projectPath) =>
        mapError("ManagedWorktrees.repositoryIdentity", repositoryIdentity(projectPath)),
      batchTarget: (worktreePath) =>
        mapError("ManagedWorktrees.batchTarget", mergeBatches.batchTarget(worktreePath)),
      replayInBatch: (...input) =>
        mapError("ManagedWorktrees.replayInBatch", mergeBatches.replayInBatch(...input)),
      repairBatch: (...input) =>
        mapError("ManagedWorktrees.repairBatch", mergeBatches.repairBatch(...input)),
      recordCombinedCommit: (...input) =>
        mapError(
          "ManagedWorktrees.recordCombinedCommit",
          mergeBatches.recordCombinedCommit(...input),
        ),
      batchChanges: (...input) =>
        mapError("ManagedWorktrees.batchChanges", mergeBatches.batchChanges(...input)),
      checkOutBatch: (...input) =>
        mapError("ManagedWorktrees.checkOutBatch", mergeBatches.checkOutBatch(...input)),
      checkBatch: (...input) =>
        mapError("ManagedWorktrees.checkBatch", mergeBatches.checkBatch(...input)),
      resumeCheck: (...input) =>
        mapError("ManagedWorktrees.resumeCheck", mergeBatches.resumeCheck(...input)),
      stopCheck: mergeBatches.stopCheck,
      isComputerAwake: mergeBatches.isComputerAwake,
      keepCheckLogs: mergeBatches.keepCheckLogs,
      runInBatch: (...input) =>
        mapError("ManagedWorktrees.runInBatch", mergeBatches.runInBatch(...input)),
      runAfterMerge: (...input) =>
        mapError("ManagedWorktrees.runAfterMerge", mergeBatches.runAfterMerge(...input)),
      publishBatch: (...input) =>
        mapError("ManagedWorktrees.publishBatch", mergeBatches.publishBatch(...input)),
      recoverBatch: (...input) =>
        mapError("ManagedWorktrees.recoverBatch", mergeBatches.recoverBatch(...input)),
      discardBatch: Effect.fn("ManagedWorktrees.discardMergeBatch")((worktreePath, lifecycle) =>
        mapError(
          "ManagedWorktrees.discardBatch",
          Effect.gen(function* () {
            const record = (yield* Ref.get(recordsRef)).find(
              (entry) => entry.worktreePath === worktreePath,
            );
            if (!record || record.mergeBatch?.publishing) return;
            yield* withWorktreeLock(worktreePath, discard(record, false, lifecycle)).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Cake could not remove a merge queue checkout", {
                  worktreePath,
                  message: messageOf(error),
                }),
              ),
            );
            yield* mergeBatches.forget(worktreePath);
          }),
        ),
      ),
    });
    return service;
  }),
);
