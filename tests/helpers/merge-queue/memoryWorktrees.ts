import {
  Clock,
  DateTime,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Path,
  SubscriptionRef,
  Stream,
} from "effect";
import type { CheckoutRetentionKind } from "../../../src/contracts/worktrees/managed-worktree-cleanup-data";
import {
  isOpenWorktree,
  type MergePublication,
  type WorktreeRecord,
} from "../../../src/contracts/worktrees/managed-worktree-data";
import { ManagedWorktreeError } from "../../../src/contracts/worktrees/managed-worktrees-errors";
import type { WorktreeLandRequest } from "../../../src/contracts/worktrees/worktree-contract";
import { Git, GitError } from "../../../src/services/git/Git";
import { checkFailureIn } from "../../../src/services/worktrees/check-failure";
import { checkReportIn } from "../../../src/services/worktrees/check-report";
import { checkStepsOf } from "../../../src/services/worktrees/check-steps";
import { crashSummary } from "../../../src/services/worktrees/log-tail";
import {
  ManagedWorktrees,
  type MergeAuthorization,
  type MergeCheckCommand,
  type MergeCheckObserver,
  type MergeCheckResult,
  type PublishResult,
} from "../../../src/services/worktrees/ManagedWorktrees";
import { closedRecord } from "../../../src/services/worktrees/WorktreeLanding";
import { makeWorktreeLandingQueue } from "../../../src/services/worktrees/WorktreeLandingQueue";
import { unstubbed } from "../fakes/unstubbed";
import type { MergeCheckProcess } from "../../../src/services/worktrees/MergeCheckProcesses";
import type { MemoryChecks } from "./memoryChecks";
import type { MemoryRepository } from "./memoryRepository";

type Service = ManagedWorktrees["Service"];

/** A point in the work of the service at which a test can act, or let the step fail. */
export type WorktreeMoment =
  /** The queue reads where the target is. */
  | "readingTarget"
  /** Before the commits of a session are put on others. */
  | "replaying"
  /** A batch is about to merge, and the files of the target were read. */
  | "inspectingTarget"
  /** Permission was given, and nothing but Git is left to do. Failing here is Git refusing. */
  | "movingTarget"
  /** The target moved, and Cake did not save that yet. */
  | "recordingMerge"
  /** A merge outside the queue is ready, and did not ask for the last permission yet. */
  | "measuringLanding";

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const refuse = (message: string, retentionKind?: CheckoutRetentionKind) =>
  new ManagedWorktreeError({
    operation: "ManagedWorktrees.memory",
    message,
    ...(retentionKind ? { retentionKind } : null),
  });
const asRefusal = Effect.mapError((cause: unknown) =>
  cause instanceof ManagedWorktreeError ? cause : refuse(messageOf(cause)),
);
const without = <T extends object>(value: T, ...keys: ReadonlyArray<keyof T>): T => {
  const next = { ...value };
  for (const key of keys) Reflect.deleteProperty(next, key);
  return next;
};

