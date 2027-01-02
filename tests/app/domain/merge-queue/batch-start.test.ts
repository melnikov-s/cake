import { Effect, Logger } from "effect";
import { expect, it } from "vitest";
import type { ProjectSettings } from "../../../../src/contracts/application/application-data";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { report, setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import { isLanded, minute, settled } from "../../../helpers/merge-queue/harness";
import { setup, type Cake } from "../../../helpers/merge-queue/memory";

/** When the merge queue starts a batch, and what it takes. */

/** A project whose batches collect for 20 minutes. */
function setupBatches(settings: Partial<ProjectSettings>) {
  const project = setup({ mergeBatchMinutes: 20, ...settings });
  return {
    ...project,
    joins: (cake: Cake, ...sessionIds: string[]) =>
      Effect.forEach(
        sessionIds,
        (sessionId) =>
          cake.join(sessionId, { [`${sessionId}.txt`]: `${sessionId}\n` }, { minutesAgo: 0 }),
        { discard: true },
      ),
    /** What each batch took, oldest first. */
    batchesOf: (cake: Cake) =>
      cake.batches.pipe(
        Effect.map((batches) =>
          batches
            .toReversed()
            .map(({ sessions }) => sessions.map(({ sessionId }) => sessionId).sort()),
        ),
      ),
    nextBatch: (cake: Cake) =>
      cake.pass.pipe(
        Effect.andThen(cake.as(projectChatSessionId(project.root)).inspect),
        Effect.map(({ nextBatch }) => nextBatch),
      ),
  };
}

it("finishes the running batch when batches wait for the user from now on, and starts no other", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.startBatches("manual");
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      project.release();
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      // The user wants it this way, so the queue reports no problem and no start.
      expect(queue).toEqual({
        projectPaths: [project.root],
        sessions: [{ sessionId: "beta", inBatch: false }],
      });
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      // The time of beta is over, so its batch starts at once.
      yield* cake.startBatches("automatic");
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("takes in finished work while batches wait for the user, and merges only what the user starts", async () => {
  const project = setup();
  const decisions: unknown[] = [];
  const capture = Logger.layer([
    Logger.make(({ message }) => {
      if (Array.isArray(message) && message[0] === "Merge queue decision")
        decisions.push(message[1]);
    }),
  ]);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.startBatches("manual");
      const workspacePath = yield* cake.join("beta", { "beta.txt": "beta\n" }, { queued: false });
      const first = yield* cake.request("beta");
      yield* cake.storage.updateAutoMerge(first?.id ?? "", "canceled", "", undefined, undefined);
      // As its instructions say in a project with a merge queue: without a claim that it checked.
      project.executing(["turn-in-manual-mode"]);
      expect(
        yield* report(
          { sessionId: "beta", workingDirectory: workspacePath, sessionDirectory: "" },
          { readyToMerge: true, taskCompleted: true },
        ),
      ).toEqual({ eligible: true });
      yield* cake.storage.updateAutoMerge("turn-in-manual-mode", "ready");
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(yield* cake.pass).toEqual({
        projectPaths: [project.root],
        sessions: [
          { sessionId: "alpha", inBatch: false },
          { sessionId: "beta", inBatch: false },
        ],
      });
      expect(project.checks()).toEqual([]);
      expect(decisions).toEqual([
        expect.objectContaining({ sessionId: "alpha", reason: "waits-for-start" }),
        expect.objectContaining({ sessionId: "beta", reason: "waits-for-start" }),
      ]);

      yield* cake.user.start(yield* cake.reviewed("beta"));
      yield* cake.until((queue) => queue?.sessions.length === 1 && queue.activity === undefined);
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      yield* cake.startNow;
      yield* cake.until(settled);
      expect((yield* cake.batches).map(({ startedBy }) => startedBy)).toEqual(["user", "user"]);
    }).pipe(Effect.provide(capture)),
  );
  expect(project.checks()).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
});

it("lets the batches of one project of a repository wait for the user, and not the other's", async () => {
  const project = setup({}, ["web", "api"]);
  const [web = "", api = ""] = project.projects;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api });
      yield* cake.startBatches("manual", web);
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(queue).toEqual({
        projectPaths: [web],
        sessions: [{ sessionId: "alpha", inBatch: false }],
      });
    }),
  );
});

