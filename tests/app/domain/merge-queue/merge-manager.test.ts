import { Effect } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { expectUntouched } from "../../../helpers/merge-queue/crash";
import { fresh, settled, why as refusal } from "../../../helpers/merge-queue/harness";
import { fixBroken, setup } from "../../../helpers/merge-queue/memory";

/** A project whose user chose a session that decides what merges. */

it("merges only what the merge manager chose, once, and tells it the result", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      // Their timer ran out half an hour ago.
      for (let round = 0; round < 3; round += 1)
        expect(yield* cake.pass).toMatchObject({
          managers: [{ projectPath: project.root, sessionId: "manager" }],
        });
      expect((yield* cake.pass)?.startsAt).toBeUndefined();
      expect(project.checks()).toEqual([]);
      expect(yield* manager.inspect).toMatchObject({
        batchStart: "automatic",
        sessions: ["alpha", "beta", "gamma"].map((sessionId) => ({
          sessionId,
          title: `${sessionId} work`,
          status: "waiting",
          baseBranch: "main",
          validationClaimed: true,
        })),
      });

      const chosen = [yield* cake.reviewed("alpha"), yield* cake.reviewed("gamma")];
      const calls = yield* Effect.all(
        [manager.start(...chosen), manager.start(...chosen)].map(Effect.result),
        { concurrency: "unbounded" },
      );
      expect(calls.map((call) => call._tag).sort()).toEqual(["Failure", "Success"]);
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      const again = yield* Effect.flip(manager.start(...chosen));
      expect(again.message).toContain("already merged");
      yield* cake.until(() => project.prompts.length === 1);
      expect(yield* manager.inspect).toMatchObject({
        sessions: [{ sessionId: "beta", status: "waiting" }],
        lastBatch: {
          sessions: [
            { sessionId: "alpha", outcome: "merged", landedCommit: expect.any(String) },
            { sessionId: "gamma", outcome: "merged", landedCommit: expect.any(String) },
          ],
        },
      });
    }),
  );
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of gamma", "Work of alpha", "Base"]);
  expect(project.prompts).toMatchObject([
    { sessionId: "manager", text: expect.stringContaining("alpha work") },
  ]);
});

it("refuses everyone but the chosen session, and that session's own work", async () => {
  const project = setup();
  project.manage("alpha");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const alpha = yield* cake.reviewed("alpha");
      const beta = yield* cake.reviewed("beta");
      const outsider = cake.as("beta");
      for (const call of [
        refusal(outsider.inspect),
        refusal(outsider.start(alpha)),
        refusal(outsider.correct(alpha, "Do it differently")),
      ])
        expect(yield* call).toContain("not the project's merge manager");
      const manager = cake.as("alpha");
      expect(yield* refusal(manager.start(beta, alpha))).toContain("its own work");
      expect(yield* refusal(manager.correct(alpha, "Merge me"))).toContain("its own work");
      yield* cake.storage.addChild({
        familyId: "family",
        parentSessionId: "beta",
        parentWorkingDirectory: (yield* cake.request("beta"))?.workspacePath ?? "",
        childSessionId: "beta-child",
        childWorkingDirectory: project.root,
        requestId: "beta-child",
        projectPath: project.root,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      project.manage("beta-child");
      expect(yield* refusal(cake.as("beta-child").start(beta))).toContain("its family's");
      project.manage("alpha");
      expect(yield* refusal(manager.start({ ...beta, commit: "a".repeat(40) }))).toContain(
        `now declares ${beta.commit}`,
      );
      expect(
        yield* refusal(manager.start({ ...beta, commit: beta.commit.slice(0, 12) })),
      ).toContain(`now declares ${beta.commit}`);
      expect(yield* refusal(manager.start({ ...beta, sessionId: "nobody" }))).toContain(
        "has not declared readiness",
      );
      project.autoMerge(false);
      expect(yield* refusal(manager.start(beta))).toContain("only the user starts batches");
      project.autoMerge(true);
      project.configure({ mergeCheckCommand: "" });
      expect(yield* refusal(manager.start(beta))).toContain("no check command");
      project.manage(undefined);
      expect(yield* refusal(manager.start(beta))).toContain("not the project's merge manager");
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
    }),
  );
  expect(project.checks()).toEqual([]);
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
});

