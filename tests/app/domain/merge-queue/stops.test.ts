import { Effect, Schema, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import type { ProjectSettings } from "../../../../src/contracts/application/application-data";
import type { MergeQueue } from "../../../../src/contracts/worktrees/auto-merge";
import { ManagedMergeQueue } from "../../../../src/contracts/worktrees/merge-manager";
import { problemText } from "../../../../src/contracts/worktrees/merge-stop-text";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { createCakeMergeQueueOperations } from "../../../../src/domain/worktrees/cake-merge-queue-operations";
import { CakeOperationRegistry } from "../../../../src/services/agent/runtime/cake-operation-registry";
import { WorktreeLandingCoordinator } from "../../../../src/services/worktrees/WorktreeLandingCoordinator";
import { messages, minute, settled, why } from "../../../helpers/merge-queue/harness";
import {
  failure,
  mentions,
  setup,
  type Cake,
  type Project,
} from "../../../helpers/merge-queue/memory";

/** Why the merge queue stops, whom Cake tells, and what lets it go on. */

/** A project whose check fails in the runs with these numbers because the Mac slept. */
function checkWithNaps(naps: ReadonlyArray<number>) {
  const project = setup({ mergeCheckCommand: "sleepy" });
  const runs: string[] = [];
  project.program("sleepy", ({ commit }) =>
    Effect.gen(function* () {
      runs.push(commit);
      if (!naps.includes(runs.length)) return {};
      yield* TestClock.adjust(20 * minute);
      return { exit: 1, slept: 20 * minute, output: "Test timed out\n" };
    }),
  );
  return { ...project, checks: () => runs };
}
const breakMain = (project: Project) =>
  void project.commit("Break main", { "shared.txt": "BROKEN\n" });
/** `worktrees.mergeQueue` as an agent calls it, with the check of its result. */
const readQueue = Effect.fn("readQueue")(function* (cake: Cake, root: string) {
  const { inspect } = cake.as(projectChatSessionId(root));
  const run = Effect.runPromiseWith(yield* Effect.context<Effect.Services<typeof inspect>>());
  const unused = () => Promise.reject(new Error("Only reads"));
  const operations = new CakeOperationRegistry(
    createCakeMergeQueueOperations({
      inspect: () => run(inspect),
      runCommand: unused,
      startBatch: unused,
      addToBatch: unused,
      requestCorrection: unused,
      rejectWork: unused,
      stopBatch: unused,
      hold: unused,
      setBatchStart: unused,
      assignRepair: unused,
      mergeNow: unused,
    }),
  );
  const { json } = yield* Effect.promise(() =>
    operations.invoke(
      { command: "worktrees.mergeQueue", input: {} },
      { signal: new AbortController().signal, toolCallId: "read", runtime: {} },
    ),
  );
  return yield* Schema.decodeUnknownEffect(ManagedMergeQueue)(json);
});

it("wakes Project Chat once when main fails its own check, and merges after its repair", async () => {
  const project = setup();
  project.commit("Break main", { "shared.txt": "BROKEN\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("The agent did not decide");
      expect(queue?.problem?.failure).toContain("this is BROKEN");
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
      expect(yield* cake.stuck).toEqual(["alpha"]);
      const notices = yield* cake.notices;
      expect(notices).toMatchObject([
        {
          coordinatorSessionId: projectChatSessionId(project.root),
          status: "blocked",
          autoMergeOutcome: { merged: false, message: expect.stringContaining("did not decide") },
        },
      ]);
      expect(notices[0]).not.toHaveProperty("userInputOnly");
      // The user reads the message. IDs and commands are only for Project Chat.
      expect(notices[0]?.autoMergeOutcome?.message).toContain("“alpha work” keeps its place");
      expect(notices[0]?.autoMergeOutcome?.message).not.toMatch(/\(alpha\)|worktrees\./);
      expect(notices[0]?.autoMergeOutcome?.instructions).toContain("alpha work (alpha)");
      expect(notices[0]?.autoMergeOutcome?.instructions).toContain("worktrees.restartMergeQueue");
      const before = project.checks().length;
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);
      expect(yield* cake.notices).toEqual(notices);

      // It had its turn. The user tries the same main again, which fails in the same way.
      yield* cake.deliver;
      yield* cake.startNow;
      // The pass that starts it still shows the old problem.
      yield* cake.pass;
      yield* cake.until((item) => project.checks().length > before && item?.problem !== undefined);
      yield* cake.pass;
      expect(yield* cake.notices).toEqual([]);
      expect(yield* cake.stuck).toEqual(["alpha"]);

      project.commit("Repair main", { "shared.txt": "base\n" });
      expect(yield* cake.restart).toEqual({ sessionIds: ["alpha"] });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
      expect(yield* cake.stuck).toEqual([]);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
});

it("stops without blame when the check runs out of time, and answers each restart of Project Chat", async () => {
  const project = setup({ mergeCheckTimeoutSeconds: 1 });
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue).toMatchObject({
        sessions: [{ sessionId: "alpha", inBatch: false }],
        problem: { summary: "Check ran out of time" },
      });
      const told = {
        autoMergeOutcome: { message: expect.stringContaining("Check ran out of time") },
      };
      expect(yield* cake.notices).toMatchObject([told]);
      yield* cake.deliver;
      yield* cake.restart;
      yield* cake.until((item) => project.checks().length === 2 && item?.problem !== undefined);
      expect(yield* cake.notices).toMatchObject([told]);
      expect(project.subjects()).toEqual(["Base"]);
      project.release();
      yield* cake.restart;
      yield* cake.until(settled);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("repeats a check that failed while the Mac slept, and then merges everything", async () => {
  const project = checkWithNaps([1]);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  const [first, second, ...others] = project.checks();
  expect(second).toBe(first);
  expect(others).toEqual([]);
});

it("stops without blame when the Mac sleeps during every repeat, and merges after a restart", async () => {
  const project = checkWithNaps([1, 2, 3]);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Mac slept during the check");
      expect(queue?.problem?.detail).toBe(
        "The Mac slept while the check was running. Tests and connections can time out during sleep, so this failure does not show whether the work is good.\n\nThe last check took 20 minutes, and the Mac was asleep for about 20 minutes of that. It ended in the command “sleepy”. Cake ran the check 3 times, and the Mac slept each time.",
      );
      expect(project.checks()).toHaveLength(3);
      expect(project.subjects()).toEqual(["Base"]);
      for (const sessionId of ["alpha", "beta"])
        expect(yield* cake.request(sessionId)).toMatchObject({
          state: "ready",
          readyToMerge: true,
        });
      expect(yield* cake.notices).toMatchObject([
        { autoMergeOutcome: { message: expect.stringContaining("Keep the Mac awake") } },
      ]);
      yield* cake.restart;
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.checks()).toHaveLength(4);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("starts nothing again by itself after a stop while batches start manually, until Project Chat does", async () => {
  const project = setup();
  project.commit("Break main", { "shared.txt": "BROKEN\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toHaveLength(1);
      yield* cake.startBatches("manual");
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      const before = project.checks().length;
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      project.commit("Repair main", { "shared.txt": "repaired\n" });
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);

      expect(yield* cake.restart).toEqual({ sessionIds: ["alpha"] });
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      expect(yield* cake.notices).toEqual([]);
      expect((yield* cake.batches)[0]).toMatchObject({
        startedBy: "project-chat",
        sessions: [{ sessionId: "alpha", outcome: "merged" }],
      });
      // Nobody asked for the work that joined since.
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(yield* cake.request("beta")).toMatchObject({ state: "ready" });
      expect(yield* why(cake.restart)).toContain("has not stopped");
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
});

it("tells Project Chat again after a restart of Cake only of a stop that it has not heard of", async () => {
  const project = setup();
  project.commit("Break main", { "shared.txt": "BROKEN\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toHaveLength(1);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.pass;
      // The new check may pass, so the old notice is out of date.
      expect(yield* cake.notices).toEqual([]);
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toHaveLength(1);
      yield* cake.deliver;
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toEqual([]);
      expect(yield* cake.stuck).toEqual(["alpha"]);
    }),
  );
});

it("tells Project Chat of a batch that waits for uncommitted files, until they are gone", async () => {
  const project = setup();
  project.repository.write(project.root, { "shared.txt": "mine\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "shared.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem?.summary === "Waiting for shared.txt");
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Waiting for shared.txt.",
          `The work passed its check, but it changes files that are not committed in ${project.root}: shared.txt. Merging would write over them.`,
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Commit this file or move it away. Then the queue goes on by itself.",
        ],
      ]);
      project.repository.write(project.root, { "shared.txt": "base\n" });
      yield* cake.until(settled);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("tells Project Chat of a batch that waits for the target branch, until it is checked out", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      project.repository.switchTo("other");
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Waiting for main.",
          `The work passed its check, but Cake cannot merge it into main, because ${project.root} is on other.`,
          "Nothing was merged. “alpha work” keeps its place and waits.",
          `Switch ${project.root} back to main. Then the queue goes on by itself.`,
        ],
      ]);
      project.repository.switchTo("main");
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("tells Project Chat of work whose merge outside the queue is stuck", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspacePath = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const { state } = yield* WorktreeLandingCoordinator;
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        operations: new Map(current.operations).set(workspacePath, {
          operationId: "outside",
          sessionId: "alpha",
          workspacePath,
          kind: "landing",
          phase: "stalled",
          allowDirtyTarget: false,
        }),
      }));
      yield* cake.pass;
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Another merge of this session is unfinished.",
          "This session has a merge outside the queue, which is not finished.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "That merge has to be finished or canceled in the session. Then the queue goes on by itself.",
        ],
      ]);
    }),
  );
  expect(project.checks()).toEqual([]);
});

