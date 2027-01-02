import { Cause, Effect, Schedule, Struct } from "effect";
import type { MergeRecheck } from "../../contracts/worktrees/merge-manager";
import type {
  MergeCheckRun,
  MergeStepDecision,
} from "../../contracts/worktrees/merge-queue-history";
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
import type { StepAhead } from "./mergeBatchJoining";

/** How often Cake looks whether the computer is awake again. */
const WAKE_LOOK = "5 seconds";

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
/** More than one if steps failed beside each other. Those that say something about the commit first. */
export type FailedChecks = readonly [FailedCheck, ...FailedCheck[]];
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
/** The same for everything that failed: one of them that comes back is enough. */
export const isAnotherFailure = (before: FailedChecks, now: FailedChecks) =>
  !now.some(
    (failure) =>
      failure.reason === "exit" &&
      before.some((known) => known.reason === "exit" && isSameFailure(known, failure)),
  );
/** What the agent of the batch decided for this commit, by the project that leaves it out. */
export interface CheckPlan extends MergeRecheck {
  readonly projectPath: string;
}

interface Known extends Pick<KnownMergeCheck, "projectPath" | "script" | "commit" | "target"> {
  readonly results: Array<KnownMergeCheck["results"][number]>;
  /** What failed in a step on this commit, by name. */
  readonly failures: Map<number, ReadonlyArray<string>>;
  /** Runs that failed last in their steps, while nothing has followed from that yet. */
  open: ReadonlyArray<FailedCheck>;
  /** The plan whose decisions `results` has. */
  plan?: CheckPlan;
  /** The last word on this commit, unless somebody decides to check it again. */
  verdict: ReadonlyArray<FailedCheck>;
}
type CheckRun = Omit<RunningMergeCheck, "process">;
/** What the history has to know about a run besides what runs. */
type RunFacts = Pick<MergeCheckRun, "round" | "next" | "decisions">;
type Verdict =
  | { readonly passed: true }
  | { readonly passed: false; readonly failures: FailedChecks };

