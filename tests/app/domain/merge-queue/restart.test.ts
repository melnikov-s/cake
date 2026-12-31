import { Effect } from "effect";
import { expect, it } from "vitest";
import { closeDuringCheck, endedWhileClosed } from "../../../helpers/merge-queue/crash";
import { gate, isStopped, settled } from "../../../helpers/merge-queue/harness";
import { cleanedUp, setup } from "../../../helpers/merge-queue/memory";
import { commitOnBatch, runAll, setupSteps, wayOut } from "../../../helpers/merge-queue/steps";

/**
 * What a batch does that Cake closed on. How its processes outlive Cake is in
 * `tests/integration/merge-queue-checks.test.ts`.
 */

it("gives a batch that failed while Cake was closed to an agent, and checks nothing again", async () => {
  const project = setup();
  const check = await closeDuringCheck(project, {
    alpha: { "alpha.txt": "alpha\n" },
    beta: { "beta.txt": "BROKEN\n" },
  });
  project.release();
  await endedWhileClosed(project, check);
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "The agent did not decide",
        checkId: check.runId,
      });
      expect(yield* cake.batches).toMatchObject([
        { agent: { sessionId: "agent" }, checks: [{ id: check.runId, result: "exit" }] },
      ]);
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.agent.asked).toMatchObject([expect.stringContaining("this is BROKEN")]);
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Base"]);
});

it.each(["the command changed", "main moved", "the session left"])(
  "takes no result from before the restart for other work when %s while Cake was closed",
  async (what) => {
    const project = setup();
    let second = 0;
    project.program("second", () => Effect.sync(() => ((second += 1), {})));
    const check = await closeDuringCheck(project);
    if (what === "main moved") {
      project.commit("Move main", { "unrelated.txt": "changed\n" });
    }
    if (what === "the command changed") project.configure({ mergeCheckCommand: "second" });
    project.release();
    await endedWhileClosed(project, check);
    await project.start((cake) =>
      Effect.gen(function* () {
        if (what === "the session left") yield* cake.user.hold(["alpha"], true);
        yield* cake.until((queue) =>
          what === "the session left"
            ? cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined))
            : settled(queue),
        );
        yield* cleanedUp(cake, project);
      }),
    );
    if (what === "main moved") {
      expect(project.checks()).toHaveLength(2);
      expect(project.checks()[1]).toBe(project.main());
      expect(project.subjects()).toEqual(["Work of alpha", "Move main", "Base"]);
    } else if (what === "the command changed") {
      expect(second).toBe(1);
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    } else {
      expect(project.checks()).toHaveLength(1);
      expect(project.subjects()).toEqual(["Base"]);
    }
  },
);

it("loads the file of a Cake whose batches ended with it, and starts such a batch again", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.join("held", { "held.txt": "held\n" });
      yield* cake.user.hold(["held"], true, "Not yet");
    }),
  );
  const saved = JSON.parse(project.savedQueue() ?? "");
  const { running: _, ...data } = saved.data;
  const [alpha] = data.batches;
  const beta = { sessionId: "beta", projectPath: project.root, title: "beta work", commit: "b" };
  const { endedAt: _ended, result: _result, ...run } = alpha.checks[0];
  const { endedAt: _batchEnded, ...open } = alpha;
  data.batches.unshift({ ...open, id: "old", sessions: [beta], checks: [{ ...run, id: "run" }] });
  project.saveQueue(`${JSON.stringify({ version: 1, data })}\n`);
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* cake.batches).toMatchObject([
        {
          id: "old",
          sessions: [{ sessionId: "beta" }],
          checks: [{ result: "stopped" }],
          problem: { summary: "Interrupted" },
        },
        { sessions: [{ sessionId: "alpha", outcome: "merged" }], checks: [{ result: "passed" }] },
      ]);
      yield* cake.until(() =>
        cake.request("beta").pipe(Effect.map((item) => item?.state === "landed")),
      );
      expect(yield* cake.batches).toHaveLength(3);
      expect(yield* cake.request("held")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.unreadableQueue()).toBeUndefined();
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it.each([
  { how: "passes while Cake is closed", passes: true },
  { how: "fails while Cake is closed", passes: false },
  { how: "still runs after the restart", passes: true },
  { how: "vanishes", passes: true },
])("goes on after a restart when the second run of failed tests $how", async ({ how, passes }) => {
  const project = setupSteps();
  if (passes) project.failTests(1);
  project.holdSecondRun();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": passes ? "alpha\n" : "FAILING\n" });
      yield* cake.until(() => project.ran("tests").length === 2);
    }),
  );
  const check = project.savedChecks()[0];
  if (!check) throw new Error("No check was saved");
  expect(check.retryNote).toBe("a.test.ts\n");
  if (how === "vanishes") await project.kill(check);
  if (how !== "still runs after the restart") {
    project.releaseSecondRun();
    await endedWhileClosed(project, check);
  }
  await project.start((cake) =>
    Effect.gen(function* () {
      if (how === "still runs after the restart") {
        yield* cake.until((queue) => queue?.activity === "checking");
        yield* cake.pass;
        expect(project.isRunning(check)).toBe(true);
        project.releaseSecondRun();
      }
      yield* cake.until((queue) => settled(queue) || queue?.stopped !== undefined);
      yield* cleanedUp(cake, project);
      const [batch, ...others] = yield* cake.batches;
      expect(others).toEqual([]);
      expect(batch?.checks.map(({ retry, result }) => [retry, result])).toEqual([
        [undefined, "exit"],
        ...(how === "vanishes" ? [[true, "stopped"]] : []),
        [true, passes ? "passed" : "exit"],
        ...(passes ? [[undefined, "passed"]] : []),
      ]);
      if (passes) expect(batch?.unreliable).toEqual(["a.test.ts > adds"]);
    }),
  );
  const { commit } = check;
  expect(project.ran("types")).toEqual([commit]);
  expect(project.ran("tests")).toEqual([
    commit,
    `${commit} again`,
    ...(how === "vanishes" ? [`${commit} again`] : []),
  ]);
  expect(project.ran("build")).toEqual(passes ? [commit] : []);
  expect(project.agent.asked).toHaveLength(passes ? 0 : 1);
  expect(project.subjects()).toEqual(passes ? ["Work of alpha", "Base"] : ["Base"]);
});

