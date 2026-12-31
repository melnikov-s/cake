import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import {
  compareWithTarget,
  repeatedFailure,
} from "../../../../src/domain/worktrees/mergeQueuePause";
import {
  ManagedWorktrees,
  type CommandResult,
} from "../../../../src/services/worktrees/ManagedWorktrees";
import {
  isLanded,
  lastCheck,
  minute,
  runningBatch,
  settled,
  why,
} from "../../../helpers/merge-queue/harness";
import type { Cake } from "../../../helpers/merge-queue/memory";
import {
  commitOnBatch,
  runAll,
  setupSteps,
  wayOut,
  type StepsProject,
} from "../../../helpers/merge-queue/steps";

/** What happens when the check of a batch fails because of what the target branch already has. */

/** The agent runs the failed tests on main alone, and pauses the batch with what that showed. */
const pausesBatch = (project: StepsProject, cake: Cake) => {
  let run = "";
  project.agent.act = (text) =>
    Effect.gen(function* () {
      // Each batch has a session of its own.
      const agent = cake.as(project.agent.asks.at(-1) ?? "");
      if (text.includes("Result of your command")) yield* agent.pause(run, "Main is broken");
      else run = (yield* agent.diagnose(project.steps.tests)).batchId;
      return "complete" as const;
    });
};
const isPaused = (queue: { readonly paused?: unknown } | undefined) => queue?.paused !== undefined;
const instructions = (cake: Cake) =>
  cake.notices.pipe(
    Effect.map((notices) => notices.map((item) => item.autoMergeOutcome?.instructions ?? "")),
  );
/** Finished work of a session on the fast track. */
const mergeFast = Effect.fn("mergeFast")(function* (
  project: StepsProject,
  cake: Cake,
  sessionId: string,
  files: Readonly<Record<string, string>>,
) {
  yield* cake.join(sessionId, files, { queued: false, needsQueueCheck: true });
  const chat = projectChatSessionId(project.root);
  expect(yield* cake.storage.setFastTrack(sessionId, chat, true)).toBeUndefined();
  yield* cake.until(() => cake.request(sessionId).pipe(Effect.map(isLanded)));
});
const passes = Effect.fn("passes")(function* (cake: Cake, count = 4) {
  for (let round = 0; round < count; round += 1) yield* cake.pass;
});

it("pauses a batch for a failure of main, tells Project Chat, and goes on by itself after the repair", async () => {
  const project = setupSteps();
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* mergeFast(project, cake, "culprit", { "shared.txt": "FAILING\n" });
      const broken = project.main();
      pausesBatch(project, cake);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until(isPaused);

      // The agent knows where to look first, and what the run on main means.
      expect(project.agent.asked[0]).toContain("Merged into main without a full check");
      expect(project.agent.asked[0]).toContain(`culprit work: session culprit, commit ${broken}`);
      expect(project.agent.asked[1]).toContain("main alone fails the same way (a.test.ts > adds)");
      expect(queue).toMatchObject({
        paused: { summary: "Check fails on main", cause: "target", resumes: true, merged: [] },
      });
      expect(queue?.stopped).toBeUndefined();
      expect(queue?.problem).toBeUndefined();
      expect(queue?.paused?.detail).toContain("a.test.ts > adds");
      expect(queue?.paused?.detail).toContain("Main is broken");

      const [notice, ...others] = yield* cake.notices;
      expect(others).toEqual([]);
      expect(notice?.autoMergeOutcome?.message).toContain("The merge batch is paused");
      expect(notice?.autoMergeOutcome?.message).toContain("a.test.ts > adds");
      const [told = ""] = yield* instructions(cake);
      for (const part of [
        `culprit work: session culprit, commit ${broken}`,
        "fast track",
        "worktrees.assignQueueRepair",
        "Do not restart it",
        "While a session that you named works on the repair, the waiting work has its next step",
      ])
        expect(told).toContain(part);
      expect(told).not.toContain("link that session");
      expect(yield* cake.stuck).toEqual(["alpha"]);

      // Nothing checks again what is known to fail, also not with work that joins later.
      const checks = project.ran("tests").length;
      yield* cake.join("later", { "later.txt": "later\n" });
      yield* passes(cake);
      yield* cake.wait(30 * minute);
      yield* passes(cake);
      expect(project.ran("tests")).toHaveLength(checks);
      expect(yield* cake.batches).toHaveLength(1);
      expect(yield* cake.notices).toHaveLength(1);

      yield* cake.deliver;
      yield* cake.startWorker("fixer");
      yield* cake.as(chat).assignRepair("fixer");
      yield* passes(cake);
      expect(yield* cake.stuck).toEqual([]);
      expect((yield* cake.work)?.workers).toMatchObject([
        { sessionId: "fixer", role: "repair-target", task: "Repairing main: 1 failing test" },
      ]);
      // As long as it works, nobody has to be told anything.
      yield* cake.wait(30 * minute);
      yield* passes(cake);
      expect(yield* cake.notices).toEqual([]);
      expect(yield* cake.batches).toHaveLength(1);

      project.active.delete("fixer");
      yield* mergeFast(project, cake, "repair", { "shared.txt": "repaired\n" });
      yield* cake.wait(minute);
      yield* cake.until(settled);
      expect(yield* cake.paused).toEqual([]);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "later", outcome: "merged" },
      ]);
      expect((yield* cake.work)?.workers ?? []).toEqual([]);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
  expect(project.prompts).toEqual([]);
  // The agent repaired nothing itself, and what reached main was checked with the repair.
  expect(project.subjects()).toEqual([
    "Work of later",
    "Work of alpha",
    "Work of repair",
    "Work of culprit",
    "Base",
  ]);
  expect(project.ran("tests").at(-1)).toBe(project.main());
});