it("starts nothing of a review that is out of date, and leaves out work that changes after the start", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      const alphaTree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const stale = yield* cake.reviewed("alpha");
      const beta = yield* cake.reviewed("beta");
      project.commit("More of alpha", {}, alphaTree);
      yield* cake.redeclare("alpha");
      expect((yield* Effect.flip(manager.start(beta, stale))).message).toContain("not the");
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toEqual([]);

      yield* manager.start(beta, yield* cake.reviewed("alpha"));
      // New input for alpha comes in before the queue takes the batch.
      yield* cake.storage.invalidateAutoMerge(alphaTree);
      yield* cake.until(() => project.prompts.length === 1);
      expect((yield* manager.inspect).lastBatch?.sessions).toMatchObject([
        { sessionId: "beta", outcome: "merged" },
        {
          sessionId: "alpha",
          outcome: "not-merged",
          detail: "New input invalidated merge readiness",
        },
      ]);

      // A choice of which nothing is left also ends, and does not block the next one.
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      const gammaTree = (yield* cake.request("gamma"))?.workspacePath ?? "";
      yield* manager.start(yield* cake.reviewed("gamma"));
      yield* cake.storage.invalidateAutoMerge(gammaTree);
      yield* cake.until(() => project.prompts.length === 2);
      yield* cake.join("delta", { "delta.txt": "delta\n" });
      yield* manager.start(yield* cake.reviewed("delta"));
      yield* cake.until(() => project.prompts.length === 3);
    }),
  );
  expect(project.subjects()).toEqual(["Work of delta", "Work of beta", "Base"]);
});

it("does not transplant a repair after main moves or a selected member leaves", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      const tree = yield* cake.join("other", { "other.txt": "other\n" });
      const chosen = [yield* cake.reviewed("broken"), yield* cake.reviewed("other")];
      const target = project.main();
      expect((yield* Effect.flip(manager.repair(target, fixBroken, ...chosen))).message).toContain(
        "failed manager check",
      );
      yield* manager.start(...chosen);
      yield* cake.until(() => project.prompts.length === 1);
      yield* manager.repair(target, fixBroken, ...chosen);
      project.commit("Moved");
      yield* cake.until(() => project.prompts.length === 2);
      expect(project.prompts.at(-1)?.text).toContain(
        "Repair stopped.\n\nThe merge manager’s repair was not applied. The target moved in the meantime, so the patch may not fit any more.\n\nThe merge manager has to review the work again.",
      );
      yield* manager.repair(project.main(), fixBroken, ...chosen);
      yield* cake.storage.invalidateAutoMerge(tree);
      yield* cake.until(() => project.prompts.length === 3);
      expect(project.prompts.at(-1)?.text).toContain(
        "Repair stopped.\n\nThe merge manager’s repair was not applied. The selected work changed in the meantime.",
      );
      expect(project.checks()).toHaveLength(1);
      expect(project.subjects()).toEqual(["Moved", "Base"]);
    }),
  );
});