it.each([
  { autoMerge: true, queue: true, then: "joins the queue, which checks and merges it" },
  { autoMerge: true, queue: false, then: "merges directly" },
  { autoMerge: false, queue: true, then: "stays out of the queue" },
  { autoMerge: false, queue: false, then: "waits for the user" },
])(
  "with Auto-merge $autoMerge and the merge queue $queue, finished delegated work $then",
  async ({ autoMerge, queue }) => {
    const project = setup({ mergeQueueEnabled: queue });
    project.autoMerge(autoMerge);
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
        if (autoMerge) yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
        else {
          for (let round = 0; round < 5; round += 1) expect(yield* cake.pass).toBeUndefined();
          const request = yield* cake.request("alpha");
          expect(request?.state).toBe("ready");
          expect(request?.queuedAt).toBeUndefined();
        }
      }),
    );
    expect(project.checks()).toHaveLength(autoMerge && queue ? 1 : 0);
    expect(project.subjects()).toEqual(autoMerge ? ["Work of alpha", "Base"] : ["Base"]);
  },
);

it("keeps when batches start while Auto-merge is switched off and on", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(projectChatSessionId(project.root));
      for (const start of ["manual", "automatic"] as const) {
        yield* cake.startBatches(start);
        for (const enabled of [false, true]) {
          yield* setEnabled(project.root, enabled);
          expect(yield* chat.inspect).toMatchObject({
            autoMergeEnabled: enabled,
            batchStart: start,
          });
        }
      }
    }),
  );
});

it("applies a new time to the batch that is collecting", async () => {
  const project = setup({ mergeBatchMinutes: 30 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 10 });
      const joined = (yield* cake.request("alpha"))?.queuedAt ?? 0;
      expect((yield* cake.pass)?.startsAt).toBe(joined + 30 * minute);
      yield* cake.save({ mergeBatchMinutes: 45 });
      expect((yield* cake.pass)?.startsAt).toBe(joined + 45 * minute);
      expect(project.checks()).toEqual([]);
      yield* cake.save({ mergeBatchMinutes: 5 });
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("starts a batch right away once enough sessions wait that can start", async () => {
  const project = setupBatches({ mergeBatchTriggerSessions: 3 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha", "beta");
      expect(yield* project.nextBatch(cake)).toBe(
        "Waiting for 1 working session. 2 ready. Starts at 3 ready or in 20 minutes at the latest",
      );
      yield* project.advance(8);
      yield* project.joins(cake, "gamma");
      yield* cake.user.hold(["gamma"], true);
      // Held work does not count.
      expect(yield* cake.pass).toMatchObject({ triggerSessions: 3 });
      expect(yield* project.nextBatch(cake)).toBe(
        "Waiting for 1 working session. 2 ready. Starts at 3 ready or in 12 minutes at the latest",
      );
      expect(project.checks()).toEqual([]);
      yield* cake.user.hold(["gamma"], false);
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([["alpha", "beta", "gamma"]]);

      // With fewer, the timer still starts it.
      yield* project.joins(cake, "delta");
      yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      yield* project.advance(20);
      yield* cake.until(settled);
    }),
  );
  expect(project.checks()).toHaveLength(2);
});

it("starts when the last eligible worker stops without another enqueue", async () => {
  const project = setupBatches({});
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* project.joins(cake, "alpha");
      for (const id of ["coding", "question", "held", "direct", "idle"])
        yield* cake.startWorker(id);
      project.active.delete("idle");
      // A declared session that is still finishing its turn isn't another prospective worker.
      yield* project.joins(cake, "declared");
      project.active.add("declared");
      project.owners.set(project.root, "research");
      project.active.add("research");
      const chat = projectChatSessionId(project.root);
      yield* cake.storage.holdLanding("held", chat, "Review");
      yield* cake.storage.setFastTrack("direct", chat, true);
      expect(yield* cake.pass).toMatchObject({ workingSessions: 2, readySessions: 1 });
      project.waitingForInput.add("question");
      expect(yield* cake.pass).toMatchObject({ workingSessions: 1 });
      expect(project.checks()).toEqual([]);
      project.active.delete("coding");
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect(yield* project.batchesOf(cake)).toEqual([["alpha"]]);
    }),
  );
  expect(project.checks()).toHaveLength(1);
});

it("keeps the oldest deadline through arrivals and restart even with the trigger off", async () => {
  const project = setupBatches({ mergeBatchMinutes: 15, mergeBatchTriggerSessions: 0 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha");
      const deadline = (yield* cake.pass)?.startsAt;
      expect(deadline).toBe((yield* cake.request("alpha"))!.queuedAt! + 15 * minute);
      yield* project.advance(14);
      yield* project.joins(cake, "beta");
      expect((yield* cake.pass)?.startsAt).toBe(deadline);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* project.nextBatch(cake)).toBe(
        "Waiting for 1 working session. 2 ready. Starts in 1 minute at the latest",
      );
      expect(project.checks()).toEqual([]);
      yield* project.advance(1);
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([["alpha", "beta"]]);
    }),
  );
});

