import { Effect, Fiber } from "effect";
import { expect, it } from "vitest";
import { report } from "../../../../src/domain/worktrees/autoMergeReadiness";
import { crashBeforeMainMoves } from "../../../helpers/merge-queue/crash";
import { gate, isStopped, settled } from "../../../helpers/merge-queue/harness";
import { setup } from "../../../helpers/merge-queue/memory";

/** What a batch merges when work, main, the check command or the user's mind changes meanwhile. */

it("gives back the later of two branches that conflict only together", async () => {
  const project = setup();
  const correcting = gate();
  project.during.prompted = () => correcting.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("second", { "shared.txt": "second\n" }, { minutesAgo: 50 });
      yield* cake.join("first", { "shared.txt": "first\n" }, { minutesAgo: 60 });
      yield* cake.join("third", { "third.txt": "third\n" }, { minutesAgo: 40 });
      yield* cake.until(() =>
        cake.request("second").pipe(Effect.map((item) => item?.returned !== undefined)),
      );
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([
        { sessionId: "second", role: "rebase", task: "Fixing a conflict in shared.txt" },
      ]);
      correcting.open();
      yield* cake.until(() =>
        cake.request("second").pipe(Effect.map((item) => item?.state === "failed")),
      );
      yield* cake.until(settled);
      expect(yield* cake.request("first")).toMatchObject({ state: "landed" });
      expect(yield* cake.request("third")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toMatchObject([
    {
      sessionId: "second",
      text: expect.stringContaining("conflicts with main in shared.txt"),
    },
  ]);
  expect(project.agent.asked).toEqual([]);
  expect(project.subjects().sort()).toEqual(["Base", "Work of first", "Work of third"]);
});

it("gives back work whose changes are only in a merge commit, and merges what a plain merge brings", async () => {
  const project = setup();
  const correcting = gate();
  project.during.prompted = () => correcting.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      const amended = yield* cake.join("amended", { "amended.txt": "amended\n" });
      const plain = yield* cake.join("plain", { "plain.txt": "plain\n" });
      project.commit("Other", { "other.txt": "other\n" });
      project.repository.merge("main", plain);
      project.repository.merge("main", amended, { "only-in-merge.txt": "kept\n" });
      yield* cake.redeclare("amended");
      yield* cake.redeclare("plain");
      yield* cake.until(() =>
        cake.request("amended").pipe(Effect.map((item) => item?.returned !== undefined)),
      );
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([{ sessionId: "amended", role: "rebase" }]);
      correcting.open();
      yield* cake.until(() =>
        cake.request("amended").pipe(Effect.map((item) => item?.state === "failed")),
      );
      yield* cake.until(settled);
      expect(yield* cake.request("plain")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toMatchObject([
    { sessionId: "amended", text: expect.stringContaining("merge commit") },
  ]);
  expect(project.subjects()).toEqual(["Work of plain", "Other", "Base"]);
});

it.each(["before", "after", "during a check after"])(
  "never merges unchecked work that relied on the check command, removed %s it joined",
  async (moment) => {
    const project = setup();
    const checks = moment === "during a check after" ? 1 : 0;
    await project.start((cake) =>
      Effect.gen(function* () {
        // The timer lets the work wait while somebody else may still join.
        if (moment !== "during a check after") yield* cake.startWorker("worker");
        const workspacePath = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        const joined = yield* cake.request("alpha");
        yield* cake.storage.updateAutoMerge(joined?.id ?? "", "canceled", "", undefined, undefined);
        const declare = (turnId: string, validationPassed?: boolean) =>
          Effect.gen(function* () {
            project.executing([turnId]);
            const result = yield* report(
              { sessionId: "alpha", workingDirectory: workspacePath, sessionDirectory: "" },
              {
                readyToMerge: true,
                taskCompleted: true,
                ...(validationPassed ? { validationPassed } : null),
              },
            );
            yield* cake.storage.updateAutoMerge(turnId, "ready");
            return result;
          });
        expect(yield* declare("turn-unchecked")).toEqual({ eligible: true });
        project.hold();
        if (moment !== "before") yield* cake.pass;
        expect(project.checks()).toHaveLength(checks);
        project.configure({ mergeCheckCommand: "" });
        project.release();
        for (let pass = 0; pass < 20; pass += 1) {
          yield* cake.pass;
          yield* cake.wait(50);
        }
        expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
        expect(project.subjects()).toEqual(["Base"]);

        // The same turn cannot replace its declaration.
        expect(
          yield* report(
            { sessionId: "alpha", workingDirectory: workspacePath, sessionDirectory: "" },
            { readyToMerge: true, taskCompleted: true, validationPassed: true },
          ),
        ).toMatchObject({ eligible: false, reason: expect.stringContaining("new turn") });
        // Its own claim is what a project without a check command asks for.
        yield* cake.storage.invalidateAutoMerge(workspacePath);
        expect(yield* declare("turn-checked", true)).toEqual({ eligible: true });
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
      }),
    );
    expect(project.checks()).toHaveLength(checks);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it("does not move main when the user stops the batch while Cake inspects the main checkout", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      project.moments.inspectingTarget = Effect.suspend(() => {
        delete project.moments.inspectingTarget;
        return cake.user.stop;
      });
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(isStopped);
      expect(project.subjects()).toEqual(["Base"]);
      expect(project.status()).toEqual([]);
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("cannot start a merge once Stop came first", async () => {
  const project = setup();
  const inspecting = gate();
  let merges = 0;
  project.moments.inspectingTarget = inspecting.wait;
  project.moments.movingTarget = Effect.sync(() => (merges += 1));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.pass;
      yield* inspecting.reached;
      yield* cake.user.stop;
      inspecting.open();
      yield* cake.until(isStopped);
    }),
  );
  expect(merges).toBe(0);
  expect(project.subjects()).toEqual(["Base"]);
  expect(project.status()).toEqual([]);
});

it("confirms Stop only after a merge that had already started", async () => {
  const project = setup();
  const merging = gate();
  project.moments.movingTarget = merging.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.pass;
      yield* merging.reached;
      let confirmed = false;
      const stop = yield* cake.user.stop.pipe(
        Effect.tap(() => Effect.sync(() => (confirmed = true))),
        Effect.forkChild,
      );
      yield* cake.wait(1_000);
      expect(confirmed).toBe(false);
      expect(project.subjects()).toEqual(["Base"]);
      merging.open();
      yield* Fiber.join(stop);
      // Everything about the merge is final then.
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      const records = yield* cake.records();
      expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
        landedTargetCommit: project.main(),
      });
    }),
  );
});