const failed = (failures: ReadonlyArray<FailedCheck>): Verdict | undefined => {
  const [first, ...rest] = failures.toSorted(
    (a, b) =>
      Number(a.reason !== "exit") - Number(b.reason !== "exit") || (a.step ?? 0) - (b.step ?? 0),
  );
  return first && { passed: false, failures: [first, ...rest] };
};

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
  saved: Pick<RunningMergeBatch, "checked" | "checks">,
  {
    onStart,
    onAsleep,
    whenUncertain,
  }: {
    readonly onStart: Effect.Effect<void, never, S>;
    /** Nothing runs, and the next check waits until the computer is awake. */
    readonly onAsleep: Effect.Effect<void, never, S>;
    readonly whenUncertain: WhenUncertain;
  },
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
  /** All checks that may run, by run. Each has a process from just before it starts. */
  const current = new Map<string, CheckRun & Partial<RunningMergeCheck>>(
    saved.checks.map((check) => [check.runId, check]),
  );

  const save = Effect.suspend(() => {
    const checks = [...current.values()].flatMap(({ process, ...check }) =>
      process ? [{ ...check, process }] : [],
    );
    const checked = [...known.values()].map(({ failures, ...item }) => ({
      ...Struct.omit(item, ["plan"]),
      results: [...item.results],
      failures: [...failures],
    }));
    return history.saveRunning(batchId, (batch) => ({ ...batch, checked, checks }));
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
      open: [],
      verdict: [],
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
    // A run without a known step had nothing beside it, so every later run follows from it.
    const isSame = ({ step }: FailedCheck) =>
      step === undefined || check.parts.some((part) => part.step === step);
    const before = check.retryNote === undefined ? undefined : entry.open.find(isSame);
    entry.open = entry.open.filter((failure) => !isSame(failure));
    if (!result.passed)
      entry.open = [
        ...entry.open,
        {
          // A crash of the second run does not take back what the first one showed.
          ...(before && result.reason !== "exit" ? before : result),
          ...(before?.failedTests
            ? { first: { failedTests: before.failedTests, logPath: before.logPath } }
            : null),
        },
      ];
  });

  /** Ends every check that runs, with everything it started. */
  const stop = Effect.fn("MergeBatchChecks.stop")(function* () {
    yield* Effect.forEach(
      [...current.values()],
      ({ runId, process }) =>
        Effect.gen(function* () {
          if (process) yield* worktrees.stopCheck(process, whenUncertain);
          current.delete(runId);
          yield* (yield* history.followCheck(batchId, runId)).finish("stopped");
        }),
      { concurrency: "unbounded", discard: true },
    );
    yield* keep;
  });
  /**
   * Undefined, without a check that still runs, once `wanted` is false. If Cake closes, the checks
   * go on.
   */
  const whileWanted = Effect.fn("MergeBatchChecks.whileWanted")(function* <A, E, R, E2, R2>(
    run: Effect.Effect<A, E, R>,
    wanted: Effect.Effect<boolean, E2, R2>,
  ) {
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
    checkedOut = false,
  ) {
    current.set(check.runId, { ...check, ...(process ? { process } : null) });
    const { projectPath, commit, script, parts, timeoutSeconds, retryNote } = check;
    const watched = yield* history.followCheck(batchId, check.runId);
    const observer: MergeCheckObserver = {
      ...watched.observer,
      save: (process) => {
        current.set(check.runId, { ...check, process });
        return save;
      },
      whenUncertain,
    };
    const command = {
      batchId,
      runId: check.runId,
      script,
      timeoutSeconds,
      parts,
      failureNote: retryNote ?? "",
      retry: retryNote !== undefined,
      checkedOut,
    };
    const result: MergeCheckResult | undefined = process
      ? yield* worktrees.resumeCheck(process, command, observer)
      : yield* worktrees.checkBatch(check.worktreePath, commit, command, observer);
    // A run of one step is about that one, also if what sets up its shell failed.
    const step =
      !result || result.passed
        ? undefined
        : parts.length === 1
          ? parts[0]?.step
          : result.failedStep;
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
    if (!result) {
      // Nothing of it runs any more, and nobody knows how it ended.
      current.delete(check.runId);
      yield* watched.finish("stopped");
      yield* keep;
      return undefined;
    }
    const run = yield* watched.finish(
      result.passed ? "passed" : result.reason,
      result.passed
        ? Struct.pick(result, ["endedAt"])
        : Struct.pick(result, ["endedAt", "exitCode", "failedTests", "error", "slept"]),
    );
    let outcome: { readonly passed: true } | FailedCheck | "slept" = "slept";
    if (result.passed) outcome = { passed: true };
    else {
      const { reason } = result;
      if (reason !== "sleep") outcome = { ...result, reason, run, step };
    }
    // A failure during a sleep says nothing about the commit.
    if (outcome !== "slept") yield* learn(check, outcome);
    current.delete(check.runId);
    yield* keep;
    return outcome;
  });

  /** Waits for the checks that ran when Cake ended, before anything else uses their checkout. */
  const settle = Effect.fn("MergeBatchChecks.settle")(function* <E, R>(
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    if (!saved.checks.length) return;
    yield* onStart;
    yield* whileWanted(
      Effect.forEach(saved.checks, ({ process, ...check }) => follow(check, process), {
        concurrency: "unbounded",
      }),
      wanted,
    );
  });

  /**
   * Nothing is saved for this: whether the computer is awake is asked before every run, so a Cake
   * that starts meanwhile waits too.
   */
  const untilAwake = Effect.fn("MergeBatchChecks.untilAwake")(function* () {
    let told = false;
    while (!(yield* worktrees.isComputerAwake)) {
      // While another step still runs, the batch does not only wait.
      if (!told && !current.size) {
        told = true;
        yield* Effect.logInfo("Merge queue waits for the computer to wake up", { batchId });
        yield* onAsleep;
      }
      yield* Effect.sleep(WAKE_LOOK);
    }
  });

  /**
   * Runs steps of the command, one after the other. A failure while the computer slept says nothing
   * about the commit, so the run repeats once the computer is awake, however often that happens.
   */
  const run = Effect.fn("MergeBatchChecks.run")(function* (
    { projectPath, checkout, check, commit, target, sessionIds, members }: CheckSubject,
    parts: ReadonlyArray<CheckPart>,
    {
      checkedOut,
      retryNote,
      ...facts
    }: RunFacts & {
      readonly checkedOut?: boolean;
      readonly retryNote?: string | undefined;
    },
  ) {
    const steps = checkStepsOf(check.script);
    const [first] = parts;
    const alone =
      first && steps?.together !== undefined && first.step >= steps.together
        ? (first.command ?? steps.commands[first.step])
        : undefined;
    const runOnce = Effect.gen(function* () {
      yield* untilAwake();
      yield* onStart;
      const runId = yield* history.beginCheck(batchId, {
        projectPath,
        command: alone ?? steps?.only(parts).script ?? first?.command ?? check.script,
        of: "batch",
        commit,
        sessionIds,
        ...facts,
        ...(retryNote === undefined ? null : { retry: true as const }),
      });
      return yield* follow(
        {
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
        },
        undefined,
        checkedOut,
      );
    });
    while (true) {
      const result = yield* runOnce;
      if (result !== "slept") return result;
    }
  });

  const countsIn = (results: Known["results"], step: number) =>
    results[step] === "passed" || results[step] === "decided";
  /** What has to run for a commit with these results, and what the agent decided about the rest. */
  const plannedSteps = (
    { projectPath, check, target }: Pick<CheckSubject, "projectPath" | "check" | "target">,
    plan: CheckPlan | undefined,
    results: Known["results"],
  ) => {
    const basis = plan && known.get(keyOf(projectPath, check.script, plan.commit));
    const parts: CheckPart[] = [];
    const decisions = new Map<number, MergeStepDecision>();
    const kept: number[] = [];
    stepsOf(check.script).forEach((step, index) => {
      if (countsIn(results, index)) return;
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
    return { parts, decisions, kept };
  };

  /**
   * Checks a commit, but only what does not count for it yet. Steps that the command lets run at the
   * same time all finish, whatever the others show. If tests fail and the command says which, only
   * these run again, once and with nothing beside them: they often fail because the computer is
   * busy. Undefined if the check was not wanted any more.
   */
  const checkNew = Effect.fn("MergeBatchChecks.checkNew")(function* <E, R>(
    subject: CheckSubject,
    plan: CheckPlan | undefined,
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    const { projectPath, check, commit, target } = subject;
    const commands = stepsOf(check.script);
    const entry = entryOf({ projectPath, script: check.script, commit, target });
    if (!plan || entry.plan === plan) {
      const verdict = failed(entry.verdict);
      if (verdict) return verdict;
    }
    if (plan && entry.plan !== plan) {
      entry.plan = plan;
      entry.open = [];
      entry.results.forEach((result, step) => {
        if (result === "decided") entry.results[step] = "not-run";
      });
    }
    const counts = (step: number) => countsIn(entry.results, step);
    const { parts, decisions, kept } = plannedSteps(subject, plan, entry.results);
    for (const step of kept) entry.results[step] = "decided";
    if (!parts.length) return { passed: true as const };
    const together = checkStepsOf(check.script)?.together ?? commands.length;
    const before = parts.filter(({ step }) => step < together);
    const beside = parts.filter(({ step }) => step >= together);
    const round = beside.length ? { round: crypto.randomUUID() } : null;
    /** Reasons for what does not run go with the first run. */
    let untold = kept;
    const factsOf = (some: ReadonlyArray<CheckPart>): RunFacts => {
      const about = [...untold, ...some.map(({ step }) => step)].flatMap(
        (step) => decisions.get(step) ?? [],
      );
      untold = [];
      return { ...round, ...(about.length ? { decisions: about } : null) };
    };
    const left = (some: ReadonlyArray<CheckPart>) => some.filter(({ step }) => !counts(step));
    const retried = new Set<number>();
    /** Runs the failed tests of one step again. False if there are none that can. */
    const retry = Effect.fnUntraced(function* () {
      const failure = entry.open.find(
        ({ reason, step, failedTests, failureNote, first }) =>
          reason === "exit" &&
          step !== undefined &&
          failedTests &&
          failureNote?.trim() &&
          !first &&
          !retried.has(step) &&
          !decisions.has(step),
      );
      if (failure?.step === undefined) return false;
      const { step, failureNote } = failure;
      retried.add(step);
      yield* run(subject, [{ step }], { ...round, retryNote: failureNote });
      return true;
    });
    const inOrder = Effect.fnUntraced(function* () {
      const next = beside.map(({ step, command }) => command ?? commands[step] ?? check.script);
      while (left(before).length) {
        if (entry.open.length) {
          if (!(yield* retry())) return failed(entry.open);
        } else
          yield* run(subject, left(before), {
            ...factsOf(left(before)),
            ...(next.length ? { next } : null),
          });
      }
      return undefined;
    });
    const atOnce = Effect.fnUntraced(function* (checkedOut: boolean) {
      const open = left(beside).filter(
        ({ step }) => !entry.open.some((item) => item.step === step),
      );
      if (open.length && !checkedOut)
        yield* worktrees.checkOutBatch(subject.checkout, commit, open);
      const runs = open.map((part) => ({ part, facts: factsOf([part]) }));
      yield* Effect.forEach(
        runs,
        ({ part, facts }) => run(subject, [part], { ...facts, checkedOut: true }),
        { concurrency: "unbounded", discard: true },
      );
      while (yield* retry());
      return failed(entry.open);
    });
    return yield* whileWanted(
      Effect.gen(function* (): Effect.fn.Return<
        Verdict,
        Effect.Error<ReturnType<typeof run>>,
        Effect.Services<ReturnType<typeof run>>
      > {
        // Only a result for every step lets the commit pass.
        while (left(parts).length) {
          const runsBefore = left(before).length > 0;
          const failure = (yield* inOrder()) ?? (yield* atOnce(runsBefore));
          if (!failure) continue;
          entry.open = [];
          return failure;
        }
        return { passed: true };
      }),
      wanted,
    );
  });

  const check = Effect.fn("MergeBatchChecks.check")(function* <E, R>(
    subject: CheckSubject,
    plan: CheckPlan | undefined,
    wanted: Effect.Effect<boolean, E, R>,
  ) {
    const result: Verdict | undefined = yield* checkNew(subject, plan, wanted);
    const entry = known.get(keyOf(subject.projectPath, subject.check.script, subject.commit));
    if (entry && result) {
      if (result.passed) entry.verdict = [];
      else if (result.failures[0].reason === "exit") entry.verdict = result.failures;
    }
    return result;
  });

  return {
    settle,
    check,
    /** What would run of each step on a commit. Undefined if something of it ran there already. */
    ahead: (
      subject: Pick<CheckSubject, "projectPath" | "check" | "target" | "commit">,
      plan: CheckPlan,
    ): ReadonlyArray<StepAhead["runs"]> | undefined => {
      const { projectPath, check, commit } = subject;
      const entry = known.get(keyOf(projectPath, check.script, commit));
      if (entry?.results.some((result) => result !== "not-run")) return undefined;
      const { parts } = plannedSteps(subject, plan, []);
      return stepsOf(check.script).map((_, step) => {
        const part = parts.find((item) => item.step === step);
        return !part ? "kept" : part.command === undefined ? "all" : "part";
      });
    },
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
