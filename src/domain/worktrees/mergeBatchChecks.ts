import { Effect, Schedule, Struct } from "effect";
import type { MergeRecheck } from "../../contracts/worktrees/merge-manager";
import type {
  FailedTests,
  MergeCheckRun,
  MergeStepDecision,
} from "../../contracts/worktrees/merge-queue-history";
import { checkStepsOf, type CheckPart } from "../../services/worktrees/check-steps";
import { ManagedWorktrees, type MergeCheckResult } from "../../services/worktrees/ManagedWorktrees";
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
}
export type FailedCheck = Extract<MergeCheckResult, { passed: false }> & {
  readonly run: MergeCheckRun | undefined;
  /** The step that it failed in. Undefined if Cake cannot tell. */
  readonly step: number | undefined;
  /** What failed before Cake ran only these tests again. */
  readonly first?: { readonly failedTests: FailedTests; readonly logPath: string };
};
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

type StepResult = CheckedCommit["steps"][number]["result"];
interface Known extends Omit<CheckedCommit, "steps"> {
  readonly results: StepResult[];
  /** What failed in a step on this commit, by name. */
  readonly failures: Map<number, ReadonlyArray<string>>;
  /** The plan whose decisions `results` has. */
  plan?: CheckPlan;
  /** The last word on this commit, unless somebody decides to check it again. */
  verdict?: FailedCheck;
}

export const stepsOf = (script: string) => checkStepsOf(script)?.commands ?? [script];

/**
 * The checks of one batch, and what they showed. A result belongs to the exact commit, command and
 * project that it came from. A commit passes once every step of the command counts for it: it
 * passed there, or the agent of the batch decided that an earlier result still counts.
 */
export const makeBatchChecks = Effect.fn("MergeBatchChecks.make")(function* <S>(
  batchId: string,
  onStart: Effect.Effect<void, never, S>,
) {
  const worktrees = yield* ManagedWorktrees;
  const known = new Map<string, Known>();
  const keyOf = (projectPath: string, script: string, commit: string) =>
    `${projectPath}\0${script}\0${commit}`;

  /**
   * Runs steps of the command. A failure while the computer slept says nothing about the commit, so
   * the run repeats. Once `wanted` is false, it ends without a result.
   */
  const run = Effect.fn("MergeBatchChecks.run")(function* <E, R>(
    { projectPath, checkout, check, commit, sessionIds }: CheckSubject,
    entry: Known,
    parts: ReadonlyArray<CheckPart>,
    decisions: ReadonlyArray<MergeStepDecision>,
    wanted: Effect.Effect<boolean, E, R>,
    retryNote?: string,
  ) {
    const steps = checkStepsOf(check.script);
    const retry = retryNote !== undefined;
    const runOnce = Effect.gen(function* () {
      yield* onStart;
      const watched = yield* history.watchCheck(batchId, {
        projectPath,
        command: steps?.only(parts).script ?? parts[0]?.command ?? check.script,
        of: "batch",
        commit,
        sessionIds,
        ...(retry ? { retry: true as const } : null),
        ...(decisions.length ? { decisions } : null),
      });
      const result = yield* worktrees
        .checkBatch(
          checkout,
          commit,
          { ...check, parts, failureNote: retryNote ?? "", retry },
          watched.observer,
        )
        .pipe(Effect.onError(() => watched.finish("stopped")));
      const record = yield* watched.finish(
        result.passed ? "passed" : result.reason,
        result.passed ? undefined : Struct.pick(result, ["failedTests", "error", "slept"]),
      );
      const step = result.passed ? undefined : steps ? result.failedStep : 0;
      yield* Effect.logInfo("Merge queue check", {
        batchId,
        projectPath,
        commit,
        steps: parts,
        retry,
        decisions,
        result: result.passed ? "passed" : result.reason,
        ...(result.passed ? null : { failedStep: step }),
      });
      return result.passed ? result : { ...result, run: record, step };
    });
    const unwanted = wanted.pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 second"), while: (still) => still }),
      Effect.as(undefined),
    );
    const result = yield* Effect.raceFirst(
      runOnce.pipe(
        Effect.repeat({
          times: RUNS_WITH_SLEEP - 1,
          while: (result) => !result.passed && result.reason === "sleep",
        }),
      ),
      unwanted,
    );
    if (!result) return undefined;
    const failedStep = result.passed || result.reason !== "exit" ? undefined : result.step;
    if (result.passed || failedStep !== undefined)
      for (const { step, command } of parts) {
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
    return result;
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
    const key = keyOf(projectPath, check.script, commit);
    const entry: Known = known.get(key) ?? {
      projectPath,
      script: check.script,
      commit,
      target,
      results: commands.map(() => "not-run" as const),
      failures: new Map(),
    };
    known.set(key, entry);
    if (entry.verdict && (!plan || entry.plan === plan)) return entry.verdict;
    if (plan && entry.plan !== plan) {
      entry.plan = plan;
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
      const result = yield* run(subject, entry, rest, noted, wanted);
      if (!result || result.passed) return result;
      const { step, failedTests, failureNote, logPath } = result;
      if (
        result.reason !== "exit" ||
        step === undefined ||
        retried.has(step) ||
        !failedTests ||
        !failureNote?.trim() ||
        decisions.has(step)
      )
        return result;
      retried.add(step);
      const again = yield* run(subject, entry, [{ step }], [], wanted, failureNote);
      if (!again) return undefined;
      if (!again.passed) {
        if (again.reason === "sleep") return again;
        // A crash of the second run does not take back what the first one showed.
        const failed = again.reason === "exit" ? again : result;
        return { ...failed, first: { failedTests, logPath } };
      }
      rest = rest.filter((part) => !counts(part.step));
      if (!rest.length) return again;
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