it.each(["during the check", "while Cake inspects the main checkout"])(
  "checks again with the new command when it changes %s",
  async (moment) => {
    const project = setup();
    const again: string[] = [];
    project.program("again", ({ commit }) => Effect.sync(() => (again.push(commit), {})));
    const change = () => project.configure({ mergeCheckCommand: "again" });
    if (moment === "during the check") project.hold();
    else project.moments.inspectingTarget = Effect.sync(change);
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until(() => project.checks().length === 1);
        if (moment === "during the check") {
          change();
          project.release();
        }
        yield* cake.until(settled);
      }),
    );
    expect(again).toEqual([project.main()]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it("checks again when the command changed before an interrupted merge is finished", async () => {
  const project = setup();
  await crashBeforeMainMoves(project);
  /** What main had when the new command ran. */
  const mainBefore: string[] = [];
  project.program("again", () =>
    Effect.sync(() => (mainBefore.push(project.subjects()[0] ?? ""), {})),
  );
  project.configure({ mergeCheckCommand: "again" });
  await project.start((cake) => cake.until(settled));
  expect(mainBefore).toEqual(["Base"]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.status()).toEqual([]);
});

it.each<{ what: string; onMain: string; work: Record<string, string> }>([
  { what: "main alone fails", onMain: "BROKEN\n", work: { "alpha.txt": "alpha\n" } },
  { what: "the work fails on it", onMain: "", work: { "right.txt": "right\n" } },
])(
  "judges against the current main when it moves during a check in which $what",
  async ({ onMain, work }) => {
    const project = setup();
    const name = onMain ? "shared.txt" : "left.txt";
    project.commit("Break main", { [name]: onMain || "left\n" });
    project.hold();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", work);
        yield* cake.until(() => project.checks().length === 1);
        project.repository.revert();
        project.release();
        yield* cake.until((queue) => queue === undefined || queue.problem !== undefined);
        yield* cake.until(settled);
        expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
        expect(
          (yield* cake.storage.state()).coordinatorDigest?.filter(
            (item) => item.autoMergeOutcome?.merged === false,
          ) ?? [],
        ).toEqual([]);
      }),
    );
    expect(project.prompts).toEqual([]);
    expect(project.agent.asked).toEqual([]);
  },
);