it.each(["works", "has just decided"])(
  "starts the work again after a restart when Cake closed while the agent %s",
  async (moment) => {
    const project = setupSteps();
    project.holdBuild();
    const working = gate();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        project.agent.act = () =>
          Effect.gen(function* () {
            if (moment === "works") yield* working.wait;
            yield* cake.as("agent").goOn({
              sessions: [yield* cake.reviewed("alpha")],
              ...(yield* wayOut(cake, project)),
            });
            return "complete" as const;
          });
        if (moment === "works") {
          yield* cake.until((queue) => queue?.activity === "repairing");
          yield* working.reached;
        } else yield* cake.until(() => project.ran("build").length === 1);
      }),
    );
    // What the agent let run goes on until Cake is back, and then ends without counting.
    const check = project.savedChecks()[0];
    expect(check === undefined).toBe(moment === "works");
    if (check) expect(project.isRunning(check)).toBe(true);
    delete project.agent.act;
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(() => project.ran("types").length === 2);
        if (check) {
          expect(project.isRunning(check)).toBe(false);
          // The repair that was handed over comes along, so no agent has to do it again.
          project.releaseBuild();
          yield* cake.until(settled);
          expect(yield* cake.batches).toMatchObject([
            { carriedRepairs: [{ reason: "Fix" }], sessions: [{ outcome: "merged" }] },
            { agent: { sessionId: "agent" }, problem: { summary: "Interrupted" } },
          ]);
          yield* cleanedUp(cake, project);
          return;
        }
        yield* cake.until((queue) => queue?.stopped !== undefined);
        expect(yield* cake.batches).toMatchObject([
          { problem: { summary: "The agent did not decide" } },
          { agent: { sessionId: "agent" }, problem: { summary: "Interrupted" } },
        ]);
        expect((yield* cake.batches)[1]?.checks.every((run) => run.endedAt !== undefined)).toBe(
          true,
        );
        yield* cleanedUp(cake, project);
      }),
    );
    expect(project.agent.asked).toHaveLength(check ? 1 : 2);
    expect(project.subjects()).toEqual(
      check ? ["Merge queue repair: Fix", "Work of alpha", "Base"] : ["Base"],
    );
  },
);

it("still says what had failed when Cake closes while the user's stop of an agent's batch ends", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha")],
            ...(yield* wayOut(cake, project)),
          });
          return "complete" as const;
        });
      yield* cake.until(() => project.ran("build").length === 1);
      yield* cake.user.stop;
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until(isStopped);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toMatchObject({ summary: "Stopped", merged: [] });
      expect(batch?.problem?.detail).toContain("Its check had failed before");
      expect(batch?.problem?.failure).toContain("a.test.ts > adds");
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual(["Base"]);
});

it("starts the work again after a restart when Cake closed between two sessions of a batch", async () => {
  const project = setupSteps();
  const { agent } = project;
  const replacing = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      agent.act = () =>
        Effect.gen(function* () {
          const { combined, commit } = commitOnBatch(project, { "beta.txt": "typed\n" });
          agent.starting = replacing.wait;
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")],
            repair: { target: project.main(), commit, reason: "Use a known word" },
            recheck: runAll(project, combined),
          });
          return "complete" as const;
        });
      yield* cake.until(() => project.ran("tests").length > 0);
      yield* replacing.reached;
      const [batch] = yield* cake.batches;
      expect(batch?.agent).toBeUndefined();
      expect(batch?.earlierAgents).toMatchObject([{ sessionId: "agent" }]);
    }),
  );
  delete agent.act;
  delete agent.starting;
  const before = project.ran("types").length;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.stopped !== undefined);
      expect(yield* cake.batches).toMatchObject([
        { problem: { summary: "The agent did not decide" } },
        {
          earlierAgents: [{ sessionId: "agent", repair: { reason: "Use a known word" } }],
          problem: { summary: "Interrupted" },
        },
      ]);
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.ran("types").length).toBeGreaterThan(before);
  expect(project.subjects()).toEqual(["Base"]);
});

it("goes on with the check that a version with one step at a time saved", async () => {
  const project = setup();
  const check = await closeDuringCheck(project);
  const saved = JSON.parse(project.savedQueue() ?? "");
  const [batch] = saved.data.running;
  const [first] = batch.checks;
  delete batch.checks;
  batch.check = first;
  for (const item of batch.checked) {
    delete item.open;
    delete item.verdict;
  }
  project.saveQueue(JSON.stringify(saved));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      expect(project.isRunning(check)).toBe(true);
      project.release();
      yield* cake.until(settled);
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.unreadableQueue()).toBeUndefined();
  expect(project.checks()).toEqual([check.commit]);
});