it("does not take a failure of the batch for one of main", async () => {
  const project = setupSteps();
  const refusals: string[] = [];
  await project.start((cake) =>
    Effect.gen(function* () {
      // Main has a failure of its own, in another step, which the batch repairs.
      project.commit("Break the types", { "types.txt": "BROKEN\n" });
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n", "types.txt": "fine\n" });
      const alpha = yield* cake.reviewed("alpha");
      const runs = [
        [project.steps.tests, []],
        [project.steps.types, []],
        [project.steps.tests, [alpha]],
      ] as const;
      let turn = 0;
      let last = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          const agent = cake.as("agent");
          if (last) refusals.push(yield* why(agent.pause(last)));
          else refusals.push(yield* why(agent.pause("no-run")));
          const next = runs[turn];
          turn += 1;
          if (next) last = (yield* agent.diagnose(next[0], ...next[1])).batchId;
          else yield* agent.goOn({ sessions: [alpha], ...(yield* wayOut(cake, project)) });
          return "complete" as const;
        });
      yield* cake.until(settled);
      expect(yield* cake.paused).toEqual([]);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
  expect(refusals).toEqual([
    expect.stringContaining("no-run is no finished run on the target alone"),
    expect.stringContaining("The command passed on main alone."),
    expect.stringContaining("It failed in another way"),
    expect.stringContaining("is no finished run on the target alone"),
  ]);
  for (const text of project.agent.asked) expect(text).not.toContain("alone fails the same way");
  expect(project.subjects()[0]).toBe("Merge queue repair: Fix");
});

it.each(["does nothing any more", "is closed"])(
  "tells Project Chat when the session that repairs main %s, and still goes on after a later repair",
  async (how) => {
    const project = setupSteps();
    const chat = projectChatSessionId(project.root);
    project.commit("Break main", { "shared.txt": "FAILING\n" });
    await project.start((cake) =>
      Effect.gen(function* () {
        pausesBatch(project, cake);
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until(isPaused);
        yield* cake.deliver;
        const { worktreePath } = yield* cake.startWorker("fixer");
        yield* cake.as(chat).assignRepair("fixer");
        yield* passes(cake);
        project.active.delete("fixer");
        if (how === "is closed")
          yield* (yield* ManagedWorktrees).cleanupResolved(worktreePath, { lifecycle: {} });
        else {
          // A question to the user is no end.
          project.waitingForInput.add("fixer");
          yield* cake.pass;
          yield* cake.wait(10 * minute);
          yield* cake.pass;
          expect(yield* cake.notices).toEqual([]);
          project.waitingForInput.delete("fixer");
          yield* cake.pass;
          expect(yield* cake.notices).toEqual([]);
          yield* cake.wait(minute);
        }
        const queue = yield* cake.pass;
        expect(queue?.paused?.detail).toContain(
          `“fixer work”: It ${how === "is closed" ? "was closed" : "ended"} without a repair on main.`,
        );
        yield* cake.pass;
        expect(yield* cake.stuck).toEqual(["alpha"]);
        const [told, ...others] = yield* instructions(cake);
        expect(others).toEqual([]);
        expect(told).toContain("fixer work left no repair on main");
        yield* cake.deliver;
        yield* passes(cake);
        expect(yield* cake.notices).toEqual([]);

        // Nobody was named for this one.
        yield* mergeFast(project, cake, "repair", { "shared.txt": "repaired\n" });
        yield* cake.until(settled);
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Work of repair", "Break main", "Base"]);
  },
);

it.each(["before", "after"])(
  "keeps a batch paused across a restart of Cake, with the repair %s it",
  async (when) => {
    const project = setupSteps();
    project.commit("Break main", { "shared.txt": "FAILING\n" });
    const repair = () => project.commit("Repair main", { "shared.txt": "repaired\n" });
    await project.start((cake) =>
      Effect.gen(function* () {
        pausesBatch(project, cake);
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until(isPaused);
        yield* cake.deliver;
      }),
    );
    const checks = project.ran("tests").length;
    if (when === "before") repair();
    await project.start((cake) =>
      Effect.gen(function* () {
        if (when === "after") {
          yield* passes(cake);
          expect((yield* cake.pass)?.paused?.summary).toBe("Check fails on main");
          expect(project.ran("tests")).toHaveLength(checks);
          expect(yield* cake.notices).toEqual([]);
          repair();
        }
        yield* cake.until(settled);
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
  },
);

it("goes on together with the repair if that waits in the queue", async () => {
  const project = setupSteps();
  const chat = projectChatSessionId(project.root);
  project.commit("Break main", { "shared.txt": "FAILING\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      pausesBatch(project, cake);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(isPaused);
      yield* cake.startWorker("repair");
      yield* cake.as(chat).assignRepair("repair");
      yield* cake.wait(minute);
      yield* cake.join("repair", { "shared.txt": "repaired\n" }, { minutesAgo: 0 });
      yield* cake.user.hold(["repair"], true, "Not yet");
      yield* cake.wait(10 * minute);
      yield* passes(cake);
      expect((yield* cake.pass)?.paused).toBeDefined();
      yield* cake.user.hold(["repair"], false);
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "repair", outcome: "merged" },
      ]);
    }),
  );
});

it.each(["the user", "Project Chat"])(
  "goes on with the batch of %s, and starts nothing else, where no batch starts by itself",
  async (by) => {
    const project = setupSteps();
    const chat = projectChatSessionId(project.root);
    project.commit("Break main", { "shared.txt": "FAILING\n" });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* setEnabled(project.root, false);
        pausesBatch(project, cake);
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("other", { "other.txt": "other\n" }, { minutesAgo: 50 });
        const starter = by === "the user" ? cake.user : cake.as(chat);
        yield* starter.start(yield* cake.reviewed("alpha"));
        yield* cake.until(isPaused);
        expect((yield* instructions(cake))[0]).toContain("The fast track is not available here");
        yield* cake.deliver;

        yield* cake.startWorker("repair");
        yield* cake.as(chat).assignRepair("repair");
        yield* cake.wait(minute);
        yield* cake.join("repair", { "shared.txt": "repaired\n" }, { minutesAgo: 0 });
        yield* passes(cake);
        // It does not start by itself, so somebody has to hear of it.
        expect((yield* instructions(cake)).join()).toContain("left no repair on main");
        expect((yield* cake.pass)?.paused?.detail).toContain("no batch starts by itself");
        expect(yield* cake.batches).toHaveLength(1);

        const { commit } = yield* cake.reviewed("repair");
        yield* starter.mergeNow({ sessions: [{ sessionId: "repair", commit }] });
        yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
        expect(yield* cake.paused).toEqual([]);
        yield* passes(cake);
        expect(yield* cake.request("other")).toMatchObject({ state: "ready" });
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Work of repair", "Break main", "Base"]);
  },
);

it.each(["Project Chat", "the user"])(
  "starts a paused batch again when %s wants that",
  async (by) => {
    const project = setupSteps();
    project.commit("Break main", { "shared.txt": "FAILING\n" });
    await project.start((cake) =>
      Effect.gen(function* () {
        pausesBatch(project, cake);
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until(isPaused);
        yield* cake.deliver;
        if (by === "Project Chat") expect((yield* cake.restart).sessionIds).toEqual(["alpha"]);
        else yield* cake.startNow;
        // Main still fails, so it pauses again, and that is told again.
        yield* cake.until(() => cake.batches.pipe(Effect.map((batches) => batches.length === 2)));
        yield* cake.until(isPaused);
        yield* cake.pass;
        expect(yield* cake.notices).toHaveLength(1);
      }),
    );
    expect(project.subjects()).toEqual(["Break main", "Base"]);
  },
);

it("ends a pause when nothing waits for it any more", async () => {
  const project = setupSteps();
  project.commit("Break main", { "shared.txt": "FAILING\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      pausesBatch(project, cake);
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(isPaused);
      yield* cake.storage.invalidateAutoMerge(workspace);
      yield* cake.until(settled);
      yield* cake.pass;
      expect(yield* cake.paused).toEqual([]);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
});

it("merges a running batch now although main fails the same way", async () => {
  const project = setupSteps();
  project.commit("Break main", { "shared.txt": "FAILING\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      let run = "";
      project.agent.act = (text) =>
        Effect.gen(function* () {
          const agent = cake.as("agent");
          if (text.includes("Result of your command")) {
            yield* cake.user.mergeNow(yield* runningBatch(cake));
            expect(yield* why(agent.pause(run))).toContain("has ended");
          } else run = (yield* agent.diagnose(project.steps.tests)).batchId;
          return "complete" as const;
        });
      yield* cake.until(settled);
      expect(yield* cake.paused).toEqual([]);
      expect((yield* lastCheck(cake)).result).toBe("exit");
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Break main", "Base"]);
});

describe("compareWithTarget", () => {
  const target = "a".repeat(40);
  const script = "check-types && run-tests";
  const failed = (about: Partial<Extract<CommandResult, { passed: false }>>): CommandResult => ({
    passed: false,
    reason: "exit",
    output: "",
    ...about,
  });
  const check = (about: object) => ({
    passed: false as const,
    reason: "exit" as const,
    message: "",
    logPath: "",
    ...about,
  });
  const tests = check({ step: 1, failedTests: { names: ["a > adds", "b > reads"] } });
  const types = check({ step: 0, error: "src/a.ts(3,5): error TS2322: Not a string" });
  const silent = check({ step: 0 });

  it.each([
    ["the same test", tests, "vitest a", failed({ failedTests: { names: ["a > adds"] } }), true],
    ["other tests", tests, "run-tests", failed({ failedTests: { names: ["c > adds"] } }), false],
    ["no test by name", tests, "run-tests", failed({}), false],
    [
      "the same error on another line",
      types,
      "tsc",
      failed({ error: "src/a.ts(9,1): error TS2322: Not a string" }),
      true,
    ],
    [
      "another error of the same step",
      types,
      "check-types",
      failed({ error: "src/b.ts(3,5): error TS2322: Not a string" }),
      false,
    ],
    ["the same step without a word", silent, "check-types", failed({}), true],
    ["another command without a word", silent, "false", failed({}), false],
    ["a pass", tests, "run-tests", { passed: true, output: "" } as CommandResult, false],
    [
      "the time limit",
      tests,
      "run-tests",
      failed({ reason: "timeout", failedTests: { names: ["a > adds"] } }),
      false,
    ],
  ])("compares %s", (_name, before, command, result, same) => {
    const run = compareWithTarget(
      { checks: [before], script, target },
      { branch: "main", target, command, result },
    );
    expect("failure" in run).toBe(same);
  });

  it.each([
    ["the step itself", tests, "run-tests", "failed-tests"],
    [
      "the file of a failed test",
      check({ step: 1, failedTests: { names: ["tests/a.test.ts > adds"] } }),
      "pnpm vitest tests/a.test.ts",
      "failed-tests",
    ],
    ["a step without tests", types, "check-types", "failed-step"],
    ["another command", tests, "git log -3", undefined],
  ])("tells what a command repeats: %s", (_name, failure, command, repeats) => {
    expect(repeatedFailure([failure], script, command)).toBe(repeats);
  });

  it("compares nothing with another commit of the target", () => {
    const result = failed({ failedTests: { names: ["a > adds"] } });
    const run = compareWithTarget(
      { checks: [tests], script, target },
      { branch: "main", target: "b".repeat(40), command: "run-tests", result },
    );
    expect(run).toEqual({ refusal: expect.stringContaining("the check of the batch failed on") });
  });
});

it("keeps work that joined the batch and its repair through a pause", async () => {
  const project = setupSteps();
  const { agent } = project;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* mergeFast(project, cake, "culprit", { "shared.txt": "FAILING\n" });
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      agent.act = () =>
        Effect.gen(function* () {
          yield* cake.join("later", { "later.txt": "later\n" }, { minutesAgo: 0 });
          const { commit: checked } = yield* lastCheck(cake);
          const { commit } = commitOnBatch(project, { "alpha.txt": "typed\n" });
          const recheck = runAll(project, checked);
          yield* cake.as(agent.asks.at(-1) ?? "").goOn({
            sessions: [yield* cake.reviewed("alpha")],
            repair: { target: project.main(), commit, reason: "Type of alpha" },
            ...(recheck ? { recheck } : null),
          });
          // The next failure is the one that main already has.
          pausesBatch(project, cake);
          return "complete" as const;
        });
      yield* cake.until(isPaused);
      const [paused] = yield* cake.paused;
      expect(paused?.requestIds).toHaveLength(2);
      const [batch] = yield* cake.batches;
      expect(batch?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "left" },
        { sessionId: "later", outcome: "left" },
      ]);

      yield* mergeFast(project, cake, "repair", { "shared.txt": "repaired\n" });
      yield* cake.until(settled);
      const [next] = yield* cake.batches;
      expect(next).toMatchObject({
        carriedRepairs: [{ reason: "Type of alpha", applied: { commit: project.main() } }],
      });
      expect(next?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "later", outcome: "merged" },
      ]);
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Type of alpha",
    "Work of later",
    "Work of alpha",
    "Work of repair",
    "Work of culprit",
    "Base",
  ]);
  expect(project.ran("tests").at(-1)).toBe(project.main());
});

it("keeps work that the user added during the repair, where only the user starts batches", async () => {
  const project = setupSteps();
  project.commit("Break main", { "shared.txt": "FAILING\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* setEnabled(project.root, false);
      pausesBatch(project, cake);
      const decides = project.agent.act;
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("added", { "added.txt": "added\n" }, { minutesAgo: 0 });
      yield* cake.join("other", { "other.txt": "other\n" }, { minutesAgo: 0 });
      project.agent.act = (text) =>
        Effect.gen(function* () {
          const { batchId } = yield* runningBatch(cake);
          // The batch pauses before it could take this.
          if (text.includes("Result of your command"))
            yield* cake.user.add(batchId, yield* cake.reviewed("added"));
          return decides ? yield* decides(text) : "complete";
        });
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until(isPaused);
      expect((yield* cake.batches)[0]?.sessions.map((item) => item.sessionId)).toEqual(["alpha"]);

      project.commit("Repair main", { "shared.txt": "repaired\n" });
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "added", outcome: "merged" },
      ]);
      yield* passes(cake);
      expect(yield* cake.request("other")).toMatchObject({ state: "ready" });
    }),
  );
});