it("combines again before it blames a conflict on work, when main moved meanwhile", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "shared.txt": "from alpha\n" });
      project.commit("Conflict", { "shared.txt": "from main\n" });
      project.moments.replaying = Effect.sync(() => {
        delete project.moments.replaying;
        project.repository.revert();
      });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toEqual([]);
});

it.each(["a commit", "an uncommitted file"])(
  "leaves out work that got %s by hand while it was checked, and merges the rest",
  async (change) => {
    const project = setup();
    project.hold();
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until(() => project.checks().length === 1);
        project.repository.write(workspace, { "later.txt": "later\n" });
        if (change === "a commit") project.commit("Later", {}, workspace);
        project.release();
        yield* cake.until(settled);
        expect(yield* cake.request("beta")).toMatchObject({ state: "landed" });
        expect(yield* cake.request("alpha")).toMatchObject({
          state: "failed",
          outcome: { merged: false },
          message: expect.stringContaining(change === "a commit" ? "HEAD is now" : "later.txt"),
        });
        expect(project.repository.read("later.txt", workspace)).toBe("later\n");
      }),
    );
    expect(project.subjects()).toEqual(["Work of beta", "Base"]);
  },
);

it("does not resolve a session that got a commit by hand while Git merged its checked work", async () => {
  const project = setup();
  let workspace = "";
  project.moments.movingTarget = Effect.sync(() => project.commit("Later", {}, workspace));
  await project.start((cake) =>
    Effect.gen(function* () {
      workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "failed",
        outcome: { merged: true, resolutionSucceeded: false },
      });
    }),
  );
  expect(project.repository.messageOf(project.head(workspace))).toBe("Later");
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it.each(["the session gets a message", "the command changes"])(
  "drops a failed check when %s right before an agent is told",
  async (what) => {
    const project = setup();
    project.commit("Prepare", { "left.txt": "left\n" });
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "right.txt": "right\n" });
        // The check is done. What follows is the last look at main before the consequences.
        project.moments.readingTarget = Effect.suspend(() => {
          if (project.checks().length < 1) return Effect.void;
          delete project.moments.readingTarget;
          if (what !== "the command changes") return cake.storage.invalidateAutoMerge(workspace);
          return Effect.sync(() => project.configure({ mergeCheckCommand: "true" }));
        });
        yield* cake.until((item) => item === undefined || item.problem !== undefined);
        yield* cake.pass;
        expect(yield* cake.request("alpha")).toMatchObject({
          state: what === "the command changes" ? "landed" : "canceled",
        });
        expect(
          (yield* cake.storage.state()).coordinatorDigest?.filter(
            (item) => item.autoMergeOutcome?.merged === false,
          ) ?? [],
        ).toEqual([]);
      }),
    );
    expect(project.moments.readingTarget).toBeUndefined();
    expect(project.prompts).toEqual([]);
    expect(project.agent.asked).toEqual([]);
  },
);
