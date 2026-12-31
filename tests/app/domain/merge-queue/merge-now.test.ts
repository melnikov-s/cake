import { Effect, Fiber } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import { closeDuringCheck } from "../../../helpers/merge-queue/crash";
import {
  fresh,
  gate,
  isLanded,
  lastCheck,
  runningBatch,
  settled,
  why,
} from "../../../helpers/merge-queue/harness";
import { cleanedUp, setup, type Cake } from "../../../helpers/merge-queue/memory";
import {
  commitOnBatch,
  fixTests,
  runAll,
  setupBeside,
  setupSteps,
  wayOut,
  type StepsProject,
} from "../../../helpers/merge-queue/steps";

/** Merge now: the user merges a batch or waiting work without its check. */

it("merges the running batch at once during its check, and says what had not finished", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.until(() => project.ran("build").length === 1);
      const batch = yield* runningBatch(cake);
      expect(yield* cake.user.mergeNow(batch)).toEqual({ outcome: "merging", ...batch });
      yield* cake.until(settled);
      // The check never got to its end.
      expect(project.isBuildHeld()).toBe(true);
      expect(yield* cake.batches).toMatchObject([
        {
          mergedNow: {
            by: "user",
            skipped: [{ command: project.steps.build, status: "unfinished" }],
          },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
          checks: [{ result: "stopped", commit: project.main() }],
        },
      ]);
      expect((yield* cake.batches)[0]?.problem).toBeUndefined();
      expect((yield* cake.records()).find((item) => item.worktreePath === work)?.state).toBe(
        "resolved",
      );
      expect(yield* why(cake.user.mergeNow(batch))).toContain("Nothing changed");
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("merges without a repair that the agent has not handed over, and stops the agent", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const alpha = yield* cake.reviewed("alpha");
      const repairing = gate();
      const merging = gate();
      let late = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          const decision = yield* wayOut(cake, project);
          yield* repairing.wait;
          late = yield* why(cake.as("agent").goOn({ sessions: [alpha], ...decision }));
          return "aborted" as const;
        });
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      // The turn of the agent ends with its batch, so it decides while that merges.
      project.moments.movingTarget = merging.wait;
      yield* cake.user.mergeNow(yield* runningBatch(cake));
      yield* cake.until(() => project.agent.stopped.length > 0);
      repairing.open();
      yield* cake.until(() => late !== "");
      merging.open();
      yield* cake.until(settled);
      expect(late).toContain("has ended");
      expect(project.agent.stopped).toEqual(["agent"]);
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({
        mergedNow: {
          skipped: [
            {
              command: project.steps.tests,
              status: "failed",
              failedTests: { names: ["a.test.ts > adds"] },
            },
            { command: project.steps.build, status: "unfinished" },
          ],
        },
        sessions: [{ outcome: "merged" }],
      });
      expect(batch?.repair).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.repository.read("alpha.txt")).toBe("FAILING\n");
});