it("leaves work that fails to the manager, who has its session correct it", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      const tree = yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      yield* cake.join("fine", { "fine.txt": "fine\n" });
      const broken = yield* cake.reviewed("broken");
      yield* manager.start(broken, yield* cake.reviewed("fine"));
      yield* cake.until(() => project.prompts.length === 1);
      expect(project.prompts[0]).toMatchObject({
        sessionId: "manager",
        text: expect.stringContaining("this is BROKEN"),
      });
      for (const part of [
        "Check failed",
        "check.sh",
        "broken.txt",
        "fine.txt",
        "Batch duration",
        "Briefly explain",
        "Other queued work",
      ])
        expect(project.prompts[0]?.text).toContain(part);
      expect(yield* manager.inspect).toMatchObject({
        sessions: ["broken", "fine"].map((sessionId) => ({ sessionId, status: "waiting" })),
        lastBatch: {
          sessions: ["broken", "fine"].map((sessionId) => ({ sessionId, outcome: "not-merged" })),
        },
      });
      yield* cake.pass;
      yield* cake.pass;
      expect(yield* cake.notices).toEqual([]);
      expect(project.checks()).toHaveLength(1);
      expect(project.subjects()).toEqual(["Base"]);

      yield* manager.correct(broken, "Use a word that passes. Output: this is BROKEN");
      expect(project.prompts[1]?.sessionId).toBe("broken");
      for (const part of ["Use a word that passes.", "Session manager", "this is BROKEN"])
        expect(project.prompts[1]?.text).toContain(part);
      expect((yield* Effect.flip(manager.start(broken))).message).toContain("not in the queue");
      // The turn of the fake session ends at once, without new readiness.
      yield* cake.until(() =>
        cake.request("broken").pipe(Effect.map((item) => item?.state === "failed")),
      );
      // The manager can ask for a different correction even at the same commit.
      yield* cake.redeclare("broken");
      const insisted = yield* cake.request("broken");
      yield* cake.storage.updateAutoMerge(
        insisted?.id ?? "",
        "ready",
        "",
        undefined,
        undefined,
        true,
      );
      const first = (yield* cake.storage.state()).autoMergeRequests?.find(
        (item) => item.id === "turn-broken",
      );
      yield* cake.storage.updateAutoMerge(
        first?.id ?? "",
        "canceled",
        "Replaced by new readiness",
        undefined,
        undefined,
        false,
      );
      yield* manager.correct(broken, "Change the wording instead.");
      yield* cake.until(() =>
        cake.request("broken").pipe(Effect.map((item) => item?.state === "failed")),
      );
      expect(project.prompts.at(-1)?.text).toContain("Change the wording instead.");
      yield* manager.start(yield* cake.reviewed("fine"));
      yield* cake.until(() =>
        project.prompts.some(
          (p) =>
            p.sessionId === "manager" &&
            p.text.includes("fine work") &&
            p.text.includes(": merged"),
        ),
      );
      project.commit("Repair broken", { "broken.txt": "repaired\n" }, tree);
      yield* cake.redeclare("broken");
      const request = yield* cake.request("broken");
      yield* cake.storage.updateAutoMerge(
        request?.id ?? "",
        "ready",
        "",
        undefined,
        undefined,
        true,
      );
      yield* manager.start(yield* cake.reviewed("broken"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Repair broken", "Work of broken", "Work of fine", "Base"]);
});

it("stops the timer's batch when the user chooses a manager, and the manager's when he takes it back", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      project.manage("manager");
      yield* cake.until((queue) => queue !== undefined && !queue.activity);
      yield* cake.pass;
      expect(project.checks()).toHaveLength(1);

      yield* cake.as("manager").start(yield* cake.reviewed("alpha"));
      yield* cake.until(() => project.checks().length === 2);
      expect(
        (yield* Effect.flip(cake.as("manager").start(yield* cake.reviewed("alpha")))).message,
      ).toContain("a batch is running");
      project.manage(undefined);
      // The timer takes over, in a batch of its own.
      yield* cake.until(() => project.checks().length === 3);
      expect(project.subjects()).toEqual(["Base"]);
      project.release();
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.prompts).toEqual([]);
});

it("keeps the timer for other projects of the repository, and Start now for the user", async () => {
  const project = setup({}, ["one", "two"]);
  const [one = "", two = ""] = project.projects;
  project.manage("manager", one);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("managed", { "managed.txt": "managed\n" }, { project: one });
      yield* cake.join("timed", { "timed.txt": "timed\n" }, { project: two });
      const other = yield* Effect.flip(
        cake.as("manager", two).start(yield* cake.reviewed("timed")),
      );
      expect(other.message).toContain("not the project's merge manager");
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      expect(project.subjects()).toEqual(["Work of timed", "Base"]);
      yield* cake.pass;
      expect(yield* cake.request("managed")).toMatchObject({ state: "ready" });
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of managed", "Work of timed", "Base"]);
});

