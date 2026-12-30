import { Effect, Stream } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { report, setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import * as worktreeLandings from "../../../../src/domain/worktrees/worktreeLandings";
import * as worktreeMerges from "../../../../src/domain/worktrees/worktreeMerges";
import { expectUntouched } from "../../../helpers/merge-queue/crash";
import { gate, isLanded, messages, settled, why } from "../../../helpers/merge-queue/harness";
import { setup, type Cake } from "../../../helpers/merge-queue/memory";

/** Merges of one session beside the merge queue: an agent's tool, the user's button, the fast track. */

const pausedRebaseMerges = [
  "worktrees.merge",
  "worktrees.merge-and-resolve",
  "the Merge button",
  "Auto-merge",
  "the merge queue",
] as const;

it("lets only the user merge managed work past its manager", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const alpha = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const own = yield* cake.join("manager", { "own.txt": "own\n" });
      for (const [sessionId, workspace] of [
        ["alpha", alpha],
        ["manager", own],
      ] as const) {
        const refused = yield* Effect.flip(cake.agentMerge(sessionId, workspace));
        expect(refused.message).toContain("session manager, decides what merges");
        expect(yield* cake.operation(workspace)).toBeUndefined();
      }
      expectUntouched(project);
      yield* cake.userMerge("alpha", alpha);
      yield* cake.until(() =>
        cake.operation(alpha).pipe(Effect.map((item) => item?.phase === "landed")),
      );
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it.each(["an agent's merge", "an automatic merge"])(
  "stops %s that began before the user chose a manager",
  async (kind) => {
    const project = setup({ mergeCheckCommand: "" });
    const measuring = gate();
    let merges = 0;
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
        project.moments.movingTarget = Effect.sync(() => (merges += 1));
        // The last step before main moves. Cake asked for permission before it.
        project.moments.measuringLanding = measuring.wait;
        if (kind === "an agent's merge")
          yield* cake.agentMerge("alpha", workspace).pipe(Effect.forkChild);
        else yield* cake.pass;
        yield* measuring.reached;
        yield* cake.choose("manager");
        measuring.open();
        yield* cake.until(() =>
          cake.operation(workspace).pipe(Effect.map((item) => item?.phase === "failed")),
        );
        expect((yield* cake.operation(workspace))?.error).toContain("decides what merges");
      }),
    );
    expect(merges).toBe(0);
    expectUntouched(project);
  },
);

it.each([
  { startedBy: "the user", managed: true },
  { startedBy: "an agent", managed: true },
  { startedBy: "an agent", managed: false },
])(
  "resumes a merge of $startedBy that waited for a conflict during a restart (managed: $managed)",
  async ({ startedBy, managed }) => {
    const project = setup({ mergeCheckCommand: "" });
    let workspace = "";
    const reaches = (
      phases: Stream.Stream<{ readonly phase: string; readonly error?: string } | undefined>,
      phase: string,
    ) =>
      phases.pipe(
        Stream.filter(
          (current): current is NonNullable<typeof current> => current?.phase === phase,
        ),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
    await project.start((cake) =>
      Effect.gen(function* () {
        workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
        project.commit("Change main", { "shared.txt": "main\n" });
        if (startedBy === "the user") yield* cake.userMerge("alpha", workspace);
        else yield* cake.agentMerge("alpha", workspace);
        yield* reaches(cake.phases(workspace), "stalled");
      }),
    );
    project.repository.continueRebase(workspace, { "shared.txt": "both\n" });
    if (managed) project.manage("manager");
    await project.start((cake) =>
      Effect.gen(function* () {
        // Opening the session continues what the restart interrupted.
        yield* worktreeLandings.inspect({ workspacePath: workspace, sessionId: "alpha" });
        if (managed) {
          const refused = yield* reaches(cake.phases(workspace), "failed");
          expect(refused.error).toContain("decides what merges");
          expect(project.subjects()).toEqual(["Change main", "Base"]);
          expect(project.status()).toEqual([]);
          yield* cake.userMerge("alpha", workspace);
        }
        yield* reaches(cake.phases(workspace), "landed");
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Change main", "Base"]);
  },
);

it.each(pausedRebaseMerges)(
  "merges with %s after the session finished its conflicting rebase in Git",
  async (how) => {
    const project = setup(
      how === "the merge queue" ? { mergeBatchMinutes: 0 } : { mergeCheckCommand: "" },
    );
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
        const target = { sessionId: "alpha", workspacePath: workspace };
        project.commit("Change main", { "shared.txt": "main\n" });
        expect(yield* worktreeMerges.rebase(target)).toMatchObject({ outcome: "conflicts" });
        // The window shows the session while the rebase is paused.
        yield* worktreeLandings.inspect(target);
        expect(yield* cake.operation(workspace)).toMatchObject({
          kind: "rebase",
          phase: "stalled",
        });

        project.repository.continueRebase(workspace, { "shared.txt": "both\n" });
        project.commit("Later", { "later.txt": "later\n" });

        if (how === "worktrees.merge")
          expect(yield* cake.agentMerge("alpha", workspace)).toMatchObject({ outcome: "landed" });
        else if (how === "worktrees.merge-and-resolve")
          expect(yield* worktreeMerges.mergeAndResolve(target)).toMatchObject({
            outcome: "landed-and-resolved",
          });
        else if (how === "the Merge button") {
          yield* cake.userMerge("alpha", workspace);
          // No pass meanwhile: it would judge the declaration from before the rebase.
          yield* cake.phases(workspace).pipe(
            Stream.filter((operation) => operation?.phase === "landed"),
            Stream.runHead,
          );
          expect(yield* cake.operation(workspace)).toMatchObject({ phase: "landed" });
        } else {
          yield* cake.redeclare("alpha");
          yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
        }
      }),
    );
    expect(project.prompts).toEqual([]);
    expect(project.subjects()).toEqual(["Work of alpha", "Later", "Change main", "Base"]);
  },
);

it("forgets a paused rebase when the session is shown again after Git ended it", async () => {
  const project = setup({ mergeCheckCommand: "" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
      const target = { sessionId: "alpha", workspacePath: workspace };
      project.commit("Change main", { "shared.txt": "main\n" });
      yield* worktreeMerges.rebase(target);
      yield* worktreeLandings.inspect(target);
      // Leaves the branch behind main.
      project.repository.abortRebase(workspace);
      expect(yield* worktreeLandings.inspect(target)).not.toHaveProperty("operation");
      expect(yield* cake.operation(workspace)).toBeUndefined();
    }),
  );
});