it.each(["while its check runs", "while the agent works on the next one", "before Cake used it"])(
  "merges a repair that was handed over, %s",
  async (moment) => {
    const project = setupSteps();
    if (moment === "while its check runs") project.holdBuild();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        const asked = gate();
        project.agent.act = () =>
          Effect.gen(function* () {
            if (project.agent.asked.length === 2) {
              yield* asked.wait;
              return "aborted" as const;
            }
            const { commit } = yield* lastCheck(cake);
            // The second one still fails.
            const content = moment.startsWith("while the agent") ? "FAILING still\n" : "fixed\n";
            yield* cake.as("agent").goOn({
              sessions,
              repair: {
                target: project.main(),
                commit: fixTests(project, commit, content),
                reason: "Fix",
              },
              recheck: project.recheck(commit),
            });
            if (moment === "before Cake used it")
              yield* cake.user.mergeNow(yield* runningBatch(cake));
            return "complete" as const;
          });
        if (moment === "while its check runs")
          yield* cake.until(() => project.ran("build").length === 1);
        if (moment === "while the agent works on the next one")
          yield* cake.until(() => project.agent.asked.length === 2);
        if (moment !== "before Cake used it") yield* cake.user.mergeNow(yield* runningBatch(cake));
        asked.open();
        yield* cake.until(settled);
        expect((yield* cake.batches)[0]).toMatchObject({
          repair: { commit: project.main(), reason: "Fix" },
          mergedNow: { by: "user" },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
      }),
    );
    expect(project.subjects()).toEqual([
      "Merge queue repair: Fix",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
);

it("merges onto a main that moved only after the user agreed to that commit", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.ran("build").length === 1);
      const batch = yield* runningBatch(cake);
      const from = project.main();
      project.commit("Add first.txt", { "first.txt": "first.txt\n" });
      const target = project.main();
      expect(yield* cake.user.mergeNow(batch)).toEqual({
        outcome: "target-moved",
        targetBranch: "main",
        from,
        target,
      });
      // Nothing changed for the batch.
      expect((yield* cake.pass)?.activity).toBe("checking");
      expect((yield* cake.pass)?.mergingNow).toBeUndefined();

      // It moves once more between the user's answer and the merge.
      let moved = "";
      project.moments.inspectingTarget = Effect.suspend(() => {
        delete project.moments.inspectingTarget;
        moved = project.commit("Add second.txt", { "second.txt": "second.txt\n" });
        return cake.pass;
      });
      yield* cake.user.mergeNow({ ...batch, target });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("main moved before the merge");
      expect(project.subjects()).toEqual(["Add second.txt", "Add first.txt", "Base"]);
      expect(yield* cake.user.mergeNow(batch)).toMatchObject({ from: target, target: moved });
      yield* cake.user.mergeNow({ ...batch, target: moved });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: { skipped: [{}, {}, {}] },
        sessions: [{ outcome: "merged" }],
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Add second.txt", "Add first.txt", "Base"]);
});

it("merges once when the user chooses Merge now just as the checked batch merges", async () => {
  const project = setup();
  const merging = gate();
  let merges = 0;
  project.moments.movingTarget = Effect.suspend(() => {
    merges += 1;
    return merging.wait;
  });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.pass;
      yield* merging.reached;
      const call = yield* why(cake.user.mergeNow(yield* runningBatch(cake))).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* cake.wait(300);
      merging.open();
      expect(yield* Fiber.join(call)).toContain("Nothing changed");
      yield* cake.until(settled);
      const batches = yield* cake.batches;
      expect(batches).toMatchObject([{ sessions: [{ outcome: "merged" }] }]);
      // It had passed its complete check.
      expect(batches[0]?.mergedNow).toBeUndefined();
    }),
  );
  expect(merges).toBe(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("merges once when the user chooses Merge now between the end of the check and the merge", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const answers: unknown[] = [];
      project.moments.inspectingTarget = Effect.gen(function* () {
        delete project.moments.inspectingTarget;
        // Twice, as after a double click.
        for (let click = 0; click < 2; click += 1)
          answers.push(yield* Effect.flatMap(runningBatch(cake), cake.user.mergeNow));
      });
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect(answers).toMatchObject([{ outcome: "merging" }, { outcome: "merging" }]);
      const batches = yield* cake.batches;
      expect(batches).toMatchObject([{ sessions: [{ outcome: "merged" }] }]);
      expect(batches[0]?.mergedNow).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("merges chosen waiting work beside a running check, which then checks the rest on the moved main", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.hold(["gamma"], true);
      yield* cake.pass;
      const beta = yield* cake.reviewed("beta");
      expect(
        yield* why(cake.user.mergeNow({ sessions: [beta, yield* cake.reviewed("gamma")] })),
      ).toContain("“gamma work”: Held");
      yield* cake.user.mergeNow({ sessions: [beta] });
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(project.checks()).toHaveLength(1);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: { by: "user", skipped: [{ status: "unfinished" }] },
        sessions: [{ sessionId: "beta", outcome: "merged" }],
        checks: [],
      });
      project.release();
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      // The rest passed the complete check on what main has now.
      expect(project.checks().at(-1)).toBe(project.main());
      expect((yield* cake.batches)[1]).toMatchObject({ sessions: [{ outcome: "merged" }] });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
});