it("goes on with a manager's batch after a restart, and tells it the result", async () => {
  const project = setup();
  project.manage("manager");
  project.hold();
  let batchId = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      ({ batchId } = yield* cake.as("manager").start(yield* cake.reviewed("alpha")));
      yield* cake.until(() => project.checks().length === 1);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.activity === "checking");
      expect(queue?.sessions).toMatchObject([
        { sessionId: "alpha", inBatch: true },
        { sessionId: "beta", inBatch: false },
      ]);
      project.release();
      yield* cake.until(() => project.prompts.length === 1);
    }),
  );
  expect(project.prompts).toMatchObject([
    { sessionId: "manager", text: expect.stringContaining(batchId) },
  ]);
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("holds new validated work of a managed project that has no check command", async () => {
  const project = setup();
  project.manage("manager");
  project.configure({ mergeCheckCommand: "" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("The project has no check command");
      yield* cake.startNow;
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expect(yield* cake.operation(workspace)).toBeUndefined();
      expect(yield* cake.as("manager").inspect).toMatchObject({
        checkCommand: "",
        sessions: [{ sessionId: "alpha", status: "held" }],
      });
      expectUntouched(project);
      // A new command makes it wait for the manager, not for the timer.
      yield* cake.save({ mergeCheckCommand: "true" });
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expectUntouched(project);
      yield* cake.as("manager").start(yield* cake.reviewed("alpha"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("keeps the check command while a manager is chosen", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.choose("manager");
      const refused = yield* Effect.flip(cake.save({ mergeCheckCommand: " " }));
      expect(refused.message).toContain("Only the user can remove the merge manager");
      yield* cake.save({ mergeBatchMinutes: 5 });
      yield* cake.choose(null);
      yield* cake.save({ mergeCheckCommand: "" });
    }),
  );
});

it.each([
  { how: "resolved", reason: "it is resolved" },
  { how: "missing", reason: "it does not exist any more" },
  { how: "handed off", reason: "it was handed off to another integration" },
] as const)("lets a $how manager decide nothing, and says why", async ({ how, reason }) => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.choose("manager");
      const manager = cake.as("manager");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const alpha = yield* cake.reviewed("alpha");
      yield* manager.start(alpha);
      yield* cake.until(() => project.checks().length === 1);
      // Its running batch ends too.
      project.closed.set("manager", how);
      yield* cake.until((queue) => queue !== undefined && !queue.activity);
      project.release();
      expect((yield* Effect.flip(manager.inspect)).message).toContain(reason);
      expect((yield* Effect.flip(manager.start(alpha))).message).toContain(reason);
      expect((yield* Effect.flip(manager.correct(alpha, "Change it."))).message).toContain(reason);
      expect((yield* Effect.flip(cake.choose("manager"))).message).toContain(reason);
      expect(yield* cake.pass).toMatchObject({
        managers: [{ projectPath: project.root, sessionId: "manager", problem: reason }],
      });
      expect(project.checks()).toHaveLength(1);
      expectUntouched(project);
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("answers with the running batch and all work, and with other batches only on request", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("done", { "done.txt": "done\n" });
      yield* cake.until(settled);
    }),
  );
  // What this Cake has checked over time, with long error texts.
  const saved = JSON.parse(project.savedQueue() ?? "");
  const [done] = saved.data.batches;
  saved.data.batches = Array.from({ length: 12 }, (_, index) => ({
    ...done,
    id: `batch-${index}`,
    checks: Array.from({ length: 6 }, (_, round) => ({
      ...done.checks[0],
      id: `check-${index}-${round}`,
      commit: round === 5 ? done.combined.commit : `earlier-${round}`,
      error: "x".repeat(2_000),
    })),
    sessions: done.sessions.map((item: object) => ({ ...item, reason: "y".repeat(2_000) })),
  }));
  project.saveQueue(JSON.stringify(saved));
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(projectChatSessionId(project.root));
      const [last, ...others] = (yield* chat.inspect).batches;
      expect(last).toMatchObject({ id: "batch-0", checks: [{ id: "check-0-5" }] });
      expect(others).toEqual([]);

      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((queue) => queue?.activity === "checking");
      const names = Array.from({ length: 20 }, (_, index) => `waiting-${index}`);
      for (const name of names) yield* cake.join(name, { [`${name}.txt`]: "work\n" }, fresh);
      const queue = yield* chat.inspect;
      expect(queue.batches).toMatchObject([{ sessions: [{ sessionId: "alpha" }] }]);
      expect(queue.batches[0]).not.toHaveProperty("endedAt");
      expect(queue.sessions.map(({ sessionId }) => sessionId)).toEqual(["alpha", ...names]);
      for (const { sessionId, commit } of queue.sessions)
        expect(commit).toBe((yield* cake.request(sessionId))?.commit);
      // An agent gets at most 24,000 characters of a result.
      expect(JSON.stringify(queue).length).toBeLessThan(24_000);

      const history = yield* chat.inspectBatches({ history: true });
      expect(history.batches).toHaveLength(10);
      expect(history.batches.every(({ checks }) => checks.length === 0)).toBe(true);
      expect(JSON.stringify(history).length).toBeLessThan(24_000);
      const { batches } = yield* chat.inspectBatches({ batchId: "batch-3" });
      expect(batches).toMatchObject([{ id: "batch-3", checks: { length: 6 } }]);
      expect(yield* refusal(chat.inspectBatches({ batchId: "none" }))).toContain(
        "no batch with that ID",
      );
    }),
  );
});
