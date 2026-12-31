import { Effect } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import { isLanded, isStopped, settled, why } from "../../../helpers/merge-queue/harness";
import { cleanedUp, type Cake } from "../../../helpers/merge-queue/memory";
import { commitOnBatch, setupSteps, type StepsProject } from "../../../helpers/merge-queue/steps";

/** What was repaired in a batch that did not merge comes along with the next batch of that work. */

type Files = Readonly<Record<string, string>>;
const chat = (cake: Cake, project: StepsProject) => cake.as(projectChatSessionId(project.root));
/** Project Chat starts a batch with exactly this work. */
const startBatch = Effect.fn("startBatch")(function* (
  cake: Cake,
  project: StepsProject,
  ...names: string[]
) {
  const sessions = yield* Effect.forEach(names, cake.reviewed);
  return yield* chat(cake, project).start(...sessions);
});
/** The agent repairs these files for the work that it has. */
const repairs = (
  cake: Cake,
  project: StepsProject,
  files: Files,
  reason: string,
  sessionIds?: string[],
) =>
  Effect.gen(function* () {
    const { agent } = project;
    const told = agent.asked.at(-1) ?? "";
    const all = [...told.matchAll(/^- .*: session (\S+), commit/gm)].map(([, name = ""]) => name);
    // It can have sent some of it back.
    const names = yield* Effect.filter(all, (name) =>
      cake.request(name).pipe(Effect.map((request) => request?.readyToMerge === true)),
    );
    const { combined, commit } = commitOnBatch(project, files);
    const [batch] = yield* cake.batches;
    const checked = batch?.checks.at(-1);
    yield* cake.as(agent.asks.at(-1) ?? "").goOn({
      sessions: yield* Effect.forEach(names, cake.reviewed),
      repair: { target: project.main(), commit, reason, ...(sessionIds ? { sessionIds } : null) },
      recheck: {
        commit: checked?.commit ?? combined,
        steps: Object.values(project.steps).map((step) => ({ step, run: "all" as const })),
      },
    });
    return "complete" as const;
  });

/** A batch of this work that somebody stops after its agent handed over a repair. */
const stopRepaired = Effect.fn("stopRepaired")(function* (
  cake: Cake,
  project: StepsProject,
  names: string[],
  files: Files,
  reason = "Fix",
  needs?: string[],
) {
  project.holdBuild();
  const before = project.ran("build").length;
  project.agent.act = () => repairs(cake, project, files, reason, needs);
  yield* startBatch(cake, project, ...names);
  yield* cake.until(() => project.ran("build").length > before);
  yield* cake.user.stop;
  yield* cake.until((queue) => isStopped(queue) && !queue?.activity);
  delete project.agent.act;
  project.releaseBuild();
});
/** Only what the test starts runs. */
const join = Effect.fn("join")(function* (
  cake: Cake,
  project: StepsProject,
  work: Readonly<Record<string, Files>>,
) {
  yield* setEnabled(project.root, true);
  yield* cake.startWorker("worker");
  let minutesAgo = 9;
  for (const [name, files] of Object.entries(work))
    yield* cake.join(name, files, { minutesAgo: (minutesAgo -= 1) });
});
const ended = (cake: Cake, count: number) =>
  cake.until(() =>
    cake.batches.pipe(
      Effect.map(
        (batches) =>
          batches.length === count && batches.every((item) => item.endedAt !== undefined),
      ),
    ),
  );
const work = { alpha: { "alpha.txt": "FAILING\n" }, beta: { "beta.txt": "beta\n" } };