it.each([
  { held: true, how: "that somebody held" },
  { held: false, how: "in one step" },
])(
  "merges work out of a running batch now $how, and checks the rest on the moved main",
  async ({ held }) => {
    const project = setup();
    project.hold();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        yield* cake.until(() => project.checks().length === 1);
        const sessions = [yield* cake.reviewed("beta")];
        if (held) {
          yield* cake.user.hold(["beta"], true, "Merge it now");
          yield* cake.until(() => project.checks().length === 2);
          expect(yield* why(cake.user.mergeNow({ sessions }))).toContain("Held in the merge queue");
        }
        const checks = project.checks().length;
        yield* cake.user.mergeNow({ sessions, ...(held ? { heldSessionIds: ["beta"] } : null) });
        const queue = yield* cake.pass;
        expect(queue?.sessions.find((item) => item.sessionId === "beta")?.inBatch).toBe(false);
        yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
        const merged = project.main();
        expect(project.subjects()).toEqual(["Work of beta", "Base"]);
        project.release();
        yield* cake.until(settled);
        // Without the hold, no check of the rest began on the old main.
        expect(project.checks()).toHaveLength(checks + 1);
        expect(project.checks().at(-1)).toBe(project.main());
        expect(project.repository.parentOf(project.main())).toBe(merged);
        expect(yield* cake.batches).toMatchObject([
          { mergedNow: { by: "user" }, sessions: [{ sessionId: "beta", outcome: "merged" }] },
          {
            sessions: [
              { sessionId: "alpha", outcome: "merged" },
              {
                sessionId: "beta",
                outcome: "left",
                reason: held ? "On hold: Merge it now" : "Taken out of the batch to merge now",
              },
            ],
          },
        ]);
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
  },
);

it("keeps the repairs of a running batch when the user merges a part of it now", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      project.agent.act = () =>
        Effect.gen(function* () {
          const decision = yield* wayOut(cake, project);
          yield* cake.as("agent").goOn({ sessions, ...decision });
          return "complete" as const;
        });
      yield* cake.until(() => project.ran("build").length === 1);
      expect(yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("beta")] })).toMatchObject(
        { repair: { reason: "Fix", missingSessionIds: ["alpha"] } },
      );
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      yield* cake.until(() => project.ran("build").length === 2);
      project.releaseBuild();
      yield* cake.until(settled);
      // The complete check, also of the step that the agent had kept.
      expect((yield* cake.batches)[1]?.checks.at(-1)?.decisions).toBeUndefined();
      expect(project.ran("types").at(-1)).toBe(project.main());
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of alpha",
    "Work of beta",
    "Base",
  ]);
});

it("merges work out of a batch while its agent repairs, which then goes on with the rest", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const alpha = yield* cake.reviewed("alpha");
      const beta = yield* cake.reviewed("beta");
      const repairing = gate();
      project.agent.act = () =>
        Effect.gen(function* () {
          const decision = yield* wayOut(cake, project);
          yield* repairing.wait;
          const agent = cake.as("agent");
          expect(yield* why(agent.goOn({ sessions: [alpha, beta], ...decision }))).toMatch(
            /took it out of the batch|already merged/,
          );
          yield* agent.goOn({ sessions: [alpha], ...decision });
          return "complete" as const;
        });
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.user.mergeNow({ sessions: [beta] });
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect((yield* cake.pass)?.activity).toBe("repairing");
      repairing.open();
      yield* cake.until(settled);
      expect(project.ran("build").at(-1)).toBe(project.main());
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of alpha",
    "Work of beta",
    "Base",
  ]);
});

