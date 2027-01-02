import { Deferred, Effect, Fiber, Latch } from "effect";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import type { MergePublication } from "../../src/contracts/worktrees/managed-worktree-data";
import { ManagedWorktreeError } from "../../src/contracts/worktrees/managed-worktrees-errors";
import { createCheckout } from "../../src/domain/worktrees/worktreeCreation";
import type { GitRunner } from "../../src/services/git/Git";
import {
  ManagedWorktrees,
  type LandingPermission,
  type MergeAuthorization,
  type MergeCheckCommand,
  type MergeCheckObserver,
} from "../../src/services/worktrees/ManagedWorktrees";
import type { MergeCheckProcess } from "../../src/services/worktrees/MergeCheckProcesses";
import { makeGitRepository, type TestRepository } from "../helpers/merge-queue/gitRepository";
import { makeMemoryRepository } from "../helpers/merge-queue/memoryRepository";
import { makeMemoryChecks, type CheckProgram } from "../helpers/merge-queue/memoryChecks";
import { memoryWorktrees, type WorktreeMoment } from "../helpers/merge-queue/memoryWorktrees";
import { makeTestWorktreeService } from "../helpers/worktree-service";

/**
 * What the merge queue relies on in `ManagedWorktrees`. The real service and the one of plain data
 * both have to do it, so that the tests of the queue's decisions cannot rest on a wrong fake.
 */

const report = { status: "All pages built", name: "Open preview", url: "https://example.com/1" };
/** Real commands, and what each of them does in the service of plain data. */
const commands = {
  passes: "true",
  fails: "false",
  readsAlpha: "cat alpha.txt",
  failsTests: `sh -c 'echo " FAIL a.test.ts > adds"; exit 1'`,
  crashes: "sh -c 'kill -SEGV $$'",
  hangs: "sleep 60",
  takesTime: "sleep 2",
  makesFile: "sh -c 'echo made > made.txt'",
  needsFile: "test -e made.txt",
  writesNote: `sh -c 'cat "$CAKE_MERGE_CHECK_FAILURE"; echo b.test.ts > "$CAKE_MERGE_CHECK_FAILURE"; exit 1'`,
  reports: `sh -c 'printf %s "$1" > "$CAKE_MERGE_CHECK_STATUS"' report '${JSON.stringify(report)}'`,
  breaksReport: `sh -c 'echo "{" > "$CAKE_MERGE_CHECK_STATUS"'`,
  isRetry: `sh -c 'test "$CAKE_MERGE_CHECK_RETRY" = 1'`,
};
const programs: Record<string, CheckProgram> = {
  [commands.passes]: () => Effect.succeed({}),
  [commands.fails]: () => Effect.succeed({ exit: 1 }),
  [commands.readsAlpha]: ({ files }) =>
    Effect.succeed(files.has("alpha.txt") ? { output: files.get("alpha.txt") } : { exit: 1 }),
  [commands.failsTests]: () => Effect.succeed({ exit: 1, output: " FAIL a.test.ts > adds\n" }),
  [commands.crashes]: () => Effect.succeed({ exit: 139 }),
  [commands.hangs]: () => Effect.never,
  [commands.makesFile]: () => Effect.succeed({ makes: { "made.txt": "made\n" } }),
  [commands.needsFile]: ({ files }) => Effect.succeed({ exit: files.has("made.txt") ? 0 : 1 }),
  [commands.writesNote]: ({ note }) =>
    Effect.succeed({ exit: 1, output: note, note: "b.test.ts\n" }),
  [commands.reports]: ({ report: write }) => Effect.as(write(JSON.stringify(report)), {}),
  [commands.breaksReport]: ({ report: write }) => Effect.as(write("{"), {}),
  [commands.isRetry]: ({ retry }) => Effect.succeed({ exit: retry ? 0 : 1 }),
};

interface Engine {
  readonly repository: TestRepository;
  /** The in-memory command stays alive through the restart until the test releases it. */
  readonly finishStep?: () => void;
  /** Each run is a new start of Cake on the same files. */
  readonly run: <A, E>(effect: Effect.Effect<A, E, ManagedWorktrees>) => Promise<A>;
  /** Git refuses to move main from now on. */
  readonly refuseMerges: () => void;
  /** The next merge ends as if Cake crashed at this moment. Call the result before the next start. */
  readonly crash: (moment: "before main moves" | "after main moved") => () => void;
}
const base = { "shared.txt": "base\n", "old.txt": "old\n" };

