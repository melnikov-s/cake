import { Effect } from "effect";
import { expect, it } from "vitest";
import type { StartMergeBatchInput } from "../../../../src/contracts/worktrees/merge-manager";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import {
  type Act,
  fresh,
  gate,
  lastCheck,
  runningBatch,
  settled,
  why,
} from "../../../helpers/merge-queue/harness";
import { cleanedUp, type Cake } from "../../../helpers/merge-queue/memory";
import {
  commitOnBatch,
  runAll,
  setupSteps,
  type StepsProject,
} from "../../../helpers/merge-queue/steps";

/** Ready work that waits joins a batch that has to check again after a failure. */

type Files = Readonly<Record<string, string>>;
/** The agent that has the batch now repairs these files, for everything that it was told of. */
const repair = Effect.fn("repair")(function* (
  cake: Cake,
  project: StepsProject,
  files: Files,
  recheck: (commit: string) => StartMergeBatchInput["recheck"] = (commit) =>
    runAll(project, commit),
) {
  const { commit: checked } = yield* lastCheck(cake);
  const { combined, commit } = commitOnBatch(project, files);
  const told = project.agent.asked.at(-1) ?? "";
  const names = [...told.matchAll(/^- .*: session (\S+), commit/gm)].map(([, name = ""]) => name);
  const plan = recheck(checked);
  yield* cake.as(project.agent.asks.at(-1) ?? "").goOn({
    sessions: yield* Effect.forEach(names, cake.reviewed),
    repair: { target: project.main(), commit, reason: `Repair of ${combined}` },
    ...(plan ? { recheck: plan } : null),
  });
  return "complete" as const;
});
const isOver = (queue: { readonly stopped?: unknown } | undefined) =>
  queue === undefined || queue.stopped !== undefined;
const work = (sessionIds: ReadonlyArray<string>) =>
  sessionIds.map((sessionId) => ({ sessionId, outcome: "merged" }));

it("lets ready work join before the check after a repair, and checks and merges all of it together", async () => {
  const project = setupSteps();
  const repairing = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        repairing.wait.pipe(Effect.andThen(repair(cake, project, { "alpha.txt": "fixed\n" })));
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      // Declared before the batch's own work, and still it goes behind that.
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 90 });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      const { sessions = [] } = (yield* cake.pass) ?? {};
      expect(sessions.flatMap((item) => (item.inBatch ? [item.sessionId] : []))).toEqual(["alpha"]);
      repairing.open();
      yield* cake.until(isOver);
      const batches = yield* cake.batches;
      expect(batches).toHaveLength(1);
      expect(batches[0]?.problem).toBeUndefined();
      expect(batches[0]?.sessions).toMatchObject(work(["alpha", "beta", "gamma"]));
      expect(batches[0]?.sessions.map((item) => item.joinedAt !== undefined)).toEqual([
        false,
        true,
        true,
      ]);
      const check = yield* lastCheck(cake);
      expect(check).toMatchObject({ result: "passed", commit: project.main() });
      expect(check.sessionIds).toEqual(["alpha", "beta", "gamma"]);
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.subjects()).toEqual([
    expect.stringContaining("Merge queue repair: "),
    "Work of gamma",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
  // Nothing ran for the repair alone.
  expect(project.ran("types")).toHaveLength(2);
  expect(project.agent.asked).toHaveLength(1);
});

it.each([
  { waiting: 1, joins: false },
  { waiting: 4, joins: true },
])(
  "compares when the agent keeps a step: with $waiting waiting, they join: $joins",
  async ({ waiting, joins }) => {
    const project = setupSteps();
    const names = Array.from({ length: waiting }, (_, index) => `later-${index}`);
    // The kept step takes 6 of 8 seconds.
    // test-time: virtual — The memory harness drives this step's simulated cost with TestClock.
    project.program(project.steps.types, () => Effect.sleep("6 seconds").pipe(Effect.as({})));
    // test-time: virtual — The remaining two seconds run on the same TestClock.
    project.program(project.steps.build, () => Effect.sleep("2 seconds").pipe(Effect.as({})));
    await project.start((cake) =>
      Effect.gen(function* () {
        // From here Cake knows how long the steps take.
        yield* cake.join("first", { "first.txt": "first\n" });
        yield* cake.until(settled);
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        project.agent.act = () =>
          Effect.gen(function* () {
            for (const name of names) yield* cake.join(name, { [`${name}.txt`]: "later\n" }, fresh);
            return yield* repair(cake, project, { "alpha.txt": "fixed\n" }, (commit) => ({
              commit,
              steps: [
                { step: project.steps.types, run: "keep", reason: "Only a text changed" },
                { step: project.steps.tests, run: "all" },
                { step: project.steps.build, run: "all" },
              ],
            }));
          });
        yield* cake.until(isOver);
        const batches = (yield* cake.batches).toReversed().slice(1);
        expect(batches.map((batch) => batch.sessions.map((item) => item.sessionId))).toEqual(
          joins ? [["alpha", ...names]] : [["alpha"], names],
        );
        const [batch] = batches;
        expect(batch?.problem).toBeUndefined();
        // What the agent kept counts only for the batch that it looked at.
        expect(batch?.checks.at(-1)?.decisions?.length).toBe(joins ? undefined : 1);
        expect(batch?.checks.at(-1)?.steps).toHaveLength(joins ? 3 : 2);
      }),
    );
  },
);

