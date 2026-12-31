import { Effect, Fiber } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import {
  fresh,
  gate,
  lastCheck,
  runningBatch,
  settled,
  why,
} from "../../../helpers/merge-queue/harness";
import { cleanedUp, setup, type Cake } from "../../../helpers/merge-queue/memory";
import {
  commitOnBatch,
  runAll,
  setupSteps,
  type StepsProject,
} from "../../../helpers/merge-queue/steps";

/**
 * The user or an agent adds waiting work to the batch that runs. While `worker` works, only work
 * that waited for long starts a batch by itself.
 */

type Files = Readonly<Record<string, string>>;
const builds = (project: StepsProject, count: number) => () =>
  project.ran("build").length === count;
/** This work for the batch that runs now. */
const add = Effect.fn("add")(function* (cake: Cake, ...names: string[]) {
  const { batchId } = yield* runningBatch(cake);
  return yield* cake.user.add(batchId, ...(yield* Effect.forEach(names, cake.reviewed)));
});
const batchesEnded = (cake: Cake, count: number) =>
  cake.until(() =>
    cake.batches.pipe(
      Effect.map(
        (batches) =>
          batches.length === count && batches.every((item) => item.endedAt !== undefined),
      ),
    ),
  );
const merged = (...sessionIds: string[]) =>
  sessionIds.map((sessionId) => ({ sessionId, outcome: "merged" }));
/** The agent that has the batch now repairs these files, for everything that it was told of. */
const repair = Effect.fn("repair")(function* (cake: Cake, project: StepsProject, files: Files) {
  const { agent } = project;
  const { commit: checked } = yield* lastCheck(cake);
  const { commit } = commitOnBatch(project, files);
  const told = agent.asked.at(-1) ?? "";
  const names = [...told.matchAll(/^- .*: session (\S+), commit/gm)].map(([, name = ""]) => name);
  yield* cake.as(agent.asks.at(-1) ?? "").goOn({
    sessions: yield* Effect.forEach(names, cake.reviewed),
    repair: { target: project.main(), commit, reason: "Fix" },
    recheck: runAll(project, checked),
  });
  return "complete" as const;
});
const queued = (cake: Cake, sessionId: string) =>
  cake.pass.pipe(
    Effect.map((queue) => queue?.sessions.find((item) => item.sessionId === sessionId)),
  );

it("adds all waiting work during a check, and merges only once all of it was checked together", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      // Selected, so nothing joins this batch by itself.
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until(builds(project, 1));
      const before = yield* lastCheck(cake);
      // Declared before the batch's own work, and still it goes behind that.
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 30 });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      expect(yield* add(cake, "beta", "gamma")).toMatchObject({ notAdded: [] });
      expect(yield* queued(cake, "beta")).toMatchObject({ inBatch: false, adding: true });
      yield* cake.until(builds(project, 2));
      expect(project.subjects()).toEqual(["Base"]);
      const check = yield* lastCheck(cake);
      expect(check.commit).not.toBe(before.commit);
      expect(check.sessionIds).toEqual(["alpha", "beta", "gamma"]);
      project.releaseBuild();
      yield* cake.until(settled);
      const batches = yield* cake.batches;
      expect(batches).toHaveLength(1);
      expect(batches[0]?.sessions).toMatchObject(merged("alpha", "beta", "gamma"));
      expect(batches[0]?.sessions.map(({ addedBy }) => addedBy)).toEqual([
        undefined,
        "user",
        "user",
      ]);
      expect(project.main()).toBe(check.commit);
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.subjects()).toEqual(["Work of gamma", "Work of beta", "Work of alpha", "Base"]);
  expect(project.ran("types")).toHaveLength(2);
});

it("adds only the selection, and leaves held and other work in its place", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(builds(project, 1));
      for (const name of ["chosen", "other", "held"])
        yield* cake.join(name, { [`${name}.txt`]: `${name}\n` }, fresh);
      yield* cake.user.hold(["held"], true, "Not yet");
      const { queuedAt } = (yield* cake.request("held")) ?? {};
      const busy = yield* cake.join("busy", { "busy.txt": "busy\n" }, fresh);
      project.busy.add(busy);
      expect((yield* add(cake, "chosen", "held", "busy")).notAdded).toMatchObject([
        { sessionId: "held", reason: expect.stringContaining("Not yet") },
        { sessionId: "busy" },
      ]);
      expect(yield* queued(cake, "busy")).toHaveProperty("notAdded");
      expect(yield* queued(cake, "held")).not.toHaveProperty("notAdded");
      project.busy.clear();
      yield* cake.until(builds(project, 2));
      project.releaseBuild();
      yield* batchesEnded(cake, 1);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(merged("alpha", "chosen"));
      expect(yield* cake.request("other")).toMatchObject({ state: "ready" });
      expect(yield* cake.request("held")).toMatchObject({ state: "ready", queuedAt });
    }),
  );
});

