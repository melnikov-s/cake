import { Cause, Effect, Schedule, Struct } from "effect";
import type { MergeRecheck } from "../../contracts/worktrees/merge-manager";
import type { MergeStepDecision } from "../../contracts/worktrees/merge-queue-history";
import {
  MergeQueueStorage,
  type FailedMergeCheck,
  type KnownMergeCheck,
  type RunningMergeBatch,
  type RunningMergeCheck,
} from "../../services/storage/MergeQueueStorage";
import { checkStepsOf, type CheckPart } from "../../services/worktrees/check-steps";
import {
  ManagedWorktrees,
  type MergeCheckObserver,
  type MergeCheckResult,
} from "../../services/worktrees/ManagedWorktrees";
import type { WhenUncertain } from "../../services/worktrees/MergeCheckProcesses";
import type { CheckedCommit } from "../../services/worktrees/WorktreeLandingCoordinator";
import * as history from "./mergeBatchHistory";

/** How often a check runs if it fails each time while the computer sleeps. */
export const RUNS_WITH_SLEEP = 3;

/** One project's part of the check of a combined commit. */
export interface CheckSubject {
  readonly projectPath: string;
  readonly checkout: string;
  readonly check: { readonly script: string; readonly timeoutSeconds: number };
  readonly commit: string;
  /** Where the target was when the commit was made. */
  readonly target: string;
  readonly sessionIds: ReadonlyArray<string>;
  /** The declarations in it, with their commands. */
  readonly members: RunningMergeCheck["members"];
}
export type FailedCheck = FailedMergeCheck;
/**
 * Whether a repair of the first failure did not help. Another step is another failure, and so are
 * other tests in the same step. If the output does not name all of them, nobody can tell, and the
 * session that already knows this step goes on.
 */
export const isSameFailure = (before: FailedCheck, now: FailedCheck) => {
  if (before.step !== now.step || before.run?.projectPath !== now.run?.projectPath) return false;
  const [earlier, later] = [before.failedTests, now.failedTests];
  if (!earlier?.names.length || !later?.names.length) return true;
  return (
    Boolean(earlier.partial || later.partial) ||
    later.names.some((name) => earlier.names.includes(name))
  );
};
/** What the agent of the batch decided for this commit, by the project that leaves it out. */
export interface CheckPlan extends MergeRecheck {
  readonly projectPath: string;
}

interface Known extends Pick<KnownMergeCheck, "projectPath" | "script" | "commit" | "target"> {
  readonly results: Array<KnownMergeCheck["results"][number]>;
  /** What failed in a step on this commit, by name. */
  readonly failures: Map<number, ReadonlyArray<string>>;
  /** The last run failed, and nothing has followed from that yet. */
  open?: FailedCheck;
  /** The plan whose decisions `results` has. */
  plan?: CheckPlan;
  /** The last word on this commit, unless somebody decides to check it again. */
  verdict?: FailedCheck;
}
type CheckRun = Omit<RunningMergeCheck, "process">;

export const stepsOf = (script: string) => checkStepsOf(script)?.commands ?? [script];

/**
 * The checks of one batch, and what they showed. A result belongs to the exact commit, command and
 * project that it came from. A commit passes once every step of the command counts for it: it
 * passed there, or the agent of the batch decided that an earlier result still counts.
 *
 * A running check outlives Cake. It and all results are saved, so `saved` can be those of an earlier
 * run of Cake.
 */