it("does not take work out of a batch that is just merging it, and merges it once", async () => {
  const project = setup();
  const merging = gate();
  project.moments.movingTarget = merging.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.pass;
      yield* merging.reached;
      const call = yield* why(
        cake.user.mergeNow({ sessions: [yield* cake.reviewed("beta")] }),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* cake.wait(300);
      merging.open();
      expect(yield* Fiber.join(call)).toContain("already merged");
      yield* cake.until(settled);
      expect(yield* cake.batches).toMatchObject([
        { sessions: [{ outcome: "merged" }, { outcome: "merged" }] },
      ]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("lets work that left a batch wait for the next one when it could not merge now", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.until(() => project.checks().length === 1);
      project.repository.write(project.root, { "beta.txt": "mine\n" });
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("beta")] });
      const queue = yield* cake.until((item) => item?.notMerged !== undefined);
      expect(queue?.notMerged?.detail).toContain("beta.txt");
      yield* cake.until(() => project.checks().length === 2);
      project.repository.write(project.root, { "beta.txt": undefined });
      project.release();
      yield* cake.until(settled);
      expect((yield* cake.batches).map(({ sessions }) => sessions.map((i) => i.sessionId))).toEqual(
        [["beta"], ["beta"], ["alpha", "beta"]],
      );
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("keeps uncommitted files of main when waiting work merges now, and merges once they are gone", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "shared.txt": "BROKEN\n" });
      yield* cake.until((queue) => queue?.stopped !== undefined);
      project.repository.write(project.root, { "shared.txt": "mine\n" });
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("alpha")] });
      const queue = yield* cake.until(
        (item) => item?.problem?.summary.includes("Waiting") === true,
      );
      expect(queue?.problem?.summary).toBe("Waiting for shared.txt");
      expect(project.repository.read("shared.txt")).toBe("mine\n");
      project.repository.write(project.root, { "shared.txt": "base\n" });
      yield* cake.until(settled);
      // The failure of the batch before is part of what the user skipped.
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: { skipped: [{ status: "failed" }] },
        sessions: [{ outcome: "merged" }],
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("lets the user merge now, also through whoever decides about the queue, and no other agent", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const beta = { sessions: [yield* cake.reviewed("beta")] };
      const repairing = gate();
      project.agent.act = () => repairing.wait.pipe(Effect.as("aborted" as const));
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      const batch = yield* runningBatch(cake);
      for (const sessionId of ["agent", "alpha", "beta"])
        for (const input of [batch, beta])
          expect(yield* why(cake.as(sessionId).mergeNow(input))).toContain(
            sessionId === "agent"
              ? "The agent of a batch cannot"
              : "not the project's merge manager",
          );
      const chat = cake.as(projectChatSessionId(project.root));
      project.manage("alpha");
      for (const input of [batch, { sessions: [yield* cake.reviewed("alpha")] }])
        expect(yield* why(cake.as("alpha").mergeNow(input))).toContain("its own work");
      for (const input of [batch, beta])
        expect(yield* why(chat.mergeNow(input))).toContain("as merge manager");
      project.manage(undefined);
      expect(project.subjects()).toEqual(["Base"]);

      // It also works while no batch starts by itself.
      yield* chat.mergeNow(batch);
      repairing.open();
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      expect((yield* cake.batches)[0]).toMatchObject({ mergedNow: { by: "project-chat" } });
      yield* chat.mergeNow(beta);
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        startedBy: "project-chat",
        mergedNow: { by: "project-chat" },
      });

      project.manage("manager");
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      yield* cake.as("manager").mergeNow({ sessions: [yield* cake.reviewed("gamma")] });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({ mergedNow: { by: "manager" } });
    }),
  );
  expect(project.subjects()).toEqual(["Work of gamma", "Work of beta", "Work of alpha", "Base"]);
});