it("does not merge a check that passes right after the click", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(builds(project, 1));
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* add(cake, "beta");
      project.releaseBuild();
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(merged("alpha", "beta"));
      expect(yield* cake.batches).toHaveLength(1);
    }),
  );
  expect(project.ran("build")).toHaveLength(2);
  expect(project.ran("build").at(-1)).toBe(project.main());
});

it("goes on with the same check when nothing fits, says why, and lets the work wait", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(builds(project, 1));
      const { commit } = yield* lastCheck(cake);
      yield* cake.join("clash", { "alpha.txt": "from clash\n" }, fresh);
      yield* add(cake, "clash");
      yield* cake.wait(3_000);
      const entry = yield* queued(cake, "clash");
      expect(entry).toMatchObject({ notAdded: "It conflicts with this batch in alpha.txt." });
      expect(entry).not.toHaveProperty("adding");
      expect(yield* lastCheck(cake)).toMatchObject({ commit });
      const chat = yield* cake.as(projectChatSessionId(project.root)).inspect;
      expect(chat.sessions.find(({ sessionId }) => sessionId === "clash")?.reason).toContain(
        "It conflicts with this batch in alpha.txt.",
      );
      project.releaseBuild();
      yield* batchesEnded(cake, 1);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(merged("alpha"));
      expect(yield* cake.request("clash")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.ran("build")).toHaveLength(1);
});

it("takes what fits and leaves out what conflicts with the batch", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(builds(project, 1));
      yield* cake.join("clash", { "alpha.txt": "from clash\n" }, { minutesAgo: 1 });
      yield* cake.join("fits", { "fits.txt": "fits\n" }, fresh);
      yield* add(cake, "clash", "fits");
      yield* cake.until(builds(project, 2));
      expect(yield* queued(cake, "clash")).toMatchObject({
        inBatch: false,
        notAdded: "It conflicts with this batch in alpha.txt.",
      });
      project.releaseBuild();
      yield* batchesEnded(cake, 1);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(merged("alpha", "fits"));
    }),
  );
});

it("keeps the repair that an agent works on, and checks it together with the added work", async () => {
  const project = setupSteps();
  const repairing = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        repairing.wait.pipe(
          Effect.andThen(repair(cake, project, { "alpha.txt": "fixed\n", "fix.txt": "fix\n" })),
        );
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("clash", { "fix.txt": "from clash\n" }, fresh);
      yield* add(cake, "beta", "clash");
      yield* cake.wait(3_000);
      expect((yield* cake.pass)?.activity).toBe("repairing");
      expect(yield* queued(cake, "beta")).toMatchObject({ adding: true });
      repairing.open();
      yield* batchesEnded(cake, 1);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject(merged("alpha", "beta"));
      expect(batch?.checks.at(-1)).toMatchObject({ result: "passed", commit: project.main() });
      expect(yield* cake.request("clash")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.agent.stopped).toEqual([]);
  expect(project.ran("types")).toHaveLength(2);
  expect(project.repository.read("alpha.txt")).toBe("fixed\n");
});

it("does not count as one of the two times that work joins by itself", async () => {
  const project = setupSteps();
  const { agent } = project;
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      agent.act = () =>
        Effect.gen(function* () {
          const round = agent.asked.length;
          const word = round % 2 ? "FAILING\n" : "BROKEN\n";
          yield* cake.join(`more-${round}`, { [`more-${round}.txt`]: word }, fresh);
          if (round === 1) yield* add(cake, "more-1");
          const broken = round === 1 ? "alpha.txt" : `more-${round - 1}.txt`;
          return yield* repair(cake, project, { [broken]: "typed\n" });
        });
      yield* cake.until(() => agent.asked.length === 4);
      expect((yield* cake.batches)[0]?.sessions.map((item) => item.sessionId)).toEqual([
        "alpha",
        "more-1",
        "more-2",
        "more-3",
      ]);
    }),
  );
});

it("takes work that the user had chosen for the next batch, which then runs with the rest", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(builds(project, 1));
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.start(yield* cake.reviewed("beta"), yield* cake.reviewed("gamma"));
      const { batchId } = yield* runningBatch(cake);
      const chat = cake.as(projectChatSessionId(project.root));
      expect(yield* why(chat.add(batchId, yield* cake.reviewed("beta")))).toContain(
        "The user chose it for the next batch.",
      );
      yield* add(cake, "beta");
      yield* cake.until(builds(project, 2));
      project.releaseBuild();
      yield* batchesEnded(cake, 2);
      expect((yield* cake.batches).map(({ sessions }) => sessions)).toMatchObject([
        merged("gamma"),
        merged("alpha", "beta"),
      ]);
    }),
  );
});