/** Reads a unified diff as the old and the new text of each file. */
const readPatch = (patch: string) =>
  patch
    .split(/^(?=--- )/m)
    .filter((part) => part.startsWith("--- "))
    .map((part) => {
      const lines = part.split("\n");
      const body = lines.slice(2).filter((line) => /^[ +-]/.test(line));
      const side = (mark: string) =>
        body
          .filter((line) => line[0] === " " || line[0] === mark)
          .map((line) => `${line.slice(1)}\n`)
          .join("");
      return { file: (lines[1] ?? "").replace(/^\+\+\+ b\//, ""), old: side("-"), next: side("+") };
    });

/** The few facts that `createCheckout` asks Git for before it makes a branch. */
const planningGit = (repository: MemoryRepository) => {
  const answer = (cwd: string, args: ReadonlyArray<string>) => {
    const checkout = repository.checkoutOf(cwd) ?? repository.root;
    const [command, option = "", ...rest] = args;
    if (command === "worktree") return "";
    if (command !== "rev-parse") return undefined;
    if (option === "--show-prefix")
      return cwd === checkout ? "" : `${cwd.slice(checkout.length + 1)}/`;
    if (option === "--abbrev-ref") return repository.branchOf(checkout) ?? "HEAD";
    if (option === "HEAD") return repository.head(checkout);
    const branch = (option === "--verify" ? (rest.at(-1) ?? "") : option).replace(
      "refs/heads/",
      "",
    );
    return repository.hasBranch(branch) ? repository.branchTip(branch) : undefined;
  };
  return Git.of({
    run: (cwd, args) =>
      Effect.suspend(() => {
        const result = answer(cwd, args);
        return result === undefined
          ? Effect.fail(
              new GitError({
                operation: args.join(" "),
                workingDirectory: cwd,
                message: `No answer to git ${args.join(" ")}`,
              }),
            )
          : Effect.succeed(result);
      }),
  });
};

/**
 * `ManagedWorktrees` over a repository of plain data, so that tests of the merge queue start no
 * process. `tests/integration/managed-worktrees-contract.test.ts` holds it to what the real one
 * does. It does not know squash merges, setup commands or counted lines.
 */
export const memoryWorktrees = (
  repository: MemoryRepository,
  {
    checks,
    at = () => Effect.void,
    isElsewhere = () => false,
  }: {
    readonly checks: MemoryChecks;
    readonly at?: (moment: WorktreeMoment) => Effect.Effect<void, ManagedWorktreeError>;
    /** Whether a project belongs to a repository of its own. */
    readonly isElsewhere?: (projectPath: string) => boolean;
  },
) =>
  Layer.effect(
    ManagedWorktrees,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const identity = path.join(repository.root, ".git");
      const landing = yield* makeWorktreeLandingQueue(() => Effect.succeed(identity));

      const find = (worktreePath: string) =>
        repository.records.find((item) => item.worktreePath === worktreePath);
      const need = (worktreePath: string) =>
        Effect.suspend(() => {
          const record = find(worktreePath);
          return record
            ? Effect.succeed(record)
            : Effect.fail(refuse(`Cake could not find the worktree ${worktreePath}`));
        });
      const needOpen = (worktreePath: string) =>
        need(worktreePath).pipe(
          Effect.filterOrFail(isOpenWorktree, () =>
            refuse("The worktree is unavailable or already resolved; no landing was replayed"),
          ),
        );
      const change = (worktreePath: string, next: (record: WorktreeRecord) => WorktreeRecord) => {
        repository.records = repository.records.map((record) =>
          record.worktreePath === worktreePath ? next(record) : record,
        );
      };
      const checkoutOf = (record: WorktreeRecord) => record.checkoutPath ?? record.worktreePath;
      const targetOf = ({ baseBranch }: WorktreeRecord) => repository.branchTip(baseBranch);
      const isClean = (checkout: string) => repository.status(checkout).length === 0;
      const newCommits = (record: WorktreeRecord, source: string) =>
        repository.missingFrom(
          source,
          targetOf(record),
          ...(record.landedSourceCommit ? [record.landedSourceCommit] : []),
        );

      const createCheckout: Service["createCheckout"] = (projectPath, prepare) =>
        Effect.gen(function* () {
          const plan = yield* prepare(repository.root, projectPath, repository.records).pipe(
            Effect.provideService(Git, planningGit(repository)),
            Effect.provideService(Path.Path, path),
            Effect.provideService(
              FileSystem.FileSystem,
              FileSystem.makeNoop({
                exists: (file) => Effect.sync(() => repository.checkoutOf(file) !== undefined),
              }),
            ),
          );
          repository.addBranch(plan.branch, plan.baseCommit);
          repository.addCheckout(plan.checkoutPath, plan.branch);
          const record: WorktreeRecord = {
            projectPath: plan.projectPath,
            worktreePath: path.join(plan.checkoutPath, plan.projectSubpath),
            branch: plan.branch,
            baseBranch: plan.baseBranch,
            baseCommit: plan.baseCommit,
            state: "active",
            createdAt: DateTime.formatIso(yield* DateTime.now),
            ...(plan.projectSubpath ? { checkoutPath: plan.checkoutPath } : null),
            ...(plan.mergeBatch ? { mergeBatch: {} } : null),
            ...(plan.parentWorktreePath ? { parentWorktreePath: plan.parentWorktreePath } : null),
          };
          repository.records = [...repository.records, record];
          return record;
        });

      const headState: Service["headState"] = (worktreePath) =>
        Effect.sync(() => {
          const record = find(worktreePath);
          if (!record || !isOpenWorktree(record)) return undefined;
          const checkout = checkoutOf(record);
          if (!repository.exists(checkout)) return undefined;
          return {
            head: repository.head(checkout),
            changedFiles: repository.status(checkout),
            merging: false,
            rebasing: repository.rebaseIn(checkout) !== undefined,
          };
        });
      const status: Service["status"] = (worktreePath) =>
        Effect.gen(function* () {
          const record = find(worktreePath);
          const state = yield* headState(worktreePath);
          if (!record || !state) return undefined;
          const target = targetOf(record);
          const turn = yield* landing.landingState(record).pipe(asRefusal);
          return {
            record,
            targetBranch: record.baseBranch,
            dirtyCount: state.changedFiles.length,
            aheadCount: newCommits(record, state.head).length,
            behindCount: repository.missingFrom(target, state.head).length,
            merged: record.state === "landed" || repository.contains(target, state.head),
            targetDirty: !isClean(repository.root),
            targetOnBranch: repository.branchOf(repository.root) === record.baseBranch,
            merging: false,
            rebasing: state.rebasing,
            squashMessageReady: false,
            ...(turn
              ? {
                  landingState: turn.state,
                  landingOperationId: turn.operationId,
                  ...(turn.state === "queued" ? { landingQueuePosition: turn.position } : null),
                }
              : record.pendingLandingOperationId
                ? { landingOperationId: record.pendingLandingOperationId }
                : null),
          };
        });

      /** Replays the branch of a worktree where it is. Returns the files in conflict. */
      const rebaseOntoTarget = Effect.fnUntraced(function* (record: WorktreeRecord) {
        const target = targetOf(record);
        const result = repository.rebase(checkoutOf(record), target, record.landedSourceCommit);
        if (result.tip === undefined && !result.conflicts)
          return yield* Effect.die("A merge of a branch with merge commits needs real Git");
        if (record.landedSourceCommit)
          change(record.worktreePath, (current) =>
            result.tip === undefined
              ? { ...current, pendingLandedSourceCommit: target }
              : { ...current, landedSourceCommit: target },
          );
        return result.tip === undefined ? result.conflicts : undefined;
      });
      const rebase: Service["rebase"] = (worktreePath) =>
        Effect.gen(function* () {
          const record = yield* needOpen(worktreePath);
          const checkout = checkoutOf(record);
          const paused = repository.rebaseIn(checkout);
          if (paused) return { outcome: "resolving" as const, files: paused.conflicts };
          if (!isClean(checkout))
            return yield* refuse(
              "The worktree has uncommitted changes. Commit or discard them first.",
            );
          if (repository.contains(repository.head(checkout), targetOf(record)))
            return { outcome: "rebased" as const };
          const files = yield* rebaseOntoTarget(record);
          return files ? { outcome: "resolving" as const, files } : { outcome: "rebased" as const };
        });

      const landNow = Effect.fnUntraced(function* (
        worktreePath: string,
        operationId: string,
        request: Extract<WorktreeLandRequest, { strategy: "preserve" }>,
        authorize: Effect.Effect<void, ManagedWorktreeError>,
        whilePermitted: NonNullable<Parameters<Service["land"]>[5]>,
      ) {
        const expected = request.expectedSourceCommit;
        change(worktreePath, (current) =>
          expected
            ? { ...current, pendingAutomaticLanding: true, pendingStrategy: "preserve" }
            : without(current, "pendingAutomaticLanding"),
        );
        const record = yield* needOpen(worktreePath);
        const checkout = checkoutOf(record);
        const { root } = repository;
        const conflictIn = (files: ReadonlyArray<string>) => {
          change(worktreePath, (current) => ({ ...current, pendingStrategy: "preserve" }));
          return {
            outcome: "resolving" as const,
            files,
            ...(expected
              ? { repairFingerprint: JSON.stringify([expected, targetOf(record), files]) }
              : null),
          };
        };
        if (expected && repository.head(checkout) !== expected)
          return yield* refuse("Merge readiness is stale: HEAD changed after validation");
        const paused = repository.rebaseIn(checkout);
        if (paused) return conflictIn(paused.conflicts);
        if (!isClean(checkout))
          return yield* refuse(
            "The worktree has uncommitted changes. Commit or discard them first.",
          );
        if (repository.branchOf(root) !== record.baseBranch)
          return yield* refuse(`Switch the landing target back to "${record.baseBranch}" first.`);
        if (!isClean(root) && !request.allowDirtyTarget)
          return yield* refuse(
            "The landing target has uncommitted changes. Commit or stash them first.",
          );
        const automaticReceipt =
          expected && request.automaticSessionId
            ? { operationId, sessionId: request.automaticSessionId, commit: expected }
            : undefined;
        const close = (commit: string) =>
          change(worktreePath, (current) =>
            closedRecord(current, "landed", { source: commit, target: commit, automaticReceipt }),
          );
        const source = repository.head(checkout);
        if (!newCommits(record, source).length) {
          change(worktreePath, (current) =>
            closedRecord(current, "landed", { source, target: targetOf(record), automaticReceipt }),
          );
          return { outcome: "landed" as const, ...(expected ? { commit: expected } : null) };
        }
        const target = targetOf(record);
        const base = repository.mergeBase(target, source);
        const conflicts = yield* rebaseOntoTarget(record);
        if (conflicts) return conflictIn(conflicts);
        const rebased = repository.head(checkout);
        if (expected && rebased !== expected) {
          const onTarget = new Set(repository.changedFiles(base, target));
          if (repository.changedFiles(base, expected).some((file) => onTarget.has(file))) {
            change(worktreePath, (current) => ({ ...current, pendingStrategy: "preserve" }));
            return { outcome: "revalidation-required" as const, commit: rebased };
          }
          yield* authorize;
        }
        yield* at("measuringLanding");
        yield* whilePermitted(
          at("movingTarget").pipe(
            Effect.andThen(
              Effect.sync(() => {
                repository.advance(root, rebased);
                close(rebased);
              }),
            ),
            Effect.uninterruptible,
          ),
        );
        return { outcome: "landed" as const, commit: rebased };
      });
      const land: Service["land"] = (
        worktreePath,
        operationId,
        request,
        onProgress,
        authorize = Effect.void,
        whilePermitted = (transition) => transition,
      ) =>
        Effect.gen(function* () {
          if (request.strategy !== "preserve")
            return yield* unstubbed("ManagedWorktrees.land with a squash");
          const record = yield* needOpen(worktreePath);
          return yield* Effect.acquireUseRelease(
            landing.acquireLanding(record, operationId, undefined, false),
            () =>
              Effect.gen(function* () {
                yield* landing.acquireLanding(record, operationId, onProgress?.("queued"));
                yield* onProgress?.("landing") ?? Effect.void;
                yield* authorize;
                const outcome = yield* landNow(
                  worktreePath,
                  operationId,
                  request,
                  authorize,
                  whilePermitted,
                );
                if (outcome.outcome !== "landed")
                  change(worktreePath, (current) => ({
                    ...current,
                    pendingLandingOperationId: operationId,
                  }));
                return outcome;
              }),
            () => landing.cancelLandingInternal(record, operationId, false).pipe(Effect.ignore),
          );
        }).pipe(asRefusal);

      const cleanupResolved: Service["cleanupResolved"] = (worktreePath, options) =>
        Effect.gen(function* () {
          const record = find(worktreePath);
          if (!record || !isOpenWorktree(record)) return false;
          const checkout = checkoutOf(record);
          const check = Effect.gen(function* () {
            const current = find(worktreePath) ?? record;
            if (
              current.pendingStrategy ||
              (yield* landing.landingState(record).pipe(asRefusal)) ||
              repository.records.some((item) =>
                item.mergeBatch?.publishing?.members.some(
                  (member) => member.worktreePath === worktreePath,
                ),
              )
            )
              return yield* refuse(
                "Finish or cancel the pending landing before retrying cleanup.",
                "protected",
              );
            if (repository.branchOf(checkout) !== record.branch)
              return yield* refuse(
                `The checkout is not on its branch. Switch it back to ${record.branch} before retrying cleanup.`,
                "protected",
              );
            const changed = repository.status(checkout);
            if (changed.length)
              return yield* refuse(
                `The checkout has uncommitted changes or untracked files: ${changed.join(", ")}. Commit or move them before retrying cleanup.`,
                "protected",
              );
            return repository.head(checkout);
          });
          yield* check;
          yield* options.beforeRemoval ?? Effect.void;
          yield* options.admit ?? Effect.void;
          const source = yield* check;
          const landed = record.landedTargetCommit;
          const merged =
            repository.contains(targetOf(record), source) ||
            (record.state === "landed" &&
              landed !== undefined &&
              repository.contains(targetOf(record), landed) &&
              newCommits(record, source).length === 0);
          repository.removeCheckout(checkout);
          if (merged) repository.deleteBranch(record.branch);
          change(worktreePath, (current) => ({
            ...closedRecord(current, "resolved"),
            ...(merged ? null : { keptSourceCommit: source }),
          }));
          yield* landing.remove(record).pipe(Effect.ignore);
          return true;
        });

      const replayInBatch: Service["replayInBatch"] = (batchPath, source, onto) =>
        Effect.gen(function* () {
          yield* at("replaying");
          yield* need(batchPath);
          const { landedSourceCommit } = yield* need(source.worktreePath);
          const result = repository.replay(source.commit, onto, landedSourceCommit);
          if (result.tip !== undefined) return { tip: result.tip };
          return result.conflicts ? { conflicts: result.conflicts } : {};
        });
      const repairBatch: Service["repairBatch"] = (batchPath, onto, repair, message) =>
        Effect.gen(function* () {
          yield* need(batchPath);
          if ("commit" in repair && !repository.contains(repair.commit, repair.from))
            return yield* refuse(`The repair ${repair.commit} is not built on ${repair.from}.`);
          let tip: string;
          if ("commit" in repair) {
            const moved = repository.transplant(repair.from, repair.commit, onto, message);
            if (moved.tip === undefined)
              return yield* refuse(`error: patch failed: ${moved.conflicts.join(", ")}`);
            tip = moved.tip;
          } else {
            const files = repository.filesOf(onto);
            const next: Record<string, string> = {};
            for (const { file, old, next: text } of readPatch(repair.patch)) {
              const content = files.get(file);
              if (!content?.includes(old)) return yield* refuse(`error: patch failed: ${file}`);
              next[file] = content.replace(old, () => text);
            }
            tip = repository.addCommit(message, onto, next);
          }
          if (!repository.changedFiles(onto, tip).length)
            return yield* refuse("The repair changed nothing.");
          return tip;
        });

      /** Puts a checkout on a commit, without what an earlier check left behind. */
      const checkOutFor = (batchPath: string, commit: string, parts: MergeCheckCommand["parts"]) =>
        Effect.map(need(batchPath), (record) => {
          const checkout = checkoutOf(record);
          const goesOn =
            parts?.every(({ step }) => step > 0) && repository.head(checkout) === commit;
          if (!goesOn) repository.detach(commit, checkout);
        });
      const chosenSteps = ({ script, parts }: MergeCheckCommand) => {
        const steps = checkStepsOf(script);
        return steps?.only(parts ?? steps.commands.map((_, step) => ({ step })));
      };
      const failureMessage = (summary: string, logPath: string) =>
        [
          `The worktree check command ${summary}.`,
          ...(checks.logs.get(logPath)?.trim()
            ? [`Last output:\n${checks.logs.get(logPath)?.trim()}`]
            : []),
          `Full log: ${logPath}`,
        ].join("\n");

      const follow = Effect.fnUntraced(function* (
        process: MergeCheckProcess,
        command: MergeCheckCommand,
        observer: MergeCheckObserver,
      ): Effect.fn.Return<MergeCheckResult | undefined> {
        const check = checks.find(process);
        if (!check) return undefined;
        let seen = 0;
        const told = new Map<number, string>();
        const look = Effect.gen(function* () {
          const started = check.marks.slice(seen);
          seen += started.length;
          for (const [position, at] of started) yield* observer.stepStarted(position, at);
          for (const [position, text] of check.reports) {
            const report = checkReportIn(text);
            if (!report || told.get(position) === text) continue;
            told.set(position, text);
            yield* observer.reported(position, report);
          }
        });
        // A new observer replays every mark, including those made while Cake was closed.
        yield* SubscriptionRef.changes(check.progress).pipe(
          Stream.takeUntil((step) => step === "ended"),
          Stream.runForEach(() => look),
        );
        const end = yield* Deferred.await(check.ended);
        if (!end) return undefined;
        const { endedAt, exitCode, slept } = end;
        if (end.reason === "exit" && exitCode === 0) return { passed: true, endedAt };
        const logPath = process.stepLogs?.[check.marks.at(-1)?.[0] ?? 0] ?? process.logPath;
        const crash = crashSummary(exitCode);
        const [reason, summary] =
          end.reason === "timeout"
            ? (["timeout", "timed out and was stopped"] as const)
            : crash
              ? (["crash", crash] as const)
              : (["exit", `failed with exit code ${exitCode}`] as const);
        const failedStep = chosenSteps(command)?.steps[check.marks.length];
        return {
          passed: false,
          reason: slept ? "sleep" : reason,
          message: failureMessage(
            slept ? `${summary}, and the computer slept while it ran` : summary,
            logPath,
          ),
          logPath,
          endedAt,
          ...(end.reason === "exit" ? { exitCode } : null),
          ...(slept ? { slept } : checkFailureIn(checks.logs.get(logPath) ?? "", false)),
          ...(failedStep === undefined ? null : { failedStep }),
          ...(check.note === undefined ? null : { failureNote: check.note }),
        };
      });
      const startCheck = Effect.fnUntraced(function* <E>(
        batchPath: string,
        commit: string,
        request: Pick<
          Parameters<MemoryChecks["start"]>[0],
          "commands" | "logs" | "timeoutSeconds"
        > & {
          readonly note?: string | undefined;
          readonly retry?: boolean | undefined;
          readonly save: (process: MergeCheckProcess) => Effect.Effect<void, E>;
        },
      ) {
        const record = yield* need(batchPath);
        const checkout = checkoutOf(record);
        return yield* checks.start({
          ...request,
          note: request.note,
          retry: request.retry === true,
          directory: record.worktreePath,
          commit,
          files: () => repository.filesIn(checkout),
          make: (files) => repository.write(checkout, files),
        });
      });
      const checkBatch: Service["checkBatch"] = (batchPath, commit, command, observer) =>
        Effect.gen(function* () {
          if (!command.checkedOut) yield* checkOutFor(batchPath, commit, command.parts);
          const chosen = chosenSteps(command);
          const commands = chosen?.commands ?? [command.parts?.[0]?.command ?? command.script];
          const logOf = (position: number) =>
            `/logs/merge-batches/${command.batchId}/${command.runId}-${position + 1}.log`;
          const logs = [
            logOf(0),
            ...commands.slice(1).map((_, index) => logOf(index + 1)),
          ] as const;
          yield* observer.started(logs, chosen?.commands);
          const started = yield* startCheck(batchPath, commit, {
            commands,
            logs,
            timeoutSeconds: command.timeoutSeconds,
            note: command.failureNote,
            retry: command.retry,
            save: observer.save,
          }).pipe(Effect.result);
          if (started._tag === "Failure") {
            const message = failureMessage(`could not start: ${started.failure.message}`, logs[0]);
            checks.writeLog(logs[0], `${started.failure.message}\n`);
            return { passed: false, reason: "start", message, logPath: logs[0] };
          }
          const endedBySignal = ({ marks }: typeof started.success) => {
            const logPath = logs[marks.at(-1)?.[0] ?? 0] ?? logs[0];
            return { message: failureMessage("was ended by a signal", logPath), logPath };
          };
          return (
            (yield* follow(started.success.process, command, observer)) ?? {
              passed: false,
              reason: "crash",
              ...endedBySignal(started.success),
            }
          );
        });
      const runInBatch: Service["runInBatch"] = (batchPath, commit, { script, timeoutSeconds }) =>
        Effect.gen(function* () {
          yield* checkOutFor(batchPath, commit, undefined);
          const log = `/logs/merge-check-${commit.slice(0, 12)}-${crypto.randomUUID()}.log`;
          const { process, ended } = yield* startCheck(batchPath, commit, {
            commands: [script],
            logs: [log],
            timeoutSeconds,
            save: () => Effect.void,
          });
          const end = yield* Deferred.await(ended).pipe(
            Effect.onInterrupt(() => checks.kill(process)),
          );
          if (end?.reason === "exit" && end.exitCode === 0)
            return {
              passed: true,
              output: `Passed.\n${checks.logs.get(log) ?? ""}\nFull log: ${log}`,
            };
          const { failedTests, error } = checkFailureIn(checks.logs.get(log) ?? "", false);
          return {
            passed: false,
            reason: end?.reason === "exit" ? "exit" : "timeout",
            output: failureMessage(
              end?.reason === "exit"
                ? `failed with exit code ${end.exitCode}`
                : "timed out and was stopped",
              log,
            ),
            failedTests,
            error,
          };
        });

      const runAfterMerge: Service["runAfterMerge"] = (request) =>
        Effect.gen(function* () {
          const head = repository.branchOf(repository.root);
          if (head !== request.targetBranch)
            return yield* refuse(
              `${request.projectPath} is on ${head} and not on ${request.targetBranch}, so the command was not run.`,
            );
          const log = `/logs/after-merge-${crypto.randomUUID()}.log`;
          const started = yield* checks.start({
            directory: request.projectPath,
            commit: repository.head(repository.root),
            files: () => repository.filesIn(repository.root),
            make: (files) => repository.write(repository.root, files),
            commands: [request.script],
            logs: [log],
            timeoutSeconds: request.timeoutSeconds,
            note: undefined,
            retry: false,
            save: () => Effect.void,
          });
          const end = yield* Deferred.await(started.ended).pipe(
            Effect.onInterrupt(() => checks.kill(started.process)),
          );
          return end?.reason === "exit" && end.exitCode === 0
            ? { passed: true, output: "Passed." }
            : {
                passed: false,
                reason: end?.reason === "exit" ? "exit" : "timeout",
                output: failureMessage(`failed with exit code ${end?.exitCode}`, log),
              };
        });

      const setPublishing = (batchPath: string, publishing: MergePublication | undefined) =>
        change(batchPath, (record) => ({
          ...record,
          mergeBatch: publishing ? { publishing } : {},
        }));
      const writeReceipts = (batchPath: string, { members }: MergePublication) => {
        setPublishing(batchPath, undefined);
        for (const member of members)
          change(member.worktreePath, (record) => ({
            ...closedRecord(record, "landed", {
              source: member.source,
              target: member.landed,
              automaticReceipt: {
                operationId: member.operationId,
                sessionId: member.sessionId,
                commit: member.source,
                resolutionAuthorized: true,
              },
            }),
            resolveAfterLanding: true,
          }));
      };
      /** Same admission as every other landing in the repository. */
      const admitted = <A, E>(record: WorktreeRecord, effect: Effect.Effect<A, E>) => {
        const operationId = `merge-batch:${record.branch}`;
        return Effect.acquireUseRelease(
          landing.acquireLanding(record, operationId, undefined, false),
          () => landing.acquireLanding(record, operationId).pipe(Effect.andThen(effect)),
          () => landing.cancelLandingInternal(record, operationId, false).pipe(Effect.ignore),
        ).pipe(asRefusal);
      };
      const isReadyAt = (branch: string, commit: string) =>
        repository.branchOf(repository.root) === branch && repository.head() === commit;
      const publishBatch = (
        batchPath: string,
        publication: MergePublication,
        authorization: MergeAuthorization,
      ) =>
        Effect.gen(function* () {
          const record = yield* need(batchPath);
          const { root } = repository;
          const branch = record.baseBranch;
          const { from, commit, startedBy } = publication;
          const wanted =
            startedBy && startedBy.by !== "manager" && startedBy.mergeNow
              ? "The user chose to merge this now"
              : "The work passed its check";
          const publish = Effect.gen(function* (): Effect.fn.Return<
            PublishResult,
            Effect.Error<MergeAuthorization["stands"]>
          > {
            if (repository.branchTip(branch) !== from) return { outcome: "changed" };
            yield* at("inspectingTarget");
            if (commit !== from) {
              const current = repository.branchOf(root);
              if (current !== branch)
                return {
                  outcome: "blocked",
                  obstacle: "target-branch",
                  summary: `Waiting for ${branch}`,
                  detail: `${wanted}, but Cake cannot merge it into ${branch}, because ${root} is on ${current}.`,
                  fix: `Switch ${root} back to ${branch}.`,
                };
              const local = new Set(repository.status(root));
              const files = repository.changedFiles(from, commit).filter((file) => local.has(file));
              if (files.length)
                return {
                  outcome: "blocked",
                  obstacle: "local-changes",
                  summary: `Waiting for ${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`,
                  detail: `${wanted}, but it changes files that are not committed in ${root}: ${files.join(", ")}. Merging would write over them.`,
                  fix: `Commit ${files.length > 1 ? "these files" : "this file"} or move ${files.length > 1 ? "them" : "it"} away.`,
                };
            }
            const transition = Effect.gen(function* (): Effect.fn.Return<
              PublishResult,
              Effect.Error<MergeAuthorization["stands"]>
            > {
              if (commit !== from) setPublishing(batchPath, publication);
              if (
                !(yield* authorization.stands) ||
                (commit === from ? repository.branchTip(branch) !== from : !isReadyAt(branch, from))
              ) {
                setPublishing(batchPath, undefined);
                return { outcome: "changed" };
              }
              if (commit !== from) {
                const moving = yield* at("movingTarget").pipe(Effect.result);
                if (moving._tag === "Failure") {
                  setPublishing(batchPath, undefined);
                  return {
                    outcome: "blocked",
                    obstacle: "git-refused",
                    summary: "Waiting for the main checkout",
                    detail: `${wanted}, but Git could not merge it into ${root}: ${moving.failure.message}`,
                  };
                }
                repository.advance(root, commit);
              }
              yield* at("recordingMerge");
              writeReceipts(batchPath, publication);
              return { outcome: "landed" };
            });
            const result = yield* authorization.whileSwitchHeld(
              transition.pipe(Effect.uninterruptible),
            );
            // Git and the disk take time here, so whoever waited for the switch goes on first.
            yield* Effect.yieldNow;
            return result;
          });
          return yield* admitted(record, publish);
        });
      const recoverBatch: Service["recoverBatch"] = (batchPath, authorization) =>
        Effect.gen(function* () {
          const record = yield* need(batchPath);
          const publication = record.mergeBatch?.publishing;
          if (!publication) return;
          const { from, commit } = publication;
          const branch = record.baseBranch;
          const recover = Effect.gen(function* () {
            if (repository.contains(repository.branchTip(branch), commit)) {
              yield* at("recordingMerge");
              return writeReceipts(batchPath, publication);
            }
            const finish = Effect.gen(function* () {
              if (!(yield* authorization.stands) || !isReadyAt(branch, from)) return false;
              yield* at("movingTarget");
              repository.advance(repository.root, commit);
              yield* at("recordingMerge");
              writeReceipts(batchPath, publication);
              return true;
            });
            if (isReadyAt(branch, from) && (yield* authorization.whileSwitchHeld(finish))) return;
            const current = repository.branchOf(repository.root);
            if (current !== branch)
              return yield* refuse(
                `${repository.root} is on ${current}. Switch it back to ${branch}, so that Cake can take back the unfinished merge.`,
              );
            setPublishing(batchPath, undefined);
          });
          yield* admitted(record, recover.pipe(Effect.uninterruptible));
        });

      return ManagedWorktrees.of({
        records: () => Effect.sync(() => [...repository.records]),
        observeLandingQueue: landing.observe,
        observe: () => Stream.never,
        createCheckout,
        awaitSetup: () => Effect.void,
        status,
        headState,
        prepareLanding: (worktreePath, operationId) =>
          needOpen(worktreePath).pipe(
            Effect.flatMap((record) =>
              landing.acquireLanding(record, operationId, undefined, false),
            ),
            asRefusal,
          ),
        releaseLanding: (worktreePath, operationId) =>
          need(worktreePath).pipe(
            Effect.flatMap((record) => landing.cancelLandingInternal(record, operationId, false)),
            Effect.asVoid,
            asRefusal,
          ),
        setResolveAfterLanding: (worktreePath, enabled, automaticOperationId) =>
          Effect.gen(function* () {
            const record = yield* need(worktreePath);
            const receipt = record.automaticLandingReceipt;
            if (
              automaticOperationId &&
              (record.state !== "landed" || receipt?.operationId !== automaticOperationId)
            )
              return yield* refuse("Confirmed automatic landing receipt no longer matches");
            const changed = receipt && without(receipt, "resolutionAuthorized");
            change(worktreePath, (current) => ({
              ...without(current, "resolveAfterLanding"),
              ...(enabled ? { resolveAfterLanding: true } : null),
              ...(changed
                ? {
                    automaticLandingReceipt:
                      enabled && automaticOperationId
                        ? { ...changed, resolutionAuthorized: true as const }
                        : changed,
                  }
                : null),
            }));
          }),
        land,
        cancelLanding: () => unstubbed("ManagedWorktrees.cancelLanding"),
        rebase,
        undoCreation: () => unstubbed("ManagedWorktrees.undoCreation"),
        discard: () => unstubbed("ManagedWorktrees.discard"),
        cleanupResolved,
        inspectResolvedCleanup: () => unstubbed("ManagedWorktrees.inspectResolvedCleanup"),
        restoreResolved: () => unstubbed("ManagedWorktrees.restoreResolved"),
        proposeSquashMessage: () => unstubbed("ManagedWorktrees.proposeSquashMessage"),
        repositoryIdentity: (projectPath) =>
          Effect.sync(() => (isElsewhere(projectPath) ? path.join(projectPath, ".git") : identity)),
        batchTarget: (worktreePath) =>
          Effect.gen(function* () {
            yield* at("readingTarget");
            const record = yield* need(worktreePath);
            return { path: repository.root, branch: record.baseBranch, commit: targetOf(record) };
          }),
        replayInBatch,
        repairBatch,
        batchChanges: (batchPath, from, to) =>
          need(batchPath).pipe(
            Effect.map(() =>
              repository
                .changedFiles(from, to)
                .map((file) => `${file} | 1 +`)
                .join("\n"),
            ),
          ),
        recordCombinedCommit: (worktreePath, commit) =>
          need(worktreePath).pipe(
            Effect.map(({ combinedCommits = [] }) => {
              if (combinedCommits.includes(commit)) return;
              change(worktreePath, (record) => ({
                ...record,
                combinedCommits: [...combinedCommits, commit],
              }));
            }),
          ),
        checkOutBatch: checkOutFor,
        checkBatch,
        resumeCheck: follow,
        stopCheck: checks.kill,
        // The logs of a test go away with it.
        keepCheckLogs: () => Effect.void,
        runInBatch,
        runAfterMerge,
        publishBatch,
        recoverBatch,
        discardBatch: (batchPath) =>
          Effect.sync(() => {
            const record = find(batchPath);
            if (!record || record.mergeBatch?.publishing) return;
            repository.removeCheckout(checkoutOf(record));
            repository.deleteBranch(record.branch);
            repository.records = repository.records.filter((item) => item !== record);
          }),
      });
    }),
  ).pipe(Layer.provide(Path.layer));