function plainData(): Engine {
  const repository = makeMemoryRepository("/work/repo", base);
  const moments: Partial<Record<WorktreeMoment, Effect.Effect<void, ManagedWorktreeError>>> = {};
  const finish = Latch.makeUnsafe();
  const checks = makeMemoryChecks(
    (command) =>
      command === commands.takesTime ? () => Effect.as(finish.await, {}) : programs[command],
    Effect.runFork,
  );
  const fail = Effect.fail(new ManagedWorktreeError({ operation: "test", message: "Refused" }));
  return {
    repository,
    finishStep: () => void finish.openUnsafe(),
    run: (effect) =>
      Effect.runPromise(
        effect.pipe(
          Effect.provide(
            memoryWorktrees(repository, {
              checks,
              at: (moment) => moments[moment] ?? Effect.void,
            }),
          ),
        ),
      ),
    refuseMerges: () => {
      moments.movingTarget = fail;
    },
    crash: (moment) => {
      let saved = repository.records;
      if (moment === "after main moved") moments.recordingMerge = fail;
      else
        moments.movingTarget = Effect.suspend(() => {
          saved = repository.records;
          return fail;
        });
      return () => {
        if (moment === "before main moves") repository.records = saved;
        delete moments.movingTarget;
        delete moments.recordingMerge;
      };
    },
  };
}

function realGit(): Engine {
  const { repository, at } = makeGitRepository(base);
  const catalog = at("catalog");
  const records = at("catalog/worktrees.json");
  mkdirSync(catalog);
  onTestFinished(() => chmodSync(catalog, 0o700));
  let merging: { before?: () => void; after?: () => void } = {};
  const runGit: GitRunner = async (cwd, args) => {
    if (args[0] === "merge") merging.before?.();
    const { stdout } = await promisify(execFile)("git", [...args], { cwd, encoding: "utf8" });
    if (args[0] === "merge") merging.after?.();
    return stdout;
  };
  return {
    repository,
    run: async (effect) => {
      const engine = makeTestWorktreeService(records, undefined, runGit);
      try {
        return await engine.run(effect);
      } finally {
        await engine.dispose();
      }
    },
    refuseMerges: () => {
      merging.before = () => {
        throw new Error("Refused");
      };
    },
    crash: (moment) => {
      let saved = "";
      merging =
        moment === "after main moved"
          ? { after: () => chmodSync(catalog, 0o500) }
          : {
              before: () => {
                saved = readFileSync(records, "utf8");
                throw new Error("Refused");
              },
            };
      return () => {
        merging = {};
        chmodSync(catalog, 0o700);
        if (moment === "before main moves") writeFileSync(records, saved);
      };
    },
  };
}

const allowed: MergeAuthorization = {
  stands: Effect.succeed(true),
  whileSwitchHeld: (transition) => transition,
};
const refusalOf = <A, R>(effect: Effect.Effect<A, ManagedWorktreeError, R>) => Effect.flip(effect);
/** A batch check that a test starts, and what it reports. */
const checkOf = (script: string, options: Partial<MergeCheckCommand> = {}): MergeCheckCommand => ({
  batchId: "batch",
  runId: crypto.randomUUID(),
  script,
  timeoutSeconds: 20,
  ...options,
});
const watched = (observer: Partial<MergeCheckObserver> = {}): MergeCheckObserver => ({
  save: () => Effect.void,
  started: () => Effect.void,
  stepStarted: () => Effect.void,
  reported: () => Effect.void,
  whenUncertain: () => Effect.void,
  ...observer,
});
const recordOf = (worktreePath: string) =>
  Effect.flatMap(ManagedWorktrees, (worktrees) => worktrees.records()).pipe(
    Effect.map((records) => records.find((item) => item.worktreePath === worktreePath)),
  );