it("tells Project Chat of work that no check command or merge manager will ever start", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 1 });
      expect((yield* cake.restart.pipe(Effect.flip)).message).toContain("not stopped");
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual([]);

      project.configure({ mergeQueueEnabled: false });
      const off = yield* cake.pass;
      expect(off?.problem).toMatchObject({
        summary: "The merge queue is off",
        fix: "Switch the merge queue on again, or merge the session directly.",
      });
      project.configure({ mergeQueueEnabled: true });
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual([]);
      project.prompts.length = 0;

      project.configure({ mergeCheckCommand: "" });
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: The project has no check command.",
          "The queue merges only what passed a check, and this project has no check command.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Add a check command in Project settings. Then the queue goes on by itself.",
        ],
      ]);

      project.configure({ mergeCheckCommand: "true" });
      project.manage("manager");
      yield* cake.pass;
      // The manager decides when this merges.
      expect(yield* cake.stuck).toEqual([]);
      expect(yield* cake.notices).toEqual([]);
      expect((yield* cake.restart.pipe(Effect.flip)).message).toContain("merge manager");

      project.closed.set("manager", "resolved");
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Merge manager is gone.",
          "The merge manager cannot decide any more: it is resolved. Nothing merges by itself.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Choose another one in Project settings. Then the merge manager decides when it starts again, or you start it yourself.",
        ],
      ]);
    }),
  );
  expect(project.checks()).toEqual([]);
});