it("starts at five by default, or earlier when the trigger changes", async () => {
  const project = setupBatches({});
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha", "beta", "gamma", "delta");
      expect(yield* cake.pass).toMatchObject({ triggerSessions: 5, readySessions: 4 });
      yield* project.joins(cake, "epsilon");
      yield* cake.until(settled);
      yield* project.joins(cake, "zeta", "eta");
      expect(yield* cake.pass).toMatchObject({ triggerSessions: 5, readySessions: 2 });
      yield* cake.save({ mergeBatchTriggerSessions: 2 });
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([
        ["alpha", "beta", "delta", "epsilon", "gamma"],
        ["eta", "zeta"],
      ]);
    }),
  );
});

it("collects more than the trigger during a batch, and starts all of it when that ends", async () => {
  const project = setupBatches({ mergeBatchTriggerSessions: 2 });
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha", "beta");
      yield* cake.until(() => project.checks().length === 1);
      yield* project.joins(cake, "gamma", "delta", "epsilon");
      expect(yield* project.nextBatch(cake)).toBe("Starts after the running batch");
      expect(project.checks()).toHaveLength(1);
      project.release();
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([
        ["alpha", "beta"],
        ["delta", "epsilon", "gamma"],
      ]);
    }),
  );
});

it("ignores both numbers when the user starts a batch, and when a stopped queue starts again", async () => {
  const project = setupBatches({ mergeBatchTriggerSessions: 2 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha");
      yield* cake.pass;
      yield* cake.startNow;
      yield* cake.until(settled);

      project.commit("Break main", { "shared.txt": "BROKEN\n" });
      yield* project.joins(cake, "beta");
      yield* cake.startNow;
      yield* cake.until((item) => item?.problem !== undefined);
      const before = project.checks().length;
      // Stopped work goes along but does not count toward the early trigger.
      expect(yield* cake.stuck).toEqual(["beta"]);
      yield* project.joins(cake, "gamma");
      expect(yield* cake.pass).toMatchObject({
        triggerSessions: 3,
        workingSessions: 1,
        stopped: "problem",
      });
      expect(yield* cake.stuck).toEqual([]);
      project.commit("Repair main", { "shared.txt": "base\n" });
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);
      yield* cake.restart;
      yield* cake.until(settled);
      expect((yield* project.batchesOf(cake)).at(-1)).toEqual(["beta", "gamma"]);
    }),
  );
});

it("counts the sessions of all projects that share a queue", async () => {
  const project = setup({ mergeBatchTriggerSessions: 2 }, ["web", "api", "other"]);
  const [web = "", api = "", other = ""] = project.projects;
  project.elsewhere.add(other);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("other-worker", other);
      yield* cake.startWorker("api-worker", api);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web, minutesAgo: 0 });
      expect(yield* cake.pass).toMatchObject({ workingSessions: 1, triggerSessions: 2 });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api, minutesAgo: 0 });
      yield* cake.until(settled);
      expect(yield* cake.batches).toHaveLength(1);
    }),
  );
});

it("starts the next batch right after the current one when asked during it", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 0 });
      yield* cake.startNow;
      expect(yield* cake.pass).toMatchObject({
        sessions: [
          { sessionId: "alpha", inBatch: true },
          { sessionId: "beta", inBatch: false },
        ],
      });
      project.release();
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  expect(project.checks()).toHaveLength(2);
});

it("takes in readiness that was declared before the project had a check command", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      const queue = yield* cake.pass;
      expect(queue?.sessions).toEqual([{ sessionId: "alpha", inBatch: false }]);
      expect(queue?.startsAt).toBe((yield* cake.request("alpha"))?.queuedAt);
      yield* cake.until(settled);
    }),
  );
  expect(project.checks()).toHaveLength(1);
});

it("checks and merges the projects of one repository in one queue", async () => {
  const project = setup({}, ["web", "api"]);
  const [web = "", api = ""] = project.projects;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api, minutesAgo: 0 });
      const queue = yield* cake.pass;
      expect(queue?.projectPaths.toSorted()).toEqual([api, web]);
      yield* cake.until(settled);
    }),
  );
  expect(new Set(project.checks()).size).toBe(1);
  expect(project.checkedIn().sort()).toEqual(["api", "web"]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});