it.each([false, true])(
  "takes the repair of a stopped batch along with more work, and checks all of it (after a restart of Cake: %s)",
  async (restarts) => {
    const project = setupSteps();
    const next = (cake: Cake) =>
      Effect.gen(function* () {
        const ran = project.ran("types").length;
        yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, { minutesAgo: 1 });
        yield* startBatch(cake, project, "alpha", "beta", "gamma");
        yield* ended(cake, 2);
        const [batch] = yield* cake.batches;
        expect(batch?.problem).toBeUndefined();
        expect(batch?.agent).toBeUndefined();
        expect(batch).toMatchObject({
          carriedRepairs: [
            { sessionId: "agent", reason: "Fix", applied: { commit: project.main() } },
          ],
          sessions: [{ outcome: "merged" }, { outcome: "merged" }, { outcome: "merged" }],
        });
        expect(batch?.openRepair).toBeUndefined();
        for (const step of ["types", "tests", "build"] as const)
          expect(project.ran(step).at(-1)).toBe(project.main());
        expect(project.ran("types")).toHaveLength(ran + 1);
        yield* cleanedUp(cake, project);
      });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* join(cake, project, work);
        yield* stopRepaired(cake, project, ["alpha", "beta"], { "alpha.txt": "fixed\n" });
        if (!restarts) yield* next(cake);
      }),
    );
    if (restarts) await project.start(next);
    expect(project.agent.asked).toHaveLength(1);
    expect(project.subjects()).toEqual([
      "Merge queue repair: Fix",
      "Work of gamma",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
);

it("keeps the repair for the rest when a part of its work has merged, also over a batch that is stopped before its end", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { ...work, gamma: { "gamma.txt": "gamma\n" } });
      yield* stopRepaired(cake, project, ["alpha", "beta"], { "alpha.txt": "fixed\n" });
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("beta")] });
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));

      project.holdBuild();
      const builds = project.ran("build").length;
      yield* startBatch(cake, project, "alpha", "gamma");
      yield* cake.until(() => project.ran("build").length > builds);
      yield* cake.user.stop;
      yield* cake.until((queue) => !queue?.activity);
      project.releaseBuild();
      // Later work of that batch does not belong to the repair.
      expect((yield* cake.batches)[0]?.openRepair).toMatchObject({
        reason: "Fix",
        sessionIds: ["alpha"],
      });
      yield* startBatch(cake, project, "alpha");
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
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

it("takes along the repairs of several batches", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { ...work, gamma: { "gamma.txt": "BROKEN\n" } });
      yield* stopRepaired(cake, project, ["alpha"], { "alpha.txt": "fixed\n" }, "First");
      yield* stopRepaired(cake, project, ["gamma"], { "gamma.txt": "typed\n" }, "Second");
      yield* startBatch(cake, project, "alpha", "beta", "gamma");
      yield* ended(cake, 3);
    }),
  );
  expect(project.agent.asked).toHaveLength(2);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Second",
    "Merge queue repair: First",
    "Work of gamma",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
});

it("goes on without a repair that does not fit any more, and tells the agent where it is", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { ...work, clash: { "fix.txt": "mine\n" } });
      yield* stopRepaired(cake, project, ["alpha", "beta"], {
        "alpha.txt": "fixed\n",
        "fix.txt": "fix\n",
      });
      const { from = "", commit = "" } = (yield* cake.batches)[0]?.openRepair ?? {};
      project.agent.act = () => repairs(cake, project, { "alpha.txt": "fixed\n" }, "Again");
      yield* startBatch(cake, project, "alpha", "beta", "clash");
      yield* ended(cake, 2);
      expect(project.agent.asked).toHaveLength(2);
      expect(project.agent.asked[1]).toContain(`git diff ${from} ${commit}`);
      expect(project.agent.asked[1]).toContain("does not fit on what is combined now");
      expect(project.agent.asked[1]).toContain("without any repair:");
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.carriedRepairs).toMatchObject([
        { reason: "Fix", problem: expect.stringContaining("does not fit") },
      ]);
    }),
  );
  expect(project.subjects()[0]).toBe("Merge queue repair: Again");
  expect(project.repository.read("fix.txt")).toBe("mine\n");
});

it("tells the agent of a new failure which repair of an earlier batch is in the combined commit", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { ...work, gamma: { "gamma.txt": "BROKEN\n" } });
      yield* stopRepaired(cake, project, ["alpha", "beta"], { "alpha.txt": "fixed\n" });
      project.agent.act = () => repairs(cake, project, { "gamma.txt": "typed\n" }, "Second");
      yield* startBatch(cake, project, "alpha", "beta", "gamma");
      yield* ended(cake, 2);
      expect(project.agent.asked[1]).toMatch(/The combined commit has these[^]*: Fix/);
      expect(project.agent.asked[1]).toContain("with the repairs of earlier sessions:");
    }),
  );
  expect(project.subjects().slice(0, 2)).toEqual([
    "Merge queue repair: Second",
    "Merge queue repair: Fix",
  ]);
});