it("shows who repairs a stopped queue until a batch merges", async () => {
  const project = setup({ mergeCheckCommand: "true && look-for-broken" });
  project.program("look-for-broken", ({ files }) =>
    Effect.succeed({ exit: mentions(files, "BROKEN") ? 1 : 0 }),
  );
  project.commit("Break main", { "shared.txt": "BROKEN\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(projectChatSessionId(project.root));
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("fixer", { "fixed.txt": "fixed\n" }, { queued: false });
      yield* cake.storage.updateAutoMerge(
        "turn-fixer",
        "canceled",
        "",
        undefined,
        undefined,
        false,
      );
      expect(yield* why(chat.assignRepair("fixer"))).toContain("no problem of this queue");
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue).toMatchObject({ stopped: "problem", problem: { cause: "batch" } });
      const [notice] = yield* cake.notices;
      expect(notice?.autoMergeOutcome?.instructions).toContain(
        "name it with worktrees.assignQueueRepair",
      );
      const [batch] = yield* cake.batches;
      expect(batch?.checks.map(({ of, result }) => [of, result])).toEqual([["batch", "exit"]]);
      expect(batch?.checks[0]?.steps).toMatchObject([
        { command: "true", startedAt: expect.any(Number) },
        { command: "look-for-broken", startedAt: expect.any(Number) },
      ]);
      expect(yield* why(chat.assignRepair("nobody"))).toContain("not a session");
      yield* chat.assignRepair("fixer");
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([
        {
          sessionId: "fixer",
          role: "repair-batch",
          task: "Repairing the merge check: look-for-broken fails",
        },
      ]);
      project.commit("Repair main", { "shared.txt": "repaired\n" });
      yield* cake.startNow;
      yield* cake.until(settled);
      expect((yield* cake.work)?.workers ?? []).toEqual([]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
});

it.each<{
  stop: string;
  settings?: Partial<ProjectSettings>;
  prepare?: (project: Project) => void;
  by?: "manager" | "user";
  problem: MergeQueue["problem"];
  /** What the user reads. Numbers of seconds are left out. */
  message: string[];
}>([
  {
    stop: "the agent of a failed batch does not decide",
    prepare: breakMain,
    problem: { summary: "The agent did not decide", detail: "", cause: "batch" },
    message: [
      "The merge check failed, and an agent had to find out how the batch goes on. It ended its turn without a decision.",
      "The command “check.sh” failed, N after the check started.\nCake does not recognize an error in the output. Its last line: this is BROKEN",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "You can leave this to Project Chat. It is told about this and can start the queue again.",
    ],
  },
  {
    stop: "the check runs out of time",
    settings: { mergeCheckTimeoutSeconds: 1 },
    prepare: ({ hold }) => hold(),
    problem: { summary: "Check ran out of time", detail: "", cause: "batch" },
    message: [
      "The check was not finished after N, which is its time limit, so Cake stopped it. Cake does not know why it took so long.",
      "The command “check.sh” was still running.",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "You can leave this to Project Chat. It is told about this and can start the queue again.",
    ],
  },
  {
    stop: "the check crashes",
    settings: { mergeCheckCommand: "sh -c 'kill -SEGV $$'" },
    prepare: ({ program }) => program("sh -c 'kill -SEGV $$'", () => Effect.succeed({ exit: 139 })),
    problem: { summary: "Check crashed", detail: "", cause: "batch" },
    message: [
      "A program in the check crashed, so there is no result. Cake does not know why it crashed.",
      "It crashed with exit code 139, SIGSEGV. The check had run for N. The command “sh -c 'kill -SEGV $$'” was running at that point.",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "You can leave this to Project Chat. It is told about this and can start the queue again.",
    ],
  },
  {
    stop: "a merge manager's batch fails",
    prepare: breakMain,
    by: "manager",
    problem: { summary: "Check failed", detail: "", cause: "batch" },
    message: [
      "Cake checked the sessions of this batch together, so it does not know which one causes this.",
      "The command “check.sh” failed, N after the check started.\nCake does not recognize an error in the output. Its last line: this is BROKEN",
    ],
  },
  {
    stop: "Cake cannot finish the batch",
    prepare: ({ moments }) => {
      moments.replaying = failure("No space left");
    },
    problem: { summary: "Batch stopped", detail: "", cause: "batch" },
    message: [
      "Cake met an error of its own and could not finish the batch. This says nothing about the work.",
      "The error: No space left",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "You can leave this to Project Chat. It is told about this and can start the queue again.",
    ],
  },
  {
    stop: "the user stops it",
    prepare: ({ hold }) => hold(),
    by: "user",
    problem: { summary: "Stopped", detail: "" },
    message: [
      "The user stopped this batch. Nothing failed.",
      "The command “check.sh” was running, N after the check started.",
    ],
  },
])(
  "explains to the user and to Project Chat why the queue stopped after $stop, also after a restart",
  async (item) => {
    const project = setup(item.settings);
    item.prepare?.(project);
    if (item.by === "manager") project.manage("manager");
    const problem = { ...item.problem, detail: expect.stringMatching(/./) };
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        if (item.by === "manager")
          yield* cake
            .as("manager")
            .start(yield* cake.reviewed("alpha"), yield* cake.reviewed("beta"));
        if (item.by === "user") {
          yield* cake.until(() => project.checks().length === 1);
          yield* cake.user.stop;
        }
        yield* cake.until((queue) => queue?.stopped !== undefined);
        const queue = yield* readQueue(cake, project.root);
        expect(queue).toMatchObject({
          stopped: item.by === "user" ? "user" : "problem",
          problem,
          batches: [{ problem }],
        });
        expect(queue.batches[0]?.problem).toEqual(queue.problem);
        const [notice] = yield* cake.notices;
        const text = notice
          ? notice.autoMergeOutcome?.message.replace(/^The merge queue stopped: .*\n\n/, "")
          : queue.problem && problemText(queue.problem);
        expect(text?.replace(/\d+ seconds?/g, "N").split("\n\n")).toEqual(item.message);
        // A stop that somebody wanted, or that the merge manager gets as its result, wakes nobody.
        expect(notice === undefined).toBe(item.by !== undefined);
      }),
    );
    const stored = JSON.parse(project.savedQueue() ?? "");
    expect(stored.data.batches[0].problem).toMatchObject(problem);
    await project.start((cake) =>
      Effect.gen(function* () {
        expect(yield* readQueue(cake, project.root)).toMatchObject({ batches: [{ problem }] });
      }),
    );
  },
);