/** Two sessions whose batch stops after its agent handed over a repair, which never merged. */
const stopRepaired = (
  project: StepsProject,
  how: "the user stopped it" | "its agent gave up" = "the user stopped it",
) => {
  if (how === "the user stopped it") project.holdBuild();
  return project.start((cake) =>
    Effect.gen(function* () {
      // Then nothing starts again by itself.
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length === 2) {
            yield* cake.as("agent").giveUp("The tests need another design.");
            return "complete" as const;
          }
          const { commit } = yield* lastCheck(cake);
          const content = how === "its agent gave up" ? "FAILING still\n" : "fixed\n";
          yield* cake.as("agent").goOn({
            sessions,
            repair: {
              target: project.main(),
              commit: fixTests(project, commit, content),
              reason: "Fix",
            },
            recheck: project.recheck(commit),
          });
          return "complete" as const;
        });
      yield* cake.user.start(...sessions);
      if (how === "the user stopped it") {
        yield* cake.until(() => project.ran("build").length === 1);
        yield* cake.user.stop;
      }
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue?.activity).toBeUndefined();
      expect(project.subjects()).toEqual(["Base"]);
    }),
  );
};

it.each(["the user stopped it", "its agent gave up"] as const)(
  "merges a stopped batch with its repair, also after a restart of Cake, when %s",
  async (how) => {
    const project = setupSteps();
    await stopRepaired(project, how);
    await project.start((cake) =>
      Effect.gen(function* () {
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        expect(yield* cake.user.mergeNow({ sessions })).toMatchObject({
          outcome: "merging",
          repair: { reason: "Fix", missingSessionIds: [] },
        });
        yield* cake.until(settled);
        expect((yield* cake.batches)[0]).toMatchObject({
          repair: { commit: project.main(), reason: "Fix" },
          mergedNow: {
            by: "user",
            // What had failed before the repair; no step ran on what merges now.
            skipped: [
              { status: "unfinished" },
              { status: how === "its agent gave up" ? "failed" : "unfinished" },
              { status: "unfinished" },
            ],
          },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
      }),
    );
    expect(project.subjects()).toEqual([
      "Merge queue repair: Fix",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
);

it.each(["while the new session works", "after it gave up and Cake restarted"] as const)(
  "merges the repair of an earlier session too, %s",
  async (when) => {
    const project = setupSteps();
    const { agent } = project;
    const works = when === "while the new session works";
    const merge = (cake: Cake) =>
      Effect.gen(function* () {
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        yield* cake.user.mergeNow(works ? yield* runningBatch(cake) : { sessions });
        yield* cake.until(settled);
        const [batch] = yield* cake.batches;
        expect(batch).toMatchObject({
          mergedNow: {
            by: "user",
            skipped: [
              // The first step had passed on the very commit that merges while the batch runs.
              ...(works ? [] : [{ status: "unfinished" }]),
              { status: "failed", failedTests: { names: ["a.test.ts > adds"] } },
              { status: "unfinished" },
            ],
          },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
        expect(batch?.openRepair).toBeUndefined();
      });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* setEnabled(project.root, false);
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        agent.act = () =>
          Effect.gen(function* () {
            const as = cake.as(agent.asks.at(-1) ?? "");
            if (agent.asked.length === 2) {
              if (works) return yield* Effect.never;
              yield* as.giveUp("The tests need another design.");
              return "complete" as const;
            }
            const { commit: checked } = yield* lastCheck(cake);
            const { commit } = commitOnBatch(project, { "beta.txt": "typed\n" });
            yield* as.goOn({
              sessions,
              repair: { target: project.main(), commit, reason: "Use a known word" },
              recheck: runAll(project, checked),
            });
            return "complete" as const;
          });
        yield* cake.user.start(...sessions);
        yield* cake.until((queue) => agent.asked.length === 2 && (works || !!queue?.stopped));
        expect(agent.asks).toEqual(["agent", "agent-2"]);
        expect((yield* cake.batches)[0]?.openRepair).toMatchObject({
          reason: "Use a known word",
          sessionIds: ["alpha", "beta"],
        });
        if (works) yield* merge(cake);
      }),
    );
    if (!works) await project.start(merge);
    expect(project.subjects()).toEqual([
      "Merge queue repair: Use a known word",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
);

it("leaves a repair out until all of the work that it was made with merges", async () => {
  const project = setupSteps();
  await stopRepaired(project);
  await project.start((cake) =>
    Effect.gen(function* () {
      const alpha = yield* cake.reviewed("alpha");
      expect(yield* cake.user.mergeNow({ sessions: [alpha] })).toMatchObject({
        repair: { reason: "Fix", missingSessionIds: ["beta"] },
      });
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("beta")] });
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
});

it("merges nothing if the repair does not fit any more, and the next time merges without it", async () => {
  const project = setupSteps();
  await stopRepaired(project);
  await project.start((cake) =>
    Effect.gen(function* () {
      // The repair changes a file that only this work has.
      yield* cake.user.sendBack("Not now.", yield* cake.reviewed("alpha"));
      const sessions = [yield* cake.reviewed("beta")];
      yield* cake.user.mergeNow({ sessions });
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "The repair does not fit",
        detail: expect.stringContaining("Merge now again merges them without any repair"),
      });
      expect(project.subjects()).toEqual(["Base"]);
      expect(yield* cake.user.mergeNow({ sessions })).not.toHaveProperty("repair");
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Base"]);
});

it("does not start the rest of a stopped queue when the user merges a part of it", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" });
      yield* cake.until((queue) => queue?.stopped !== undefined);
      const checks = project.checks().length;
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("alpha")] });
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      yield* cake.until((queue) => !queue?.activity);
      expect(yield* cake.pass).toMatchObject({
        stopped: "problem",
        sessions: [{ sessionId: "beta" }],
      });
      expect(project.checks()).toHaveLength(checks);
    }),
  );
});

it("merges held work only after the user saw the hold, and keeps the hold until then", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.user.hold(["alpha"], true, "Wait for the release");
      yield* cake.storage.holdLanding("beta", chat, "Wait for the review");
      yield* cake.pass;
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      const refused = yield* why(cake.user.mergeNow({ sessions, heldSessionIds: ["alpha"] }));
      expect(refused).toContain("“beta work”: Project Chat holds it: Wait for the review");
      expect(refused).not.toContain("alpha");
      expect((yield* cake.pass)?.sessions).toMatchObject([{ held: true }, { held: true }]);

      yield* cake.user.mergeNow({ sessions, heldSessionIds: ["alpha", "beta"] });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: {
          by: "user",
          holds: [
            { sessionId: "alpha", reason: expect.stringContaining("Wait for the release") },
            { sessionId: "beta", reason: expect.stringContaining("Wait for the review") },
          ],
        },
        sessions: [{ outcome: "merged" }, { outcome: "merged" }],
      });
      for (const sessionId of ["alpha", "beta"])
        expect(isLanded(yield* cake.request(sessionId))).toBe(true);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it.each([true, false])(
  "merges a running batch with work that somebody holds meanwhile only if the user confirmed it: %s",
  async (confirmed) => {
    const project = setup();
    project.hold();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until(() => project.checks().length === 1);
        const batch = yield* runningBatch(cake);
        yield* cake.user.hold(["beta"], true, "Not yet");
        yield* cake.user.mergeNow({
          ...batch,
          ...(confirmed ? { heldSessionIds: ["beta"] } : null),
        });
        yield* cake.until(confirmed ? settled : (queue) => queue?.sessions.length === 1);
        yield* cake.until((queue) => !queue?.activity);
        const [record] = yield* cake.batches;
        const beta = record?.sessions.find((session) => session.sessionId === "beta");
        expect(beta?.outcome).toBe(confirmed ? "merged" : "left");
        expect(beta?.reason).toBe(confirmed ? undefined : "On hold: Not yet");
      }),
    );
    expect(project.subjects()).toEqual([
      ...(confirmed ? ["Work of beta"] : []),
      "Work of alpha",
      "Base",
    ]);
  },
);