it("merges queued work whose session gave up its rebase", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" });
      const target = { sessionId: "alpha", workspacePath: workspace };
      project.commit("Change main", { "shared.txt": "main\n" });
      yield* worktreeMerges.rebase(target);
      yield* worktreeLandings.inspect(target);
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect((yield* cake.request("alpha"))?.message).toBe(
        "A rebase of this session is unfinished",
      );
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: A rebase of this session is unfinished.",
          "The session began to rebase its branch, and Git has not finished that. Until then its work cannot merge.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "The session has to finish the rebase and declare readiness again, or abort the rebase. Then the queue goes on by itself.",
        ],
      ]);

      project.repository.abortRebase(workspace);
      project.repository.reset(project.repository.parentOf(project.main()));
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("refuses to merge while Git still has the rebase in progress, and says how to end it", async () => {
  const project = setup({ mergeCheckCommand: "" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
      const target = { sessionId: "alpha", workspacePath: workspace };
      project.commit("Change main", { "shared.txt": "main\n" });
      yield* worktreeMerges.rebase(target);
      yield* worktreeLandings.inspect(target);
      // Everything is resolved; only the last step is missing.
      project.repository.write(workspace, { "shared.txt": "both\n" });
      for (const refusal of [
        Effect.flip(cake.agentMerge("alpha", workspace)),
        Effect.flip(worktreeMerges.mergeAndResolve(target)),
        Effect.flip(cake.userMerge("alpha", workspace)),
      ]) {
        const { message } = yield* refusal;
        expect(message).toContain("git rebase --continue");
        expect(message).toContain("git rebase --abort");
      }
      yield* cake.pass;
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "failed",
        message: expect.stringContaining("git rebase --continue"),
      });
      expect(yield* cake.operation(workspace)).toMatchObject({ kind: "rebase", phase: "stalled" });
      expect((yield* cake.records())[0]).not.toHaveProperty("resolveAfterLanding");
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Change main", "Base"]);
});