it("never stops a running check for new work, and lets work join a batch at most twice", async () => {
  const project = setupSteps();
  const { agent } = project;
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      agent.act = () =>
        Effect.gen(function* () {
          const round = agent.asked.length;
          // What joins fails too, each time in another step, so the batch checks again.
          const word = round % 2 ? "FAILING\n" : "BROKEN\n";
          yield* cake.join(`joined-${round}`, { [`joined-${round}.txt`]: word }, fresh);
          const broken = round === 1 ? "alpha.txt" : `joined-${round - 1}.txt`;
          return yield* repair(cake, project, { [broken]: "typed\n" });
        });
      yield* cake.until(() => project.ran("build").length === 1);
      const { commit } = yield* lastCheck(cake);
      expect(agent.asked).toHaveLength(3);
      expect(agent.asked[1]).toContain("joined the batch before this check: joined-1.");
      expect(agent.asked[2]).toContain("joined the batch before this check: joined-2.");
      yield* cake.join("late", { "late.txt": "late\n" }, fresh);
      yield* cake.wait(5_000);
      yield* cake.pass;
      expect(yield* lastCheck(cake)).toMatchObject({ commit });
      expect((yield* cake.batches)[0]?.sessions.map((item) => item.sessionId)).toEqual([
        "alpha",
        "joined-1",
        "joined-2",
      ]);
      delete agent.act;
      project.releaseBuild();
      yield* cake.until(isOver);
      const [next, batch] = yield* cake.batches;
      expect(batch?.sessions).toMatchObject(work(["alpha", "joined-1", "joined-2"]));
      expect(next?.sessions.map((item) => item.sessionId)).toEqual(["joined-3", "late"]);
    }),
  );
});

it.each<{ what: string; files: Files }>([
  { what: "the batch", files: { "beta.txt": "from later\n" } },
  { what: "its repair", files: { "fix.txt": "from later\n" } },
])("leaves out work that conflicts with $what, and the rest goes on", async ({ files }) => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      project.agent.act = () =>
        Effect.gen(function* () {
          // Declared before the batch began, and still it is the one that has to wait.
          yield* cake.join("clash", files, { minutesAgo: 90 });
          yield* cake.join("fits", { "fits.txt": "fits\n" }, fresh);
          return yield* repair(cake, project, { "alpha.txt": "fixed\n", "fix.txt": "fix\n" });
        });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map((batches) => batches.at(-1)?.endedAt !== undefined)),
      );
      const batch = (yield* cake.batches).at(-1);
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject(work(["alpha", "beta", "fits"]));
      expect(project.agent.asked).toHaveLength(1);
      expect(project.ran("types")).toHaveLength(2);
      // The next batch finds the conflict with main and gives it back.
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "clash", outcome: "returned" },
      ]);
    }),
  );
  expect(project.repository.read("alpha.txt")).toBe("fixed\n");
  expect(project.repository.read("fix.txt")).toBe("fix\n");
});

it.each<{
  what: string;
  before?: (cake: Cake) => Act;
  chosen?: true;
}>([
  { what: "somebody holds it", before: (cake) => cake.user.hold(["later"], true, "Not yet") },
  {
    what: "the user chose it for the next batch",
    before: (cake) => cake.reviewed("later").pipe(Effect.flatMap((item) => cake.user.start(item))),
  },
  { what: "the user chose what is in the batch", chosen: true },
])("keeps ready work out of a repaired batch when $what", async ({ before, chosen }) => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" }, chosen ? fresh : {});
      if (chosen) yield* cake.user.start(yield* cake.reviewed("alpha"));
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* cake.join("later", { "later.txt": "later\n" }, fresh);
          if (before) yield* before(cake);
          yield* cake.join("other", { "other.txt": "other\n" }, fresh);
          return yield* repair(cake, project, { "alpha.txt": "fixed\n" });
        });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map((batches) => batches.at(-1)?.endedAt !== undefined)),
      );
      expect((yield* cake.batches).at(-1)?.sessions).toMatchObject(
        work(chosen ? ["alpha"] : ["alpha", "other"]),
      );
    }),
  );
});