describe.each([
  { service: "plain data", open: plainData },
  { service: "real Git", open: realGit },
])("with $service", ({ open }) => {
  const setup = () => {
    const engine = open();
    const { repository } = engine;
    /** Finished work of a session, in a worktree of its own. */
    const work = Effect.fnUntraced(function* (name: string, files: Record<string, string>) {
      const { worktreePath: path } = yield* createCheckout(repository.root);
      return { name, path, commit: repository.commit(`Work of ${name}`, files, path) };
    });
    type Work = Effect.Success<ReturnType<typeof work>>;
    const batch = createCheckout(
      repository.root,
      undefined,
      undefined,
      undefined,
      false,
      "main",
    ).pipe(Effect.map(({ worktreePath }) => worktreePath));
    const replayed = Effect.fnUntraced(function* (batchPath: string, item: Work, onto: string) {
      const worktrees = yield* ManagedWorktrees;
      const { tip } = yield* worktrees.replayInBatch(
        batchPath,
        { worktreePath: item.path, commit: item.commit },
        onto,
      );
      if (!tip) throw new Error(`${item.name} was not replayed`);
      return tip;
    });
    /** One session's work on top of a main that moved, ready to be merged. */
    const prepared = Effect.gen(function* () {
      const alpha = yield* work("alpha", { "alpha.txt": "alpha\n" });
      repository.commit("Main moved", { "main.txt": "main\n" });
      const batchPath = yield* batch;
      const from = repository.branchTip("main");
      const commit = yield* replayed(batchPath, alpha, from);
      const publication: MergePublication = {
        from,
        commit,
        startedBy: { by: "timer" },
        members: [
          {
            worktreePath: alpha.path,
            operationId: "operation",
            sessionId: "alpha",
            source: alpha.commit,
            check: "true",
            landed: commit,
          },
        ],
      };
      return { alpha, batchPath, publication };
    });
    return { ...engine, work, batch, replayed, prepared };
  };

  it("replays work on another commit, and tells conflicts and merges that it cannot replay", async () => {
    const { repository, run, work, batch, replayed } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const alpha = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const more = repository.commit("More of alpha", { "more.txt": "more\n" }, alpha.path);
        const beta = yield* work("beta", { "shared.txt": "beta\n" });
        const gamma = yield* work("gamma", { "shared.txt": "gamma\n" });
        const plain = yield* work("plain", { "plain.txt": "plain\n" });
        const amended = yield* work("amended", { "amended.txt": "amended\n" });
        const start = repository.branchTip("main");
        expect(yield* replayed(batchPath, alpha, start)).toBe(alpha.commit);

        const main = repository.commit("Main moved", { "main.txt": "main\n" });
        expect(yield* worktrees.batchTarget(alpha.path)).toEqual({
          path: repository.root,
          branch: "main",
          commit: main,
        });
        const first = yield* replayed(batchPath, { ...alpha, commit: more }, main);
        expect(repository.changedFiles(main, first)).toEqual(["alpha.txt", "more.txt"]);
        expect(repository.messageOf(first)).toBe("More of alpha");
        expect(repository.messageOf(repository.parentOf(first))).toBe("Work of alpha");
        const second = yield* replayed(batchPath, beta, first);
        expect(repository.parentOf(second)).toBe(first);
        const source = { worktreePath: gamma.path, commit: gamma.commit };
        expect(yield* worktrees.replayInBatch(batchPath, source, second)).toEqual({
          conflicts: ["shared.txt"],
        });

        repository.merge("main", plain.path);
        repository.merge("main", amended.path, { "only-in-merge.txt": "kept\n" });
        const third = yield* replayed(
          batchPath,
          { ...plain, commit: repository.head(plain.path) },
          second,
        );
        expect(repository.changedFiles(second, third)).toEqual(["plain.txt"]);
        const lost = yield* worktrees.replayInBatch(
          batchPath,
          { worktreePath: amended.path, commit: repository.head(amended.path) },
          second,
        );
        expect(lost.tip).toBeUndefined();
        expect(lost).not.toHaveProperty("conflicts");
        // Only commits are made. No branch and no checkout moves.
        expect(repository.branchTip("main")).toBe(main);
        expect(repository.head(alpha.path)).toBe(more);
        expect(repository.status(alpha.path)).toEqual([]);
      }),
    );
  });

  it("puts a repair on top as one commit, from a patch or from the commits of an agent", async () => {
    const { repository, run, work, batch } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const alpha = yield* work("alpha", { "alpha.txt": "BROKEN\n" });
        const patch = (from: string, to: string) =>
          `--- a/alpha.txt\n+++ b/alpha.txt\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
        const patched = yield* worktrees.repairBatch(
          batchPath,
          alpha.commit,
          { patch: patch("BROKEN", "fixed") },
          "Repair",
        );
        expect(repository.parentOf(patched)).toBe(alpha.commit);
        expect(repository.messageOf(patched)).toBe("Repair");
        repository.reset(patched, alpha.path);
        expect(repository.read("alpha.txt", alpha.path)).toBe("fixed\n");
        const misfit = yield* refusalOf(
          worktrees.repairBatch(batchPath, patched, { patch: patch("BROKEN", "x") }, "Repair"),
        );
        expect(misfit.message).toContain("patch");

        // Two commits of an agent on the combined commit, moved to another one.
        repository.reset(alpha.commit, alpha.path);
        repository.commit("First", { "alpha.txt": "typed\n" }, alpha.path);
        const commit = repository.commit("Second", { "beta.txt": "beta\n" }, alpha.path);
        const other = yield* work("other", { "alpha.txt": "BROKEN\n", "other.txt": "other\n" });
        const change = { from: alpha.commit, commit };
        const moved = yield* worktrees.repairBatch(batchPath, other.commit, change, "Repair");
        expect(repository.parentOf(moved)).toBe(other.commit);
        expect(repository.changedFiles(other.commit, moved)).toEqual(["alpha.txt", "beta.txt"]);

        const main = repository.branchTip("main");
        yield* refusalOf(worktrees.repairBatch(batchPath, main, change, "Repair"));
        const unrelated = yield* refusalOf(
          worktrees.repairBatch(
            batchPath,
            alpha.commit,
            { from: alpha.commit, commit: other.commit },
            "Repair",
          ),
        );
        expect(unrelated.message).toContain("is not built on");
        const empty = yield* refusalOf(
          worktrees.repairBatch(
            batchPath,
            alpha.commit,
            { from: alpha.commit, commit: alpha.commit },
            "Repair",
          ),
        );
        expect(empty.message).toContain("changed nothing");
      }),
    );
  });

  it("checks a commit step by step, and tells how the command ended", async () => {
    const { repository, run, work, batch } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const { commit } = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const seen: unknown[] = [];
        let logs: ReadonlyArray<string> = [];
        const observer = watched({
          save: (process) =>
            Effect.sync(() => {
              expect(process.logPath).toBe(logs[0]);
              seen.push("saved");
            }),
          started: (paths, steps) =>
            Effect.sync(() => {
              logs = paths;
              seen.push(steps);
            }),
          stepStarted: (index, at) =>
            Effect.sync(() => {
              expect(at).toBeGreaterThan(startedAt - 1_000);
              seen.push(index);
            }),
        });
        const startedAt = Date.now();
        const check = (script: string, options: Partial<MergeCheckCommand> = {}, of = commit) =>
          worktrees.checkBatch(batchPath, of, checkOf(script, options), observer);
        const passed = yield* check(commands.readsAlpha);
        expect(passed).toEqual({ passed: true, endedAt: expect.any(Number) });
        expect(passed.endedAt).toBeGreaterThan(startedAt - 1_000);
        expect(
          yield* check(commands.readsAlpha, {}, repository.branchTip("main")),
          "it checks the files of that commit",
        ).toMatchObject({ passed: false, reason: "exit" });

        seen.length = 0;
        const script = `${commands.passes} && ${commands.failsTests} && ${commands.readsAlpha}`;
        const failed = yield* check(script);
        expect(seen).toEqual([
          [commands.passes, commands.failsTests, commands.readsAlpha],
          "saved",
          1,
        ]);
        expect(new Set(logs).size).toBe(3);
        expect(failed).toMatchObject({
          passed: false,
          reason: "exit",
          exitCode: 1,
          failedStep: 1,
          failedTests: { names: ["a.test.ts > adds"] },
          message: expect.stringMatching(/failed with exit code 1\.[^]*a\.test\.ts > adds/),
          logPath: logs[1],
          endedAt: expect.any(Number),
        });

        seen.length = 0;
        const parts = [{ step: 1, command: commands.passes }, { step: 2 }];
        expect(yield* check(script, { parts })).toMatchObject({ passed: true });
        expect(seen).toEqual([[commands.passes, commands.readsAlpha], "saved", 1]);
        expect(
          yield* check(script, { parts: [{ step: 2, command: commands.fails }] }),
          "the step has its number in the whole command",
        ).toMatchObject({ failedStep: 2 });

        expect(yield* check(commands.crashes)).toMatchObject({
          passed: false,
          reason: "crash",
          exitCode: 139,
        });
        const late = yield* check(commands.hangs, { timeoutSeconds: 1 });
        expect(late).not.toHaveProperty("exitCode");
        expect(late).toMatchObject({
          passed: false,
          reason: "timeout",
          message: expect.stringContaining("timed out"),
        });
      }),
    );
  });

  it("gives a check the note of the last run, and tells it when only that has to run again", async () => {
    const { run, work, batch } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const { commit } = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const check = (script: string, options = {}) =>
          worktrees.checkBatch(batchPath, commit, checkOf(script, options), watched());
        expect(yield* check(commands.writesNote, { failureNote: "a.test.ts\n" })).toMatchObject({
          passed: false,
          failureNote: "b.test.ts\n",
          message: expect.stringContaining("a.test.ts"),
        });
        expect(yield* check(commands.isRetry, { failureNote: "", retry: true })).toMatchObject({
          passed: true,
        });
        expect(yield* check(commands.isRetry, { failureNote: "" })).toMatchObject({
          passed: false,
        });
      }),
    );
  });

  it("tells what each step says about itself, and nothing for one that is silent or unreadable", async () => {
    const { run, work, batch } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const { commit } = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const { status, name, url } = report;
        for (const script of [
          `${commands.passes} && ${commands.reports} && ${commands.breaksReport}`,
          `${commands.passes}\n# parallel\n${commands.reports}`,
        ]) {
          const told: unknown[] = [];
          const reported: MergeCheckObserver["reported"] = (...item) =>
            Effect.sync(() => void told.push(item));
          const parts = script.includes("#") ? [{ step: 1 }] : undefined;
          expect(
            yield* worktrees.checkBatch(
              batchPath,
              commit,
              checkOf(script, { parts }),
              watched({ reported }),
            ),
          ).toMatchObject({ passed: true });
          expect(told).toEqual([[parts ? 0 : 1, { status, link: { name, url } }]]);
        }
      }),
    );
  });

  it("runs steps of one commit at once, which see what the earlier ones made", async () => {
    const { run, work, batch } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const { commit } = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const script = [commands.makesFile, "# parallel", commands.hangs, commands.needsFile].join(
          "\n",
        );
        const check = (
          options: Partial<MergeCheckCommand>,
          save: MergeCheckObserver["save"] = () => Effect.void,
        ) => worktrees.checkBatch(batchPath, commit, checkOf(script, options), watched({ save }));
        expect(yield* check({ parts: [{ step: 0 }] })).toMatchObject({ passed: true });
        yield* worktrees.checkOutBatch(batchPath, commit, [{ step: 1 }, { step: 2 }]);
        const running = yield* Deferred.make<MergeCheckProcess>();
        const hanging = yield* check({ parts: [{ step: 1 }], checkedOut: true }, (process) =>
          Deferred.succeed(running, process),
        ).pipe(Effect.forkChild);
        const process = yield* Deferred.await(running);
        expect(yield* check({ parts: [{ step: 2 }], checkedOut: true })).toMatchObject({
          passed: true,
        });
        expect(hanging.pollUnsafe(), "the other step still runs").toBeUndefined();
        yield* worktrees.stopCheck(process, () => Effect.void);
        expect(yield* Fiber.join(hanging)).toMatchObject({
          passed: false,
          reason: "crash",
          logPath: process.logPath,
        });
        // A check from the first step on starts with the files of the commit alone.
        yield* worktrees.checkOutBatch(batchPath, commit, [{ step: 0 }]);
        expect(yield* check({ parts: [{ step: 2 }], checkedOut: true })).toMatchObject({
          passed: false,
          failedStep: 2,
        });
      }),
    );
  });

  it.each(["goes on", "was stopped"])(
    "finds a check of an earlier start of Cake that %s",
    async (how) => {
      const { run, work, batch, finishStep } = setup();
      const last = how === "goes on" ? commands.takesTime : commands.hangs;
      const command = checkOf(`${commands.passes} && ${last}`);
      const process = await run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const batchPath = yield* batch;
          const { commit } = yield* work("alpha", { "alpha.txt": "alpha\n" });
          const saved = yield* Deferred.make<MergeCheckProcess>();
          const underway = yield* Deferred.make<void>();
          const observer = watched({
            save: (item) => Deferred.succeed(saved, item),
            stepStarted: () => Deferred.succeed(underway, undefined),
          });
          const checking = yield* worktrees
            .checkBatch(batchPath, commit, command, observer)
            .pipe(Effect.forkChild);
          yield* Deferred.await(underway);
          yield* Fiber.interrupt(checking);
          return yield* Deferred.await(saved);
        }),
      );
      await run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          if (how === "was stopped") yield* worktrees.stopCheck(process, () => Effect.void);
          else finishStep?.();
          expect(yield* worktrees.resumeCheck(process, command, watched())).toEqual(
            how === "goes on" ? { passed: true, endedAt: expect.any(Number) } : undefined,
          );
        }),
      );
    },
  );

  it("runs a command for an agent, and notes the commits that an agent builds on", async () => {
    const { repository, run, work, batch } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const batchPath = yield* batch;
        const { path, commit } = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const script = (command: string) => ({ script: command, timeoutSeconds: 20 });
        expect(yield* worktrees.runInBatch(batchPath, commit, script(commands.readsAlpha))).toEqual(
          {
            passed: true,
            output: expect.stringMatching(/^Passed\.\n[^]*alpha\n/),
          },
        );
        const main = repository.branchTip("main");
        expect(
          yield* worktrees.runInBatch(batchPath, main, script(commands.readsAlpha)),
        ).toMatchObject({
          passed: false,
          reason: "exit",
          output: expect.stringContaining("failed with exit code 1"),
        });
        for (const combined of [commit, commit, main])
          yield* worktrees.recordCombinedCommit(path, combined);
        expect((yield* recordOf(path))?.combinedCommits).toEqual([commit, main]);
      }),
    );
  });

  it("runs the command after a merge in the project's checkout, and only on the target branch", async () => {
    const { repository, run } = setup();
    repository.commit("Add alpha", { "alpha.txt": "alpha\n" });
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const after = (script: string, targetBranch = "main") =>
          worktrees.runAfterMerge({
            projectPath: repository.root,
            targetBranch,
            script,
            timeoutSeconds: 20,
          });
        expect(yield* after(commands.readsAlpha)).toMatchObject({ passed: true });
        expect(yield* after(commands.failsTests)).toMatchObject({
          passed: false,
          reason: "exit",
          output: expect.stringContaining("failed with exit code"),
        });
        const refused = yield* Effect.flip(after(commands.readsAlpha, "release"));
        expect(refused.message).toContain("is on main and not on release");
      }),
    );
  });

  it("moves main to the checked commit, and saves what merged", async () => {
    const { repository, run, prepared } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const { alpha, batchPath, publication } = yield* prepared;
        repository.write(repository.root, { "old.txt": "not committed\n" });
        const seen: Array<string | boolean> = [];
        const published = yield* worktrees.publishBatch(batchPath, publication, {
          stands: Effect.sync(() => {
            seen.push(repository.branchTip("main") === publication.from);
            return true;
          }),
          whileSwitchHeld: (transition) =>
            Effect.sync(() => void seen.push("held")).pipe(
              Effect.andThen(transition),
              Effect.tap(() =>
                Effect.sync(() => seen.push(repository.branchTip("main") === publication.commit)),
              ),
            ),
        });
        expect(published).toEqual({ outcome: "landed" });
        expect(seen).toEqual(["held", true, true]);
        expect(repository.subjects()).toEqual(["Work of alpha", "Main moved", "Base"]);
        expect(repository.read("alpha.txt")).toBe("alpha\n");
        // Files that the batch does not change stay as the user left them.
        expect(repository.status(repository.root)).toEqual(["old.txt"]);
        expect(yield* recordOf(alpha.path)).toMatchObject({
          state: "landed",
          landedSourceCommit: alpha.commit,
          landedTargetCommit: publication.commit,
          resolveAfterLanding: true,
          automaticLandingReceipt: {
            operationId: "operation",
            sessionId: "alpha",
            commit: alpha.commit,
            resolutionAuthorized: true,
          },
        });
        expect((yield* recordOf(batchPath))?.mergeBatch).toEqual({});
        // The session's own branch is where it was, and counts as merged.
        expect(repository.head(alpha.path)).toBe(alpha.commit);
        expect(yield* worktrees.status(alpha.path)).toMatchObject({ merged: true, aheadCount: 0 });

        yield* worktrees.discardBatch(batchPath, {});
        expect(repository.exists(batchPath)).toBe(false);
        expect(yield* recordOf(batchPath)).toBeUndefined();
        expect(yield* worktrees.cleanupResolved(alpha.path, { lifecycle: {} })).toBe(true);
        expect(repository.exists(alpha.path)).toBe(false);
        expect((yield* recordOf(alpha.path))?.state).toBe("resolved");
      }),
    );
  });

  it.each(["main moved before", "main moves at the last moment", "it may not merge any more"])(
    "merges nothing when %s",
    async (what) => {
      const { repository, run, prepared } = setup();
      await run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const { alpha, batchPath, publication } = yield* prepared;
          const move = () => repository.commit("Later", { "later.txt": "later\n" });
          if (what === "main moved before") move();
          const published = yield* worktrees.publishBatch(batchPath, publication, {
            ...allowed,
            stands: Effect.sync(() => {
              if (what === "main moves at the last moment") move();
              return what !== "it may not merge any more";
            }),
          });
          expect(published).toEqual({ outcome: "changed" });
          expect(repository.contains(repository.branchTip("main"), publication.commit)).toBe(false);
          expect((yield* recordOf(alpha.path))?.state ?? "active").toBe("active");
          expect((yield* recordOf(batchPath))?.mergeBatch).toEqual({});
        }),
      );
    },
  );

  it.each([
    {
      what: "a file of the batch is not committed",
      obstacle: "local-changes",
      summary: "Waiting for alpha.txt",
      detail: (root: string) =>
        `The work passed its check, but it changes files that are not committed in ${root}: alpha.txt. Merging would write over them.`,
      fix: () => "Commit this file or move it away.",
    },
    {
      what: "another branch is checked out",
      obstacle: "target-branch",
      summary: "Waiting for main",
      detail: (root: string) =>
        `The work passed its check, but Cake cannot merge it into main, because ${root} is on other.`,
      fix: (root: string) => `Switch ${root} back to main.`,
    },
    {
      what: "Git refuses",
      obstacle: "git-refused",
      summary: "Waiting for the main checkout",
      detail: () => expect.stringContaining("The work passed its check, but Git could not merge"),
      fix: () => undefined,
    },
  ])("waits and keeps everything when $what", async ({ what, obstacle, summary, detail, fix }) => {
    const { repository, run, refuseMerges, prepared } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const { alpha, batchPath, publication } = yield* prepared;
        if (what === "a file of the batch is not committed")
          repository.write(repository.root, { "alpha.txt": "mine\n" });
        else if (what === "Git refuses") refuseMerges();
        else repository.switchTo("other");
        const { root } = repository;
        expect(yield* worktrees.publishBatch(batchPath, publication, allowed)).toEqual({
          outcome: "blocked",
          obstacle,
          summary,
          detail: detail(root),
          fix: fix(root),
        });
        expect(repository.branchTip("main")).toBe(publication.from);
        if (what === "a file of the batch is not committed")
          expect(repository.read("alpha.txt")).toBe("mine\n");
        expect((yield* recordOf(alpha.path))?.landedTargetCommit).toBeUndefined();
        expect((yield* recordOf(batchPath))?.mergeBatch).toEqual({});
      }),
    );
  });

  it.each([
    { moment: "before main moves", may: true, merged: true },
    { moment: "before main moves", may: false, merged: false },
    // It happened, so it is saved whoever may decide now.
    { moment: "after main moved", may: false, merged: true },
  ] as const)(
    "settles a merge that a crash interrupted $moment (still allowed: $may)",
    async ({ moment, may, merged }) => {
      const { repository, run, crash, prepared } = setup();
      const afterCrash = crash(moment);
      const { alpha, batchPath, publication } = await run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const ready = yield* prepared;
          yield* Effect.exit(worktrees.publishBatch(ready.batchPath, ready.publication, allowed));
          return ready;
        }),
      );
      afterCrash();
      await run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          // The real service also counts the lines of each member.
          expect((yield* recordOf(batchPath))?.mergeBatch?.publishing).toMatchObject(publication);
          // It is still needed.
          yield* worktrees.discardBatch(batchPath, {});
          expect(yield* recordOf(batchPath)).toBeDefined();

          yield* worktrees.recoverBatch(batchPath, { ...allowed, stands: Effect.succeed(may) });
          expect((yield* recordOf(batchPath))?.mergeBatch).toEqual({});
          expect(repository.branchTip("main")).toBe(merged ? publication.commit : publication.from);
          expect(repository.status(repository.root)).toEqual([]);
          expect((yield* recordOf(alpha.path))?.landedTargetCommit).toBe(
            merged ? publication.commit : undefined,
          );
        }),
      );
    },
  );

  it.each(["continues", "gives up"])(
    "pauses a rebase at a conflict until the session %s",
    async (how) => {
      const { repository, run, work } = setup();
      await run(
        Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const alpha = yield* work("alpha", { "shared.txt": "alpha\n", "alpha.txt": "alpha\n" });
          const main = repository.commit("Change main", { "shared.txt": "main\n" });
          expect(yield* worktrees.status(alpha.path)).toMatchObject({
            aheadCount: 1,
            behindCount: 1,
            merged: false,
            rebasing: false,
          });
          const conflict = { outcome: "resolving", files: ["shared.txt"] };
          expect(yield* worktrees.rebase(alpha.path)).toEqual(conflict);
          expect(yield* worktrees.headState(alpha.path)).toMatchObject({ rebasing: true });
          expect(yield* worktrees.rebase(alpha.path)).toEqual(conflict);
          expect(repository.read("shared.txt", alpha.path)).toContain("<<<<<<<");
          expect(repository.read("alpha.txt", alpha.path)).toBe("alpha\n");

          if (how === "gives up") repository.abortRebase(alpha.path);
          else repository.continueRebase(alpha.path, { "shared.txt": "both\n" });
          const head = repository.head(alpha.path);
          expect(yield* worktrees.headState(alpha.path)).toMatchObject({
            head,
            changedFiles: [],
            rebasing: false,
          });
          if (how === "gives up") return expect(head).toBe(alpha.commit);
          expect(repository.parentOf(head)).toBe(main);
          expect(repository.messageOf(head)).toBe("Work of alpha");
          expect(yield* worktrees.rebase(alpha.path)).toEqual({ outcome: "rebased" });
          expect(repository.head(alpha.path)).toBe(head);
        }),
      );
    },
  );

  it("merges one session directly, and asks for new validation when main changed its files", async () => {
    const { repository, run, work } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const alpha = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const beta = yield* work("beta", { "alpha.txt": "alpha\n", "beta.txt": "beta\n" });
        const gamma = yield* work("gamma", { "shared.txt": "gamma\n" });
        const main = repository.commit("Change main", { "main.txt": "main\n" });
        const land = ({ name, path, commit }: typeof alpha, whilePermitted?: LandingPermission) =>
          worktrees.land(
            path,
            `land-${name}`,
            { strategy: "preserve", expectedSourceCommit: commit, automaticSessionId: name },
            undefined,
            undefined,
            whilePermitted,
          );
        const stale = yield* refusalOf(land({ ...alpha, commit: main }));
        expect(stale.message).toContain("Merge readiness is stale");
        const refused = new ManagedWorktreeError({ operation: "test", message: "Not any more" });
        const denied = yield* refusalOf(land(alpha, () => Effect.fail(refused)));
        expect(denied.message).toContain("Not any more");
        expect(repository.branchTip("main")).toBe(main);

        const ready = { ...alpha, commit: repository.head(alpha.path) };
        expect(repository.parentOf(ready.commit), "the branch was already rebased").toBe(main);
        const landed = yield* land(ready);
        expect(landed).toEqual({ outcome: "landed", commit: ready.commit });
        expect(repository.branchTip("main")).toBe(ready.commit);
        expect(yield* recordOf(alpha.path)).toMatchObject({
          state: "landed",
          landedTargetCommit: ready.commit,
          automaticLandingReceipt: { sessionId: "alpha", commit: ready.commit },
        });

        // Main got the same file from alpha.
        const again = yield* land(beta);
        expect(again).toEqual({
          outcome: "revalidation-required",
          commit: repository.head(beta.path),
        });
        expect(repository.branchTip("main")).toBe(ready.commit);

        repository.commit("Conflict", { "shared.txt": "main\n" });
        expect(yield* land(gamma)).toMatchObject({
          outcome: "resolving",
          files: ["shared.txt"],
          repairFingerprint: expect.any(String),
        });
      }),
    );
  });

  it("removes a resolved worktree only without uncommitted files, and its branch only if it merged", async () => {
    const { repository, run, work } = setup();
    await run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const alpha = yield* work("alpha", { "alpha.txt": "alpha\n" });
        const branch = repository.branchOf(alpha.path) ?? "";
        repository.write(alpha.path, { "notes.txt": "mine\n" });
        const kept = yield* refusalOf(worktrees.cleanupResolved(alpha.path, { lifecycle: {} }));
        expect(kept.message).toContain("notes.txt");
        expect(kept.retentionKind).toBe("protected");
        expect(repository.read("notes.txt", alpha.path)).toBe("mine\n");

        repository.write(alpha.path, { "notes.txt": undefined });
        expect(yield* worktrees.cleanupResolved(alpha.path, { lifecycle: {} })).toBe(true);
        expect(repository.exists(alpha.path)).toBe(false);
        expect(repository.branchTip(branch)).toBe(alpha.commit);
        expect(yield* recordOf(alpha.path)).toMatchObject({
          state: "resolved",
          keptSourceCommit: alpha.commit,
        });

        const { worktreePath, branch: unused } = yield* createCheckout(repository.root);
        expect(yield* worktrees.cleanupResolved(worktreePath, { lifecycle: {} })).toBe(true);
        expect(repository.hasBranch(unused)).toBe(false);
      }),
    );
  });
});