export const makeBatchChecks = Effect.fn("MergeBatchChecks.make")(function* <S>(
  batchId: string,
  saved: Pick<RunningMergeBatch, "checked" | "check">,
  {
    onStart,
    whenUncertain,
  }: { readonly onStart: Effect.Effect<void, never, S>; readonly whenUncertain: WhenUncertain },
) {
  const worktrees = yield* ManagedWorktrees;
  const storage = yield* MergeQueueStorage;
  const keyOf = (projectPath: string, script: string, commit: string) =>
    `${projectPath}\0${script}\0${commit}`;
  const known = new Map<string, Known>(
    saved.checked.map((item) => [
      keyOf(item.projectPath, item.script, item.commit),
      { ...item, results: [...item.results], failures: new Map(item.failures) },
    ]),
  );
  /** The only check that may run. It has a process from just before it starts. */
  let current: (CheckRun & Partial<RunningMergeCheck>) | undefined = saved.check;

  const save = Effect.suspend(() => {
    const check = current?.process ? { ...current, process: current.process } : undefined;
    const checked = [...known.values()].map(({ plan: _, failures, ...item }) => ({
      ...item,
      results: [...item.results],
      failures: [...failures],
    }));
    return history.saveRunning(batchId, (batch) => ({
      ...Struct.omit(batch, ["check"]),
      checked,
      ...(check ? { check } : null),
    }));
  }).pipe(Effect.provideService(MergeQueueStorage, storage));
  /** What is not saved is only done again after a restart. */
  const keep = save.pipe(Effect.ignore({ log: "Warn" }));

  const entryOf = ({
    projectPath,
    script,
    commit,
    target,
  }: Pick<Known, "projectPath" | "script" | "commit" | "target">) => {
    const key = keyOf(projectPath, script, commit);
    const entry: Known = known.get(key) ?? {
      projectPath,
      script,
      commit,
      target,
      results: stepsOf(script).map(() => "not-run" as const),
      failures: new Map(),
    };
    known.set(key, entry);
    return entry;
  };

  /** Notes what a run showed about its commit. */
  const learn = Effect.fn("MergeBatchChecks.learn")(function* (
    check: CheckRun,
    result: { readonly passed: true } | FailedCheck,
  ) {
    const entry = entryOf(check);
    const failedStep = result.passed || result.reason !== "exit" ? undefined : result.step;
    if (result.passed || failedStep !== undefined)
      for (const { step, command } of check.parts) {
        if (failedStep !== undefined && step >= failedStep) continue;
        entry.results[step] = command === undefined ? "passed" : "decided";
        const failed = entry.failures.get(step);
        // The same code failed and passed, so the failure was not about the code.
        if (failed) yield* history.recordUnreliable(batchId, failed);
      }
    if (failedStep !== undefined && !result.passed) {
      entry.results[failedStep] = "failed";
      entry.failures.set(
        failedStep,
        result.failedTests?.names ?? [stepsOf(check.script)[failedStep] ?? check.script],
      );
    }
    if (result.passed) delete entry.open;
    else if (result.reason !== "sleep") {
      const before = check.retryNote === undefined ? undefined : entry.open;
      // A crash of the second run does not take back what the first one showed.
      entry.open = {
        ...(before && result.reason !== "exit" ? before : result),
        ...(before?.failedTests
          ? { first: { failedTests: before.failedTests, logPath: before.logPath } }
          : null),
      };
    }
  });

  /** Ends the check that runs, with everything it started. */
  const stop = Effect.fn("MergeBatchChecks.stop")(function* () {
    if (!current) return;
    const { runId, process } = current;
    if (process) yield* worktrees.stopCheck(process, whenUncertain);
    current = undefined;
    yield* (yield* history.followCheck(batchId, runId)).finish("stopped");
    yield* keep;
  });
  /**
   * Undefined, without a check that still runs, once `wanted` is false. If Cake closes, the check
   * goes on.
   */
  const whileWanted = <A, E, R, E2, R2>(
    run: Effect.Effect<A, E, R>,
    wanted: Effect.Effect<boolean, E2, R2>,
  ) =>
    Effect.gen(function* () {
      const result = yield* Effect.raceFirst(
        run,
        wanted.pipe(
          Effect.repeat({ schedule: Schedule.spaced("1 second"), while: (still) => still }),
          Effect.as(undefined),
        ),
      ).pipe(Effect.tapCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : stop())));
      if (result === undefined) yield* stop();
      return result;
    });

  /** Runs a check, or waits for one that an earlier run of Cake started, and keeps its result. */
  const follow = Effect.fn("MergeBatchChecks.follow")(function* (
    check: CheckRun,
    process?: RunningMergeCheck["process"],
  ) {
    current = { ...check, ...(process ? { process } : null) };
    const { projectPath, commit, script, parts, timeoutSeconds, retryNote } = check;
    const watched = yield* history.followCheck(batchId, check.runId);
    const observer: MergeCheckObserver = {
      ...watched.observer,
      save: (process) => {
        current = { ...check, process };
        return save;
      },
      whenUncertain,
    };
    const command = {
      script,
      timeoutSeconds,
      parts,
      failureNote: retryNote ?? "",
      retry: retryNote !== undefined,
    };
    const result: MergeCheckResult | undefined = process
      ? yield* worktrees.resumeCheck(process, command, observer)
      : yield* worktrees.checkBatch(check.worktreePath, commit, command, observer);
    const step =
      !result || result.passed ? undefined : checkStepsOf(script) ? result.failedStep : 0;
    yield* Effect.logInfo("Merge queue check", {
      batchId,
      projectPath,
      commit,
      steps: parts,
      retry: command.retry,
      ...(process ? { resumed: true } : null),
      result: !result ? "unknown" : result.passed ? "passed" : result.reason,
      ...(!result || result.passed ? null : { failedStep: step }),
    });
    if (!result) return undefined;
    const run = yield* watched.finish(
      result.passed ? "passed" : result.reason,
      result.passed ? undefined : Struct.pick(result, ["failedTests", "error", "slept"]),
      result.endedAt,
    );
    const outcome = result.passed ? { passed: true as const } : { ...result, run, step };
    yield* learn(check, outcome);
    current = undefined;
    yield* keep;
    return outcome;
  });

  /** Waits for the check that ran when Cake ended, before anything else uses its checkout. */
  const settle = Effect.fn("MergeBatchChecks.settle")(function* <E, R>(
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    if (!saved.check) return;
    const { process, ...check } = saved.check;
    yield* onStart;
    yield* whileWanted(follow(check, process), wanted);
  });

  /**
   * Runs steps of the command. A failure while the computer slept says nothing about the commit, so
   * the run repeats. Once `wanted` is false, it ends without a result.
   */
  const run = Effect.fn("MergeBatchChecks.run")(function* <E, R>(
    { projectPath, checkout, check, commit, target, sessionIds, members }: CheckSubject,
    parts: ReadonlyArray<CheckPart>,
    decisions: ReadonlyArray<MergeStepDecision>,
    wanted: Effect.Effect<boolean, E, R>,
    retryNote?: string,
  ) {
    const runOnce = Effect.gen(function* () {
      yield* onStart;
      const runId = yield* history.beginCheck(batchId, {
        projectPath,
        command:
          checkStepsOf(check.script)?.only(parts).script ?? parts[0]?.command ?? check.script,
        of: "batch",
        commit,
        sessionIds,
        ...(retryNote === undefined ? null : { retry: true as const }),
        ...(decisions.length ? { decisions } : null),
      });
      return yield* follow({
        runId,
        projectPath,
        worktreePath: checkout,
        commit,
        target,
        script: check.script,
        timeoutSeconds: check.timeoutSeconds,
        parts,
        members: members.map(({ operationId, check }) => ({ operationId, check })),
        ...(retryNote === undefined ? null : { retryNote }),
      });
    });
    return yield* whileWanted(
      runOnce.pipe(
        Effect.repeat({
          times: RUNS_WITH_SLEEP - 1,
          while: (result) => result !== undefined && !result.passed && result.reason === "sleep",
        }),
      ),
      wanted,
    );
  });

  /**
   * Checks a commit, but only what does not count for it yet. If tests fail and the command says
   * which, only these run again, once: they often fail because the computer is busy. The steps after
   * them follow if they pass. Undefined if the check was not wanted any more.
   */
  const checkNew = Effect.fn("MergeBatchChecks.checkNew")(function* <E, R>(
    subject: CheckSubject,
    plan: CheckPlan | undefined,
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    const { projectPath, check, commit, target } = subject;
    const commands = stepsOf(check.script);
    const entry = entryOf({ projectPath, script: check.script, commit, target });
    if (entry.verdict && (!plan || entry.plan === plan)) return entry.verdict;
    if (plan && entry.plan !== plan) {
      entry.plan = plan;
      delete entry.open;
      entry.results.forEach((result, step) => {
        if (result === "decided") entry.results[step] = "not-run";
      });
    }
    const counts = (step: number) =>
      entry.results[step] === "passed" || entry.results[step] === "decided";
    const basis = plan && known.get(keyOf(projectPath, check.script, plan.commit));
    const parts: CheckPart[] = [];
    const decisions = new Map<number, MergeStepDecision>();
    const kept: number[] = [];
    commands.forEach((step, index) => {
      if (counts(index)) return;
      const planned = plan?.steps.find(
        (item) => item.step === step && (item.projectPath ?? plan.projectPath) === projectPath,
      );
      // After the target moved, the other result is about other code than anybody compared.
      const before = basis?.target === target ? basis.results[index] : undefined;
      const decision =
        plan && planned
          ? { step, from: plan.commit, reason: planned.reason ?? "No reason given." }
          : undefined;
      if (decision && planned?.run === "keep" && before === "passed") {
        decisions.set(index, decision);
        kept.push(index);
      } else if (
        decision &&
        planned?.run === "part" &&
        planned.command &&
        (before === "passed" || before === "failed")
      ) {
        decisions.set(index, { ...decision, command: planned.command });
        parts.push({ step: index, command: planned.command });
      } else parts.push({ step: index });
    });
    if (!parts.length && kept.length) {
      // Something has to run on what merges.
      decisions.clear();
      parts.push(...kept.splice(0).map((step) => ({ step })));
    }
    for (const step of kept) entry.results[step] = "decided";
    if (!parts.length) return { passed: true as const };
    const retried = new Set<number>();
    let rest: ReadonlyArray<CheckPart> = parts;
    let noted = [...decisions.values()];
    while (true) {
      const { open } = entry;
      let result: { readonly passed: true } | FailedCheck | undefined;
      if (!open) result = yield* run(subject, rest, noted, wanted);
      else if (
        open.reason === "exit" &&
        open.step !== undefined &&
        open.failedTests &&
        open.failureNote?.trim() &&
        !open.first &&
        !retried.has(open.step) &&
        !decisions.has(open.step)
      ) {
        retried.add(open.step);
        result = yield* run(subject, [{ step: open.step }], [], wanted, open.failureNote);
      } else {
        delete entry.open;
        return open;
      }
      if (!result) return undefined;
      if (!result.passed) {
        if (result.reason === "sleep") return result;
        continue;
      }
      rest = rest.filter((part) => !counts(part.step));
      if (!rest.length) return result;
      noted = rest.flatMap((part) => decisions.get(part.step) ?? []);
    }
  });

  const check = Effect.fn("MergeBatchChecks.check")(function* <E, R>(
    subject: CheckSubject,
    plan: CheckPlan | undefined,
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    const result: { readonly passed: true } | FailedCheck | undefined = yield* checkNew(
      subject,
      plan,
      wanted,
    );
    const entry = known.get(keyOf(subject.projectPath, subject.check.script, subject.commit));
    if (entry && result) {
      if (result.passed) delete entry.verdict;
      else if (result.reason === "exit") entry.verdict = result;
    }
    return result;
  });

  return {
    settle,
    check,
    /** What is known so far, for whoever decides how the batch goes on. */
    checked: () =>
      [...known.values()].map(
        ({ projectPath, script, commit, target, results }): CheckedCommit => ({
          projectPath,
          script,
          commit,
          target,
          steps: stepsOf(script).map((command, index) => ({
            command,
            result: results[index] ?? "not-run",
          })),
        }),
      ),
  };
});