it("names what is in the way and what helps when work cannot be forced", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      const alpha = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      const batch = yield* runningBatch(cake);
      const beta = yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const waiting = { sessions: [yield* cake.reviewed("beta")] };
      for (const [path, input] of [
        [alpha, batch],
        [beta, waiting],
      ] as const) {
        project.busy.add(path);
        expect(yield* why(cake.user.mergeNow(input))).toMatch(/idle\. It has to finish first/);
        project.busy.delete(path);
        project.repository.write(path, { "draft.txt": "draft\n" });
        expect(yield* why(cake.user.mergeNow(input))).toMatch(/draft\.txt.*Commit or discard them/);
        project.repository.write(path, { "draft.txt": undefined });
      }
      expect((yield* cake.pass)?.activity).toBe("checking");
      expect(project.subjects()).toEqual(["Base"]);

      // Beside a running check, nobody waits for the files.
      project.repository.write(project.root, { "beta.txt": "mine\n" });
      yield* cake.user.mergeNow(waiting);
      const queue = yield* cake.until((item) => item?.notMerged !== undefined);
      expect(queue?.notMerged?.detail).toContain("beta.txt");
      expect(queue?.activity).toBe("checking");
      project.repository.write(project.root, { "beta.txt": undefined });
      yield* cake.user.mergeNow(waiting);
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect((yield* cake.pass)?.notMerged).toBeUndefined();
      project.release();
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
});