it.each(["is held", "went back"])(
  "leaves the repair out while other work that it was made with %s, and takes it along with the newer commit of that work",
  async (how) => {
    const project = setupSteps();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* join(cake, project, {
          alpha: { "alpha.txt": "FAILING\n" },
          beta: { "beta.txt": "BROKEN\n" },
        });
        yield* stopRepaired(cake, project, ["alpha", "beta"], {
          "alpha.txt": "fixed\n",
          "beta.txt": "typed\n",
        });
        if (how === "is held") yield* cake.user.hold(["alpha"], true, "Not yet");
        else yield* cake.user.sendBack("Look again.", yield* cake.reviewed("alpha"));
        yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, { minutesAgo: 1 });
        project.agent.act = () =>
          Effect.gen(function* () {
            yield* cake.as("agent-2").giveUp("Look at the earlier repair.");
            return "complete" as const;
          });
        yield* startBatch(cake, project, "beta", "gamma");
        yield* ended(cake, 2);
        expect(project.agent.asked.at(-1)).toMatch(
          /git diff \w+ \w+, of session agent: Fix\n.*not in this batch: “alpha work”/,
        );
        delete project.agent.act;

        const before = yield* cake.request("alpha");
        if (!before) throw new Error("alpha did not join");
        const { outcome: _outcome, returned: _returned, ...request } = before;
        yield* cake.storage.recordAutoMerge({
          ...request,
          id: "turn-alpha-again",
          commit: project.commit("More", { "more.txt": "more\n" }, request.workspacePath),
          state: "ready",
          readyToMerge: true,
        });
        if (how === "is held") yield* cake.user.hold(["alpha"], false);
        const asked = project.agent.asked.length;
        yield* startBatch(cake, project, "alpha", "beta", "gamma");
        yield* ended(cake, 3);
        expect((yield* cake.batches)[0]?.problem).toBeUndefined();
        expect(project.agent.asked).toHaveLength(asked);
      }),
    );
    expect(project.subjects()[0]).toBe("Merge queue repair: Fix");
    expect(project.repository.read("more.txt")).toBe("more\n");
  },
);

it("goes on with the check of a batch with an earlier repair after a restart of Cake", async () => {
  const project = setupSteps();
  let builds = 0;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, work);
      yield* stopRepaired(cake, project, ["alpha", "beta"], { "alpha.txt": "fixed\n" });
      project.holdBuild();
      builds = project.ran("build").length;
      yield* startBatch(cake, project, "alpha", "beta");
      yield* cake.until(() => project.ran("build").length > builds);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      project.releaseBuild();
      yield* cake.until(settled);
      yield* cleanedUp(cake, project);
    }),
  );
  // The result of the check from before the restart counts.
  expect(project.ran("build")).toHaveLength(builds + 1);
  expect(project.ran("build").at(-1)).toBe(project.main());
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
});

/**
 * `speech` changes something that a file of `voice` has to follow, so the tests pass only with both
 * or without both. The repair of `guide.txt` is right as long as `speech` is there.
 */
function setupSpeech() {
  const project = setupSteps();
  project.program(project.steps.tests, ({ files }) =>
    Effect.sync(() => {
      const required = files.get("speech.txt")?.includes("required") === true;
      const adapted = files.has("guide.txt");
      return required === adapted ? {} : { exit: 1, output: " FAIL  guide.test.ts > follows\n" };
    }),
  );
  return project;
}
const speech = { "speech.txt": "required\n" };
const adapted = { "guide.txt": "adapted\n" };
/** The session of returned or held work declares another commit. */
const declareAgain = Effect.fn("declareAgain")(function* (
  cake: Cake,
  project: StepsProject,
  name: string,
  files: Files,
) {
  const before = yield* cake.request(name);
  if (!before) throw new Error(`${name} did not join`);
  const { outcome: _outcome, returned: _returned, ...request } = before;
  project.repository.reset(project.main(), request.workspacePath);
  yield* cake.storage.recordAutoMerge({
    ...request,
    id: `turn-${name}-again`,
    commit: project.commit(`More of ${name}`, files, request.workspacePath),
    state: "ready",
    readyToMerge: true,
  });
});

