import { Effect } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { gate, isLanded, settled, why } from "../../../helpers/merge-queue/harness";
import { setup, type Cake } from "../../../helpers/merge-queue/memory";

/** Work that the user puts into the merge queue, of My sessions and of delegated ones. */

const passes = (cake: Cake) => Effect.forEach([1, 2, 3, 4, 5], () => cake.pass, { discard: true });
const recordOf = (cake: Cake, workspace: string) =>
  cake
    .records()
    .pipe(Effect.map((records) => records.find((item) => item.worktreePath === workspace)));

it.each([true, false])(
  "merges one of My sessions only after the user adds it, and leaves it open, with Auto-merge %s",
  async (autoMerge) => {
    const project = setup();
    project.autoMerge(autoMerge);
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.own("mine", { "mine.txt": "mine\n" });
        yield* passes(cake);
        expect(yield* cake.request("mine")).toBeUndefined();
        expect(project.subjects()).toEqual(["Base"]);

        yield* cake.addToQueue("mine", workspace);
        // Pressing twice adds it once.
        yield* cake.addToQueue("mine", workspace);
        expect((yield* cake.storage.state()).autoMergeRequests).toHaveLength(1);
        yield* cake.until((queue) => {
          // It never looks as if Cake closes the session.
          expect(queue?.closing).toBeUndefined();
          return cake.request("mine").pipe(Effect.map(isLanded));
        });
        expect(project.checks()).toHaveLength(1);
        expect((yield* cake.request("mine"))?.outcome).toMatchObject({
          merged: true,
          label: "Merged",
        });
        const record = yield* recordOf(cake, workspace);
        expect(record?.state).toBe("landed");
        expect(record?.resolveAfterLanding).toBeUndefined();
        expect((yield* cake.batches)[0]?.sessions).toMatchObject([
          { sessionId: "mine", title: "mine title", outcome: "merged" },
        ]);

        // Later work of the same session merges alone.
        expect(yield* why(cake.addToQueue("mine", workspace))).toContain("no new commits");
        project.commit("More of mine", { "more.txt": "more\n" }, record?.checkoutPath ?? workspace);
        yield* cake.addToQueue("mine", workspace);
        yield* cake.until(settled);
      }),
    );
    expect(project.subjects()).toEqual(["More of mine", "Work of mine", "Base"]);
    expect(project.prompts).toEqual([]);
  },
);

it("starts added work when batches start, and leaves waiting work of agents alone without Auto-merge", async () => {
  const project = setup();
  project.autoMerge(false);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startBatches("manual");
      yield* cake.join("agent-work", { "agent.txt": "agent\n" });
      const workspace = yield* cake.own("mine", { "mine.txt": "mine\n" });
      yield* cake.addToQueue("mine", workspace);
      yield* passes(cake);
      expect(project.checks()).toEqual([]);
      yield* cake.startBatches("automatic");
      yield* cake.until(() => cake.request("mine").pipe(Effect.map(isLanded)));
      yield* passes(cake);
      expect(yield* cake.request("agent-work")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.subjects()).toEqual(["Work of mine", "Base"]);
});

it("adds and resolves delegated work while Auto-merge is off", async () => {
  const project = setup();
  project.autoMerge(false);
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      yield* passes(cake);
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "ready",
        message: "Auto-merge is off; add it to the merge queue or merge it",
      });
      yield* cake.addToQueue("alpha", workspace);
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect((yield* recordOf(cake, workspace))?.state).toBe("resolved");
      expect((yield* cake.storage.state()).coordinatorDigest).toMatchObject([
        { coordinatorSessionId: projectChatSessionId(project.root), status: "completed" },
      ]);
    }),
  );
});