it("merges work on the fast track while the queue is stopped, and the queue goes on after a restart", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  project.commit("Break main", { "shared.txt": "BROKEN\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((queue) => queue?.stopped === "problem");
      const checks = project.checks().length;

      // As every session with a queue, it does not claim that the final checks passed.
      yield* cake.join(
        "repair",
        { "shared.txt": "repaired\n" },
        { queued: false, needsQueueCheck: true },
      );
      expect(yield* cake.storage.setFastTrack("repair", chat, true)).toBeUndefined();
      yield* cake.until(() => cake.request("repair").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of repair", "Break main", "Base"]);
      expect(project.checks()).toHaveLength(checks);
      expect(
        (yield* cake.records()).find((item) => item.automaticLandingReceipt?.sessionId === "repair")
          ?.state,
      ).toBe("resolved");
      expect((yield* cake.request("repair"))?.outcome).toMatchObject({
        merged: true,
        resolutionSucceeded: true,
      });
      expect((yield* cake.pass)?.stopped).toBe("problem");

      expect((yield* cake.restart).sessionIds).toEqual(["alpha"]);
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of repair", "Break main", "Base"]);
});

it("takes work on the fast track out of the running batch, which checks the rest again on the moved main", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* cake.storage.setFastTrack("beta", chat, true)).toBeUndefined();
      // The check does not end before that, so nothing waits for it.
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      project.release();
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "beta", outcome: "left", reason: "On the fast track" },
      ]);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
  // What reached main is what was checked, on top of that.
  expect(project.checks().at(-1)).toBe(project.main());
});

it("combines a batch again when other work merges on the fast track during its check", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "left.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("urgent", { "right.txt": "urgent\n" }, { queued: false });
      yield* cake.storage.setFastTrack("urgent", chat, true);
      yield* cake.until(() => cake.request("urgent").pipe(Effect.map(isLanded)));
      project.release();
      // It passed on the old main, but does not fit to what merged meanwhile.
      yield* cake.until((queue) => queue?.stopped !== undefined);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.checks()).toHaveLength(2);
  expect(project.agent.asked).toMatchObject([expect.stringContaining("left and right do not fit")]);
  expect(project.subjects()).toEqual(["Work of urgent", "Base"]);
});

it.each(["Project Chat", "the user"])(
  "keeps work on the fast track while %s holds it, also after a restart",
  async (holder) => {
    const project = setup({ mergeBatchMinutes: 60 });
    const chat = projectChatSessionId(project.root);
    const reason = "Waiting for the release";
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
        if (holder === "Project Chat") yield* cake.storage.holdLanding("alpha", chat, reason);
        else yield* cake.user.hold(["alpha"], true, reason);
        expect(yield* cake.storage.setFastTrack("alpha", chat, true)).toBeUndefined();
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        // Newer readiness is held as well, and waits in the queue, which outlives the app.
        yield* cake.redeclare("alpha");
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        expect((yield* cake.request("alpha"))?.message).toContain(reason);
      }),
    );
    expectUntouched(project);
    await project.start((cake) =>
      Effect.gen(function* () {
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        expectUntouched(project);
        const [work] = (yield* cake.as(chat).inspect).sessions;
        expect(work).toMatchObject({ sessionId: "alpha", status: "held", fastTrack: true });
        if (holder === "Project Chat") yield* cake.storage.releaseLanding("alpha", chat);
        else yield* cake.user.hold(["alpha"], false);
        yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      }),
    );
    expect(project.checks()).toEqual([]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it.each(["a merge manager", "batches that only the user starts"])(
  "leaves work on the fast track in the queue of a project with %s, and merges it once the user ends that",
  async (rule) => {
    const project = setup({ mergeBatchMinutes: 60 });
    const chat = projectChatSessionId(project.root);
    await project.start((cake) =>
      Effect.gen(function* () {
        if (rule === "a merge manager") yield* cake.choose("manager");
        else yield* setEnabled(project.root, false);
        yield* cake.join("queued", { "queued.txt": "queued\n" }, { minutesAgo: 0 });
        yield* cake.join("new", { "new.txt": "new\n" }, { queued: false });
        for (const sessionId of ["queued", "new"])
          expect(yield* cake.storage.setFastTrack(sessionId, chat, true)).toBeUndefined();
        for (let round = 0; round < 5; round += 1) yield* cake.pass;
        expectUntouched(project);
        for (const sessionId of ["queued", "new"])
          expect(yield* cake.request(sessionId)).toMatchObject({
            state: "ready",
            queuedAt: expect.any(Number),
          });

        if (rule === "a merge manager") yield* cake.choose(null);
        else yield* setEnabled(project.root, true);
        for (const sessionId of ["queued", "new"])
          yield* cake.until(() => cake.request(sessionId).pipe(Effect.map(isLanded)));
      }),
    );
    expect(project.checks()).toEqual([]);
    expect(project.subjects().toSorted()).toEqual(["Base", "Work of new", "Work of queued"]);
  },
);

it("has the session repair a conflict on the fast track, and then merges that without the queue", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join(
        "alpha",
        { "shared.txt": "alpha\n" },
        { queued: false, needsQueueCheck: true },
      );
      project.commit("Change main", { "shared.txt": "main\n" });
      yield* cake.storage.setFastTrack("alpha", chat, true);
      project.during.prompted = () =>
        Effect.gen(function* () {
          project.repository.continueRebase(workspace, { "shared.txt": "both\n" });
          const declared = yield* cake.request("alpha");
          if (!declared) throw new Error("alpha did not declare");
          yield* cake.storage.recordAutoMerge({
            ...declared,
            id: "repair-turn",
            commit: project.head(workspace),
            state: "ready",
            readyToMerge: true,
            repairAttempt: 1,
            repairOfRequestId: declared.id,
          });
        });
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect((yield* cake.request("alpha"))?.id).toBe("repair-turn");
    }),
  );
  expect(project.prompts).toMatchObject([{ sessionId: "alpha" }]);
  expect(project.checks()).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Change main", "Base"]);
});