it("leaves the repair out when the work that it needs leaves the batch with a conflict, and takes it along when that is back", async () => {
  const project = setupSpeech();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { speech, voice: { "voice.txt": "voice\n" } });
      yield* stopRepaired(cake, project, ["speech", "voice"], adapted);
      project.commit("Other speech", { "speech.txt": "other\n" });
      const ran = project.ran("types").length;
      yield* startBatch(cake, project, "speech", "voice");
      yield* ended(cake, 2);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([
        { sessionId: "speech", outcome: "returned" },
        { sessionId: "voice", outcome: "merged" },
      ]);
      expect(batch?.carriedRepairs).toMatchObject([
        { reason: "Fix", waits: true, problem: expect.stringContaining("“speech work”") },
      ]);
      expect(batch?.carriedRepairs?.[0]?.applied).toBeUndefined();
      // No check ran with the repair, and nobody had to undo it.
      expect(project.ran("types")).toHaveLength(ran + 1);
      expect(project.repository.read("guide.txt")).toBeUndefined();

      yield* declareAgain(cake, project, "speech", speech);
      yield* startBatch(cake, project, "speech");
      yield* ended(cake, 3);
      expect((yield* cake.batches)[0]?.problem).toBeUndefined();
      expect(project.ran("types")).toHaveLength(ran + 2);
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects().slice(0, 2)).toEqual(["Merge queue repair: Fix", "More of speech"]);
  expect(project.repository.read("guide.txt")).toBe("adapted\n");
});

it("lets work whose repair was left out wait for the next batch, instead of joining under a repair that was made without it", async () => {
  const project = setupSpeech();
  const { agent } = project;
  project.holdBuild();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("speech", speech);
      yield* cake.join("voice", { "voice.txt": "voice\n" });
      agent.act = () => repairs(cake, project, adapted, "First");
      yield* cake.until(() => project.ran("build").length === 1);
    }),
  );
  // Cake restarts, so its timer starts the next batch, which waiting work can join.
  project.releaseBuild();
  project.commit("Other speech", { "speech.txt": "other\n", "late.txt": "BROKEN\n" });
  await project.start((cake) =>
    Effect.gen(function* () {
      // The session gets its work back, and it is ready again before the batch has its repair.
      project.during.prompted = (sessionId) =>
        declareAgain(cake, project, sessionId, speech).pipe(Effect.orDie);
      agent.act = () =>
        Effect.gen(function* () {
          yield* cake.join("other", { "other.txt": "other\n" }, { minutesAgo: 0 });
          return yield* repairs(cake, project, { "late.txt": "typed\n" }, "Second");
        });
      yield* ended(cake, 3);
      const [last, batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([
        { sessionId: "speech", outcome: "returned" },
        { sessionId: "voice", outcome: "merged" },
        { sessionId: "other", outcome: "merged" },
      ]);
      expect(last?.problem).toBeUndefined();
      expect(last?.sessions).toMatchObject([{ sessionId: "speech", outcome: "merged" }]);
    }),
  );
  expect(agent.asked).toHaveLength(2);
  expect(agent.asked[1]).toContain("This batch goes on without these repairs");
  expect(project.subjects().slice(0, 5)).toEqual([
    "Merge queue repair: First",
    "More of speech",
    "Merge queue repair: Second",
    "Work of other",
    "Work of voice",
  ]);
});