it("takes along what was repaired for the added work in an earlier batch", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("beta", { "beta.txt": "FAILING\n" }, fresh);
      project.holdBuild();
      project.agent.act = () => repair(cake, project, { "beta.txt": "fixed\n" });
      yield* cake.user.start(yield* cake.reviewed("beta"));
      yield* cake.until(builds(project, 1));
      yield* cake.user.stop;
      yield* batchesEnded(cake, 1);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until(builds(project, 2));
      yield* add(cake, "beta");
      yield* cake.until(builds(project, 3));
      project.releaseBuild();
      yield* batchesEnded(cake, 2);
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({
        sessions: merged("alpha", "beta"),
        carriedRepairs: [{ reason: "Fix", applied: { commit: project.main() } }],
      });
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.repository.read("beta.txt")).toBe("fixed\n");
});

it("adds nothing to a batch that stops, that ended, or after the work changed", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(builds(project, 1));
      const { batchId } = yield* runningBatch(cake);
      const workspace = yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const seen = yield* cake.reviewed("beta");
      project.commit("More of beta", { "beta.txt": "more\n" }, workspace);
      yield* cake.redeclare("beta");
      expect(yield* why(cake.user.add(batchId, seen))).toContain("“beta work”: it now declares");
      const beta = yield* cake.reviewed("beta");
      yield* cake.user.stop;
      expect(yield* why(cake.user.add(batchId, beta))).toContain("the batch was stopped");
      yield* batchesEnded(cake, 1);
      expect(yield* why(cake.user.add(batchId, beta))).toContain("not running any more");
      expect((yield* cake.batches)[0]?.sessions).toHaveLength(1);
      expect(yield* cake.request("beta")).toMatchObject({ state: "ready" });
      // The next batch is not the one that the user saw.
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until(builds(project, 2));
      expect(yield* why(cake.user.add(batchId, beta))).toContain("not running any more");
      expect(yield* queued(cake, "beta")).not.toHaveProperty("adding");
    }),
  );
});

it("lets a merge that has begun finish without the work, which waits for the next batch", async () => {
  const project = setup();
  const inspecting = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      project.moments.inspectingTarget = inspecting.wait;
      yield* cake.until((queue) => queue?.activity === "merging");
      yield* inspecting.reached;
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const { batchId } = yield* runningBatch(cake);
      const click = yield* Effect.forkChild(
        why(cake.user.add(batchId, yield* cake.reviewed("beta"))),
      );
      yield* cake.wait(0);
      delete project.moments.inspectingTarget;
      inspecting.open();
      expect(yield* Fiber.join(click)).toMatch(/Nothing was added: .*waits for the next one/);
      yield* batchesEnded(cake, 1);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(merged("alpha"));
      expect(yield* cake.request("beta")).toMatchObject({ state: "ready" });
    }),
  );
});

it("lets agents add under the rules for starting a batch", async () => {
  const project = setupSteps();
  const repairing = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () => repairing.wait.pipe(Effect.as("complete" as const));
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const { batchId } = yield* runningBatch(cake);
      const beta = yield* cake.reviewed("beta");
      const chat = cake.as(projectChatSessionId(project.root));
      expect(yield* why(cake.as("agent").add(batchId, beta))).toContain(
        "You decide about the batch that Cake gave you",
      );
      expect(yield* why(cake.as("beta").add(batchId, beta))).toContain("not the project's merge");
      yield* setEnabled(project.root, false);
      expect(yield* why(chat.add(batchId, beta))).toContain("mergeBatchStart is manual");
      expect(yield* queued(cake, "beta")).not.toHaveProperty("adding");
      yield* setEnabled(project.root, true);
      yield* chat.add(batchId, beta);
      expect(yield* queued(cake, "beta")).toMatchObject({ adding: true });
    }),
  );
});

it("tells the merge manager about work that was added to its batch", async () => {
  const project = setupSteps();
  project.manage("manager");
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const manager = cake.as("manager");
      yield* manager.start(yield* cake.reviewed("alpha"));
      yield* cake.until(builds(project, 1));
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const { batchId } = yield* runningBatch(cake);
      yield* manager.add(batchId, yield* cake.reviewed("beta"));
      yield* cake.until(builds(project, 2));
      project.releaseBuild();
      yield* batchesEnded(cake, 1);
      expect((yield* manager.inspect).lastBatch?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "beta", outcome: "merged" },
      ]);
      expect((yield* cake.batches)[0]?.sessions[1]).toMatchObject({ addedBy: "agent" });
    }),
  );
});

it("goes on with the added work after a restart of Cake", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until(builds(project, 1));
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 30 });
      yield* add(cake, "beta");
      yield* cake.until(builds(project, 2));
    }),
  );
  project.releaseBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(merged("alpha", "beta"));
      yield* cleanedUp(cake, project);
    }),
  );
  // The check that ran while Cake was closed counts.
  expect(project.ran("build")).toHaveLength(2);
  expect(project.ran("build").at(-1)).toBe(project.main());
});