it("keeps ready work out when the user starts batches from now on, and while its session works", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length === 1) {
            project.busy.add(yield* cake.join("busy", { "busy.txt": "busy\n" }, fresh));
            return yield* repair(cake, project, { "alpha.txt": "BROKEN\n" });
          }
          project.busy.clear();
          yield* setEnabled(project.root, false);
          return yield* repair(cake, project, { "alpha.txt": "fixed\n" });
        });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map((batches) => batches[0]?.endedAt !== undefined)),
      );
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(work(["alpha"]));
      expect(project.agent.asked).toHaveLength(2);
      expect(yield* cake.request("busy")).toMatchObject({ state: "ready" });
    }),
  );
});

it("adds nothing to the batch of a merge manager", async () => {
  const project = setupSteps();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      const manager = cake.as("manager");
      const alpha = yield* cake.reviewed("alpha");
      yield* manager.start(alpha);
      yield* cake.until((queue) => queue?.stopped !== undefined);
      yield* cake.join("later", { "later.txt": "later\n" });
      const patch = "--- a/alpha.txt\n+++ b/alpha.txt\n@@ -1 +1 @@\n-BROKEN\n+typed\n";
      yield* manager.repair(project.main(), patch, alpha);
      yield* cake.until(() =>
        cake.batches.pipe(
          Effect.map((batches) => batches.length === 2 && batches[0]?.endedAt !== undefined),
        ),
      );
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(work(["alpha"]));
      expect(yield* cake.request("later")).toMatchObject({ state: "ready" });
    }),
  );
});

it("goes on without asking the agent again when work that joined leaves", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        cake
          .join("later", { "later.txt": "later\n" }, fresh)
          .pipe(Effect.andThen(repair(cake, project, { "alpha.txt": "fixed\n" })));
      yield* cake.until(() => project.ran("build").length === 1);
      yield* cake.user.hold(["later"], true, "Not yet");
      yield* cake.until(() => project.ran("build").length === 2);
      project.releaseBuild();
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map((batches) => batches[0]?.endedAt !== undefined)),
      );
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "later", outcome: "left", reason: "On hold: Not yet" },
      ]);
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual([
    expect.stringContaining("Merge queue repair: "),
    "Work of alpha",
    "Base",
  ]);
});

it("stops work that joined together with its batch, so that no timer starts it again", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length > 1) {
            yield* cake.as("agent-2").giveUp("Nobody knows why.");
            return "complete" as const;
          }
          yield* cake.join("later", { "later.txt": "FAILING\n" });
          return yield* repair(cake, project, { "alpha.txt": "typed\n" });
        });
      yield* cake.until((queue) => queue?.stopped !== undefined);
      yield* cake.wait(5_000);
      expect(yield* cake.pass).toMatchObject({
        stopped: "problem",
        sessions: [{ sessionId: "alpha" }, { sessionId: "later" }],
      });
      expect(yield* cake.batches).toHaveLength(1);
      expect([...(yield* cake.stuck)].sort()).toEqual(["alpha", "later"]);
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
});

it("checks everything again after a restart of Cake, also what had joined, and merges it once", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        cake
          .join("later", { "later.txt": "later\n" }, fresh)
          .pipe(Effect.andThen(repair(cake, project, { "alpha.txt": "fixed\n" })));
      yield* cake.until(() => project.ran("build").length === 1);
      expect((yield* cake.batches)[0]?.sessions).toHaveLength(2);
    }),
  );
  const [check] = project.savedChecks();
  expect(check?.members).toHaveLength(2);
  project.releaseBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      project.agent.act = () => repair(cake, project, { "alpha.txt": "fixed\n" });
      yield* cake.until(isOver);
      const [batch, interrupted] = yield* cake.batches;
      expect(interrupted?.problem?.summary).toBe("Interrupted");
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject(work(["alpha", "later"]));
      expect(batch?.sessions.some((item) => item.joinedAt !== undefined)).toBe(false);
      yield* cleanedUp(cake, project);
    }),
  );
  expect(project.subjects()).toEqual([
    expect.stringContaining("Merge queue repair: "),
    "Work of later",
    "Work of alpha",
    "Base",
  ]);
});

it("does not merge work now that joined unless the user has seen that", async () => {
  const project = setupSteps();
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        cake
          .join("later", { "later.txt": "later\n" }, fresh)
          .pipe(Effect.andThen(repair(cake, project, { "alpha.txt": "fixed\n" })));
      yield* cake.until(() => project.ran("build").length === 1);
      const batch = yield* runningBatch(cake);
      expect(yield* why(cake.user.mergeNow(batch))).toContain(
        "waiting work has joined this batch after a repair, and would merge too: “later work”",
      );
      expect((yield* cake.pass)?.activity).toBe("checking");
      yield* cake.user.mergeNow({ ...batch, joinedSessionIds: ["later"] });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject(work(["alpha", "later"]));
    }),
  );
});