it("merges work of a project that has no check command any more, if the user forces it", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      project.configure({ mergeCheckCommand: "" });
      const queue = yield* cake.pass;
      expect(queue?.problem?.summary).toBe("The project has no check command");
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("alpha")] });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        combined: { steps: [] },
        mergedNow: { by: "user", skipped: [] },
        sessions: [{ outcome: "merged" }],
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("names what failed and what had not finished among steps that run at the same time", async () => {
  const project = setupBeside();
  project.hold("tests");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.until(() =>
        cake.batches.pipe(
          Effect.map(([batch]) => {
            const results = batch?.checks.map(({ result }) => result ?? "running");
            return results?.join() === "passed,exit,passed,running";
          }),
        ),
      );
      yield* cake.user.mergeNow(yield* runningBatch(cake));
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: {
          by: "user",
          skipped: [
            { command: project.steps.lint, status: "failed" },
            { command: project.steps.tests, status: "unfinished" },
          ],
        },
        sessions: [{ outcome: "merged" }],
      });
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.agent.asked).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it.each([false, true])(
  "merges a batch whose check went on over a restart, and asks first if main moved: %s",
  async (moved) => {
    const project = setup();
    const check = await closeDuringCheck(project);
    if (moved) project.commit("Add other.txt", { "other.txt": "other.txt\n" });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until((queue) => queue?.activity === "checking");
        const batch = yield* runningBatch(cake);
        const answer = yield* cake.user.mergeNow(batch);
        if (moved) {
          const target = project.main();
          expect(answer).toMatchObject({ outcome: "target-moved", from: check.target, target });
          expect(project.isRunning(check)).toBe(true);
          yield* cake.user.mergeNow({ ...batch, target });
        } else expect(answer).toMatchObject({ outcome: "merging" });
        yield* cake.until(settled);
        expect(project.isRunning(check)).toBe(false);
        expect((yield* cake.batches)[0]).toMatchObject({
          mergedNow: { by: "user", skipped: [{ status: "unfinished" }] },
          checks: [{ result: "stopped" }],
          sessions: [{ outcome: "merged" }],
        });
        yield* cleanedUp(cake, project);
      }),
    );
    expect(project.checks()).toEqual([check.commit]);
    expect(project.subjects()).toEqual([
      "Work of alpha",
      ...(moved ? ["Add other.txt"] : []),
      "Base",
    ]);
  },
);