it("keeps the repair when work leaves that it does not need", async () => {
  const project = setupSpeech();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { speech, voice: { "voice.txt": "voice\n" } });
      yield* stopRepaired(cake, project, ["speech", "voice"], adapted, "Fix", ["speech"]);
      expect((yield* cake.batches)[0]?.openRepair?.sessionIds).toEqual(["speech"]);
      project.commit("Other voice", { "voice.txt": "other\n" });
      const ran = project.ran("types").length;
      yield* startBatch(cake, project, "speech", "voice");
      yield* ended(cake, 2);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([{ outcome: "merged" }, { outcome: "returned" }]);
      expect(project.ran("types")).toHaveLength(ran + 1);
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects().slice(0, 2)).toEqual(["Merge queue repair: Fix", "Work of speech"]);
});

it("refuses a repair for work that is not in the batch", async () => {
  const project = setupSpeech();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("speech", speech);
      project.agent.act = () =>
        Effect.gen(function* () {
          expect(yield* why(repairs(cake, project, adapted, "Fix", ["stranger"]))).toContain(
            "can only name sessions that you name in sessions, not stranger",
          );
          return yield* repairs(cake, project, adapted, "Fix", ["speech"]);
        });
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()[0]).toBe("Merge queue repair: Fix");
});

/** A second agent has the batch, after the first one repaired `guide.txt` for `speech`. */
it.each([
  { needs: ["speech"], asked: 2 },
  { needs: undefined, asked: 3 },
])(
  "leaves an earlier agent's repair out of the same batch once work that it needs leaves, for $needs",
  async ({ needs, asked }) => {
    const project = setupSpeech();
    const { agent } = project;
    project.program(project.steps.build, ({ files }) =>
      Effect.succeed(files.get("voice.txt") === "voice\n" ? { exit: 1, output: "voice\n" } : {}),
    );
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("speech", speech);
        yield* cake.join("voice", { "voice.txt": "voice\n" });
        agent.act = () =>
          Effect.gen(function* () {
            if (agent.asked.length === 1)
              return yield* repairs(cake, project, adapted, "First", needs);
            if (agent.asked.length === 2 && needs)
              yield* cake
                .as(agent.asks.at(-1) ?? "")
                .correct(yield* cake.reviewed("speech"), "Look again.");
            if (agent.asked.length === 3)
              expect(agent.asked[2]).toContain("work that is not in this batch: “speech work”");
            yield* repairs(cake, project, { "voice.txt": "fixed\n" }, "Second");
            // The agent does not know that, so what it decided cannot count.
            if (agent.asked.length === 2 && !needs)
              yield* cake.user.hold(["speech"], true, "Not yet");
            return "complete" as const;
          });
        yield* ended(cake, 1);
        const [batch] = yield* cake.batches;
        expect(batch?.problem).toBeUndefined();
        expect(batch?.earlierAgents?.[0]?.repair).toBeUndefined();
        expect(batch?.sessions).toMatchObject([
          { outcome: needs ? "returned" : "left" },
          { outcome: "merged" },
        ]);
      }),
    );
    expect(agent.asked).toHaveLength(asked);
    expect(project.repository.read("guide.txt")).toBeUndefined();
  },
);

it("takes the repair back in the same batch when its work is added again, also after a restart of Cake", async () => {
  const project = setupSpeech();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* join(cake, project, { speech, voice: { "voice.txt": "voice\n" } });
      yield* stopRepaired(cake, project, ["speech", "voice"], adapted);
      project.commit("Other speech", { "speech.txt": "other\n" });
      project.holdBuild();
      const builds = project.ran("build").length;
      yield* startBatch(cake, project, "speech", "voice");
      yield* cake.until(() => project.ran("build").length > builds);
      yield* declareAgain(cake, project, "speech", speech);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      const [running] = yield* cake.batches;
      expect(running?.carriedRepairs).toMatchObject([{ waits: true }]);
      yield* cake.user.add(running?.id ?? "", yield* cake.reviewed("speech"));
      project.releaseBuild();
      yield* ended(cake, 2);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.carriedRepairs).toMatchObject([{ applied: { commit: project.main() } }]);
      expect(batch?.carriedRepairs?.[0]?.waits).toBeUndefined();
      expect(batch?.sessions).toMatchObject([{ outcome: "merged" }, { outcome: "merged" }]);
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()[0]).toBe("Merge queue repair: Fix");
});