it("stops a merge on the fast track when the user chooses a manager right before main moves", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  const measuring = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      yield* cake.storage.setFastTrack("alpha", chat, true);
      project.moments.measuringLanding = measuring.wait;
      yield* cake.pass;
      yield* measuring.reached;
      expect(yield* cake.storage.setFastTrack("alpha", chat, false)).toContain("already landing");
      yield* cake.choose("manager");
      measuring.open();
      yield* cake.until(() =>
        cake.operation(workspace).pipe(Effect.map((item) => item?.phase === "failed")),
      );
    }),
  );
  expectUntouched(project);
});

it("puts work back under the queue when Project Chat takes it off the fast track", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      expect(yield* cake.storage.setFastTrack("alpha", "alpha", true)).toContain("Only the");
      expect(yield* cake.storage.setFastTrack("alpha", chat, true)).toBeUndefined();
      expect(yield* cake.storage.setFastTrack("alpha", chat, false)).toBeUndefined();
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      const queued = yield* cake.request("alpha");
      expect(queued?.queuedAt).toBeDefined();

      project.executing(["next-turn"]);
      const declare = report(
        {
          sessionId: "alpha",
          workingDirectory: queued?.workspacePath ?? "",
          sessionDirectory: project.at("sessions"),
        },
        { readyToMerge: true, taskCompleted: true },
      );
      expect(yield* declare).toEqual({ eligible: true });
      yield* cake.storage.setFastTrack("alpha", chat, true);
      expect(yield* declare).toEqual({ eligible: true, fastTrack: true });
    }),
  );
  expectUntouched(project);
});

it("asks the user before finished work merges at once, and merges it after that", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.startWorker("working");
      yield* cake.until(() => project.checks().length === 1);
      // Unfinished work has nothing to merge yet.
      expect(yield* cake.user.fastTrack("working", true)).toEqual({ outcome: "saved" });
      expect(yield* cake.user.fastTrack("working", false)).toEqual({ outcome: "saved" });

      expect(yield* cake.user.fastTrack("beta", true)).toEqual({
        outcome: "confirm",
        inBatch: true,
      });
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expect(yield* cake.request("beta")).toMatchObject({ state: "ready" });
      expect(project.subjects()).toEqual(["Base"]);

      expect(yield* cake.user.fastTrack("beta", true, true)).toEqual({ outcome: "saved" });
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      project.release();
      yield* cake.until(settled);
      // Only the work that skipped the queue is marked.
      expect(yield* cake.outside).toMatchObject([
        { sessionId: "beta", title: "beta work", targetBranch: "main", how: "fast-track" },
      ]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
});

it("does not ask about held work, which stays until its release", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.user.hold(["alpha"], true, "Waiting for the release");
      expect(yield* cake.user.fastTrack("alpha", true)).toEqual({ outcome: "saved" });
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expectUntouched(project);
      yield* cake.user.hold(["alpha"], false);
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
    }),
  );
  expect(project.checks()).toEqual([]);
});

it("refuses to change the user's choice while the work merges", async () => {
  const project = setup();
  const measuring = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      yield* cake.user.fastTrack("alpha", true, true);
      project.moments.measuringLanding = measuring.wait;
      yield* cake.pass;
      yield* measuring.reached;
      expect(yield* why(cake.user.fastTrack("alpha", false))).toContain("already landing");
      measuring.open();
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("lets no session put itself or another one on the fast track", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 0 });
      yield* cake.startWorker("worker");
      for (const caller of ["alpha", "beta"])
        expect(yield* cake.storage.setFastTrack("alpha", caller, true)).toContain("Only the");
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
    }),
  );
  expectUntouched(project);
});