it("takes added work out again, also out of a running batch", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startBatches("manual");
      const workspace = yield* cake.own("mine", { "mine.txt": "mine\n" });
      yield* cake.addToQueue("mine", workspace);
      yield* cake.takeOut("mine", workspace);
      expect(yield* cake.pass).toBeUndefined();
      expect(yield* cake.request("mine")).toMatchObject({ state: "canceled", readyToMerge: false });

      yield* cake.addToQueue("mine", workspace);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.startNow;
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.takeOut("mine", workspace);
      project.release();
      yield* cake.until(settled);
      expect(yield* recordOf(cake, workspace)).toMatchObject({ worktreePath: workspace });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("shows a conflict to the user, and tells the session only once the user sends it back", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.own("mine", { "shared.txt": "mine\n" });
      project.commit("Change main", { "shared.txt": "main\n" });
      yield* cake.addToQueue("mine", workspace);
      yield* cake.until(() =>
        cake.request("mine").pipe(Effect.map((request) => request?.state === "failed")),
      );
      expect((yield* cake.request("mine"))?.outcome?.message).toContain("conflicts with main");
      yield* passes(cake);
      expect(project.prompts).toEqual([]);

      yield* cake.startBatches("manual");
      yield* cake.addToQueue("mine", workspace);
      const chat = cake.as(projectChatSessionId(project.root));
      yield* chat.correct(yield* cake.reviewed("mine"), "Use the new API.");
      expect((yield* cake.request("mine"))?.outcome?.message).toContain("Use the new API.");
      expect(project.prompts).toEqual([]);

      yield* cake.addToQueue("mine", workspace);
      yield* cake.user.sendBack("Use the new API.", yield* cake.reviewed("mine"));
      yield* cake.until(() => project.prompts.length === 1);
      expect(project.prompts[0]?.text).toContain("The user then adds the work");
      expect(project.prompts[0]?.text).not.toContain("reportReadiness");
    }),
  );
  expect(project.subjects()).toEqual(["Change main", "Base"]);
});

it("refuses running sessions, uncommitted work, family children and a queue that is off", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.own("mine", { "mine.txt": "mine\n" });
      const refusal = why(cake.addToQueue("mine", workspace));
      project.busy.add(workspace);
      expect(yield* refusal).toContain("still running");
      project.busy.clear();
      project.repository.write(workspace, { "left.txt": "left\n" });
      expect(yield* refusal).toMatch(/uncommitted .*left\.txt\. Commit or discard them first\.$/);
      project.repository.write(workspace, { "left.txt": undefined });
      project.configure({ mergeQueueEnabled: false });
      expect(yield* refusal).toContain("queue of this project is off");
      project.configure({ mergeQueueEnabled: true });
      yield* cake.storage.addChild({
        familyId: "family",
        parentSessionId: "parent",
        parentWorkingDirectory: project.root,
        childSessionId: "mine",
        childWorkingDirectory: workspace,
        childManagedWorktreePath: workspace,
        requestId: "request",
        projectPath: project.root,
        createdAt: "2026-01-01T12:00:00.000Z",
      });
      expect(yield* refusal).toContain("goes to its parent session");
      expect((yield* cake.storage.state()).autoMergeRequests ?? []).toEqual([]);
    }),
  );
});

it("drops queued work when its session moves to My sessions, and takes it only from the user", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
      expect((yield* cake.pass)?.sessions).toHaveLength(1);
      yield* cake.storage.setPurpose({
        sessionId: "alpha",
        projectPath: project.root,
        purpose: "user",
      });
      expect(yield* cake.pass).toBeUndefined();
      expect(yield* cake.request("alpha")).toMatchObject({ state: "canceled" });
      project.active.clear();
      yield* passes(cake);
      expect(project.subjects()).toEqual(["Base"]);
      yield* cake.addToQueue("alpha", workspace);
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect((yield* recordOf(cake, workspace))?.state).toBe("landed");
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("keeps added work across a restart, and takes it out when the user merges directly", async () => {
  const project = setup();
  let workspace = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startBatches("manual");
      workspace = yield* cake.own("mine", { "mine.txt": "mine\n" });
      yield* cake.addToQueue("mine", workspace);
      yield* cake.pass;
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      expect((yield* cake.pass)?.sessions).toEqual([{ sessionId: "mine", inBatch: false }]);
      yield* cake.mergeInstead("mine", workspace);
      expect(yield* cake.pass).toBeUndefined();
    }),
  );
});
