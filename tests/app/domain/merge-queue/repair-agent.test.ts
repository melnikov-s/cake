import { Effect, Stream } from "effect";
import { expect, it } from "vitest";
import type { StartMergeBatchInput } from "../../../../src/contracts/worktrees/merge-manager";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import type { TurnOutcome } from "../../../../src/services/worktrees/WorktreeLandingAgent";
import {
  fresh,
  gate,
  isStopped,
  lastCheck,
  settled,
  why,
} from "../../../helpers/merge-queue/harness";
import {
  commitOnBatch,
  fixTests,
  runAll,
  setupSteps,
  wayOut,
} from "../../../helpers/merge-queue/steps";

/** What Cake does with a failed check: the failed tests again, then an agent that decides. */

it.each(["timer", "manager"])(
  "runs only the failed tests again, and merges the batch of the %s when they pass",
  async (by) => {
    const project = setupSteps();
    project.failTests(1);
    if (by === "manager") project.manage("manager");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        if (by === "manager")
          yield* cake
            .as("manager")
            .start(yield* cake.reviewed("alpha"), yield* cake.reviewed("beta"));
        yield* cake.until(settled);
        const [batch] = yield* cake.batches;
        expect(batch).toMatchObject({
          unreliable: ["a.test.ts > adds"],
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
        expect(batch?.problem).toBeUndefined();
        expect(
          batch?.checks.map(({ retry, result, steps }) => [retry, result, steps?.length]),
        ).toEqual([
          [undefined, "exit", 3],
          [true, "passed", 1],
          [undefined, "passed", 1],
        ]);
      }),
    );
    const main = project.main();
    expect(project.ran("types")).toEqual([main]);
    expect(project.ran("tests")).toEqual([main, `${main} again`]);
    expect(project.ran("build")).toEqual([main]);
    expect(project.agent.asked).toEqual([]);
  },
);

it("gives the batch to an agent when the failed tests fail again, and runs nothing on main or a part", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      const { commit, id, ...check } = yield* lastCheck(cake);
      expect(project.ran("types")).toEqual([commit]);
      expect(project.ran("tests")).toEqual([commit, `${commit} again`]);
      expect(project.ran("build")).toEqual([]);
      expect(project.agent.asked).toHaveLength(1);
      const alpha = yield* cake.reviewed("alpha");
      for (const part of [
        project.steps.tests,
        "a.test.ts > adds",
        check.steps?.[0]?.logPath ?? "no log",
        project.main(),
        commit,
        "alpha work",
        alpha.commit,
        work,
        "beta work",
        "alpha.txt",
        `passed: ${project.steps.types}`,
        `failed: ${project.steps.tests}`,
        `not run: ${project.steps.build}`,
        "context about 120k tokens, prompt cache probably warm for 40 more min, can be tool-pruned",
      ])
        expect(project.agent.asked[0]).toContain(part);
      expect(queue).toMatchObject({
        stopped: "problem",
        problem: { summary: "The agent did not decide", checkId: id, merged: [] },
      });
      expect(queue?.problem?.failure).toContain("a.test.ts > adds");
      expect(queue?.problem?.failure).toContain("and they failed again after");
      expect((yield* cake.batches)[0]).toMatchObject({
        agent: { sessionId: "agent", worktreePath: project.agent.worktree },
      });
      expect(yield* cake.notices).toHaveLength(1);
      for (const sessionId of ["alpha", "beta"])
        expect(yield* cake.request(sessionId)).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
});

it("merges the agent's fix after only the failed and the affected parts ran again", async () => {
  const project = setupSteps();
  let combined = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      // Only the user starts batches here. His start covers the fix.
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.join("later", { "later.txt": "later\n" }, { minutesAgo: 40 });
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      const repairing = gate();
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* repairing.wait;
          combined = (yield* lastCheck(cake)).commit;
          const commit = fixTests(project, combined);
          yield* cake.as("agent").goOn({
            sessions,
            repair: { target: project.main(), commit, reason: "Use a word that passes" },
            recheck: project.recheck(combined),
          });
          return "complete" as const;
        });
      yield* cake.user.start(...sessions);
      const queue = yield* cake.until((item) => item?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.pass;
      expect(queue?.problem).toBeUndefined();
      expect((yield* cake.pass)?.agentSessionId).toBe("agent");
      expect((yield* cake.work)?.workers).toMatchObject([
        {
          sessionId: "agent",
          role: "repair-batch",
          task: "Repairing the merge check: 1 failing test",
        },
      ]);
      repairing.open();
      yield* cake.until((item) => item?.activity === undefined);
      const [batch] = yield* cake.batches;
      const main = project.main();
      expect(batch).toMatchObject({
        startedBy: "user",
        repair: { managerSessionId: "agent", reason: "Use a word that passes", commit: main },
        sessions: [{ outcome: "merged" }, { outcome: "merged" }],
      });
      expect(batch?.checks.at(-1)).toMatchObject({
        commit: main,
        result: "passed",
        decisions: [
          { step: project.steps.types, from: combined, reason: "Only a text file changed" },
          { step: project.steps.tests, from: combined, command: project.failing },
        ],
      });
      expect(yield* cake.request("later")).toMatchObject({ state: "ready" });
      // Its work is done, so its session closes.
      yield* cake.until(() =>
        Effect.sync(() => !project.repository.exists(project.agent.worktree)),
      );
    }),
  );
  expect(project.ran("types")).toEqual([combined]);
  expect(project.ran("tests")).toEqual([combined, `${combined} again`]);
  expect(project.partRuns()).toBe(1);
  expect(project.ran("build")).toEqual([project.main()]);
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Use a word that passes",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
  expect(project.repository.read("alpha.txt")).toBe("fixed\n");
});

it("goes on without the work that the agent rejects, and no later batch takes that along", async () => {
  const project = setupSteps();
  let branch = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const alpha = yield* cake.reviewed("alpha");
      project.agent.act = () =>
        Effect.gen(function* () {
          const agent = cake.as("agent");
          const { commit } = yield* lastCheck(cake);
          const rest = {
            sessions: [yield* cake.reviewed("beta")],
            recheck: project.recheck(commit),
          };
          expect(yield* why(agent.goOn(rest))).toContain("these are still in the batch: alpha");
          yield* agent.reject(alpha, "Its test never passes.");
          expect(yield* why(agent.reject(alpha, "Again."))).toContain("it is not in the queue");
          yield* agent.goOn(rest);
          return "complete" as const;
        });
      yield* cake.until(settled);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "left", reason: "Rejected: Its test never passes." },
        { sessionId: "beta", outcome: "merged" },
      ]);
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "failed",
        readyToMerge: false,
        message: expect.stringContaining("rejected this work: Its test never passes."),
        outcome: { merged: false },
      });
      expect(yield* cake.landing("alpha")).toBe("failed");
      // Nothing of it is touched.
      branch = project.head(work);
      expect(branch).toBe(alpha.commit);

      yield* cake.join("later", { "later.txt": "later\n" });
      yield* cake.startNow;
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([{ sessionId: "later" }]);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("after", { "after.txt": "after\n" });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([{ sessionId: "after" }]);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "failed" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of after", "Work of later", "Work of beta", "Base"]);
});

it("waits for a session of the batch that is briefly busy, and ends when the agent rejects all work", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const alpha = yield* cake.reviewed("alpha");
      project.agent.act = () =>
        Effect.gen(function* () {
          // As while the agent prunes it.
          project.busy.add(work);
          yield* project.busyObserved;
          project.busy.delete(work);
          yield* cake.as("agent").reject(alpha, "It has to be split.");
          return "complete" as const;
        });
      yield* cake.until(settled);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([{ reason: "Rejected: It has to be split." }]);
      expect(batch?.checks).toHaveLength(2);
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
});

it("tells the user and agents what the agent waits for, and when nothing would wake it", async () => {
  const project = setupSteps();
  const command = "vitest a.test.ts";
  const running = gate();
  const deciding = gate();
  project.program(command, () => running.wait.pipe(Effect.as({ output: "on main\n" })));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      let run = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length === 1)
            run = (yield* cake.as("agent").diagnose(command)).batchId;
          else {
            project.busy.add(project.agent.worktree);
            yield* deciding.wait;
            yield* cake.as("agent").giveUp("Main is broken");
          }
          return "complete" as const;
        });
      const read = cake.as(projectChatSessionId(project.root)).inspect;
      const worker = read.pipe(
        Effect.map(({ work }) => work?.workers[0]),
        Effect.provideContext(yield* Effect.context<Effect.Services<typeof read>>()),
      );

      yield* cake.until(() => worker.pipe(Effect.map((item) => item?.run !== undefined)));
      const waiting = yield* worker;
      expect(waiting).toMatchObject({
        sessionId: "agent",
        role: "repair-batch",
        run: {
          id: run,
          command,
          targetBranch: "main",
          sessionIds: [],
          repeats: "failed-tests",
          startedAt: expect.any(Number),
        },
      });
      // However long it runs, the agent is not stuck.
      yield* cake.wait(10 * 60_000);
      yield* cake.pass;
      expect(yield* worker).toEqual(waiting);

      running.open();
      yield* cake.until(() => Effect.sync(() => project.agent.asked.length === 2));
      yield* cake.wait(10_000);
      yield* cake.pass;
      const working = yield* worker;
      expect(working).toMatchObject({ sessionId: "agent" });
      expect(working).not.toHaveProperty("run");
      expect(working).not.toHaveProperty("idleSince");

      // Its session does nothing any more, and Cake never heard how the turn ended.
      project.busy.clear();
      yield* cake.until(() => worker.pipe(Effect.map((item) => item?.idleSince !== undefined)));
      const idle = yield* worker;
      yield* cake.wait(60_000);
      yield* cake.pass;
      expect(yield* worker).toEqual(idle);

      project.busy.add(project.agent.worktree);
      yield* cake.until(() => worker.pipe(Effect.map((item) => item?.idleSince === undefined)));
      deciding.open();
      yield* cake.until((queue) => queue?.stopped !== undefined);
    }),
  );
});

it("lets the agent look at main and send work back before the rest goes on", async () => {
  const project = setupSteps();
  const correcting = gate();
  project.during.prompted = () => correcting.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const agent = cake.as("agent");
      let failed = "";
      project.program("is-only-main", ({ files }) =>
        Effect.succeed(files.has("alpha.txt") ? { exit: 1 } : { output: "only main\n" }),
      );
      project.program("show-alpha", ({ files }) =>
        Effect.succeed({ output: files.get("alpha.txt") ?? "" }),
      );
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length === 1) {
            failed = (yield* lastCheck(cake)).commit;
            yield* agent.diagnose("is-only-main");
            expect(yield* why(agent.diagnose("true"))).toContain("carries out your last decision");
          } else if (project.agent.asked.length === 2)
            yield* agent.diagnose("show-alpha", yield* cake.reviewed("alpha"));
          else {
            yield* agent.correct(yield* cake.reviewed("alpha"), "Use another word.");
            yield* agent.goOn({
              sessions: [yield* cake.reviewed("beta")],
              recheck: {
                commit: failed,
                steps: Object.values(project.steps).map((step) => ({ step, run: "all" as const })),
              },
            });
          }
          return "complete" as const;
        });
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.returned !== undefined)),
      );
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toContainEqual(
        expect.objectContaining({ sessionId: "alpha", role: "rework", task: "Use another word." }),
      );
      correcting.open();
      yield* cake.until(settled);
      expect(project.agent.asked[1]).toMatch(/Passed\.[^]*\nonly main\n/);
      expect(project.agent.asked[2]).toContain("BROKEN");
      expect((yield* cake.batches)[0]).toMatchObject({
        checks: [{ result: "exit" }, { result: "passed" }],
        sessions: [{ outcome: "returned", reason: "Use another word." }, { outcome: "merged" }],
      });
    }),
  );
  // A failure without named tests goes to the agent at once.
  expect(project.ran("types")).toHaveLength(2);
  expect(project.prompts).toMatchObject([
    { sessionId: "alpha", text: expect.stringContaining("Use another word.") },
  ]);
  expect(project.subjects()).toEqual(["Work of beta", "Base"]);
});

it.each<{
  how: string;
  outcome?: TurnOutcome;
  /** What happens after a decision that would merge the batch, while its check runs. */
  later?: "turn" | "closed" | "user";
  gives?: string;
  refuses?: true;
  summary: string;
  /** What the user reads about it. */
  says: string;
}>([
  {
    how: "fails",
    outcome: "failed",
    summary: "The agent failed",
    says: "Its turn ended with an error",
  },
  {
    how: "is stopped",
    outcome: "aborted",
    summary: "The agent was stopped",
    says: "Somebody stopped it",
  },
  {
    how: "ends in a way that Cake cannot tell",
    summary: "The agent failed",
    says: "Cake cannot tell how its turn ended",
  },
  {
    how: "gives up",
    gives: "Main is broken.",
    summary: "The agent stopped the batch",
    says: "It gave up, for this reason:\nMain is broken.",
  },
  {
    how: "cannot start",
    refuses: true,
    summary: "No agent could start",
    says: "Cake could not start one",
  },
  {
    how: "fails after its decision",
    outcome: "failed",
    later: "turn",
    summary: "The agent failed",
    says: "Its turn ended with an error",
  },
  {
    how: "is stopped after its decision",
    outcome: "aborted",
    later: "turn",
    summary: "The agent was stopped",
    says: "Somebody stopped it",
  },
  {
    how: "is closed after its decision",
    later: "closed",
    summary: "The agent is gone",
    says: "It cannot go on: it is resolved",
  },
  {
    how: "decided and the user stops the batch",
    later: "user",
    summary: "Stopped",
    says: "Its check had failed before, and an agent had taken over",
  },
])(
  "merges nothing when the agent $how",
  async ({ outcome, later, gives, refuses, summary, says }) => {
    const project = setupSteps();
    if (refuses) project.agent.refuses = refuses;
    project.holdBuild();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        const ending = gate();
        project.agent.act = () =>
          Effect.gen(function* () {
            if (gives) {
              expect(yield* why(cake.as("agent").giveUp())).toContain("give the reason");
              yield* cake.as("agent").giveUp(gives);
              return "complete" as const;
            }
            if (later) {
              yield* cake.as("agent").goOn({
                sessions: [yield* cake.reviewed("alpha")],
                ...(yield* wayOut(cake, project)),
              });
              if (later === "closed") return "complete" as const;
              yield* ending.wait;
            }
            return outcome;
          });
        if (later) {
          yield* cake.until(() => project.ran("build").length === 1);
          if (later === "closed") project.closed.set("agent", "resolved");
          if (later === "user") yield* cake.user.stop;
          if (later === "turn") {
            // The check passes first. It still waits for the turn that decided.
            project.releaseBuild();
            yield* cake.until(() =>
              Effect.map(cake.batches, ([batch]) => batch?.checks.at(-1)?.result === "passed"),
            );
            yield* cake.pass;
            ending.open();
          }
        }
        const queue = yield* cake.until((item) => item?.stopped !== undefined);
        expect(queue).toMatchObject({
          stopped: later === "user" ? "user" : "problem",
          problem: { summary, merged: [] },
        });
        // Why there is no decision, and what had failed.
        expect(queue?.problem?.detail).toContain(says);
        expect(queue?.problem?.failure).toContain("a.test.ts > adds");
        if (later === "user") expect(project.agent.stopped).toEqual(["agent"]);
        else {
          const [notice, ...others] = yield* cake.notices;
          expect(others).toEqual([]);
          expect(notice?.autoMergeOutcome?.message).toContain(says);
        }
        expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
        if (refuses) {
          expect((yield* cake.batches)[0]?.agent).toBeUndefined();
          expect(project.closed.get("agent")).toBe("resolved");
        } else expect(yield* why(cake.as("agent").diagnose("true"))).toContain("has ended");
      }),
    );
    expect(project.subjects()).toEqual(["Base"]);
  },
);

it.each(["merges", "fails", "is stopped by the user", "is cut off by a restart"])(
  "keeps the agent's session open while its fix is checked, and closes it when the batch %s",
  async (end) => {
    const project = setupSteps();
    const { agent, closed, busy } = project;
    project.holdBuild();
    const isClosed = () => Effect.sync(() => closed.get("agent") === "resolved");
    await project.start((cake) =>
      Effect.gen(function* () {
        // So nothing starts again by itself.
        yield* setEnabled(project.root, false);
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        const alpha = yield* cake.reviewed("alpha");
        agent.act = () =>
          Effect.gen(function* () {
            const decision = yield* wayOut(cake, project);
            yield* cake.as("agent").goOn({ sessions: [alpha], ...decision });
            return "complete" as const;
          });
        yield* cake.user.start(alpha);
        yield* cake.until(() => project.ran("build").length === 1);
        for (let look = 0; look < 5; look += 1) {
          yield* cake.pass;
          yield* cake.wait(50);
        }
        expect(closed.has("agent")).toBe(false);
        expect(project.repository.exists(agent.worktree)).toBe(true);
        if (end === "is cut off by a restart") return;

        if (end === "is stopped by the user") {
          // Its last turn takes a moment to end.
          busy.add(agent.worktree);
          yield* cake.user.stop;
          yield* cake.until(isStopped);
          yield* cake.pass;
          expect(closed.has("agent")).toBe(false);
          busy.delete(agent.worktree);
        } else if (end === "fails") {
          project.repository.write(agent.worktree, { "notes.txt": "not committed\n" });
          agent.act = () => Effect.succeed("failed" as const);
          project.commit("Moved", { "shared.txt": "moved\n" });
        }
        project.releaseBuild();
        yield* cake.until(isClosed);
        const [batch] = yield* cake.batches;
        expect(batch?.problem?.summary).toBe(
          { fails: "The agent failed", "is stopped by the user": "Stopped" }[end],
        );
        if (end !== "fails") return;
        // The session can close before the stop is told.
        yield* cake.until(() => Effect.map(cake.notices, ({ length }) => length > 0));
        const [notice] = yield* cake.notices;
        expect(notice?.autoMergeOutcome).toMatchObject({
          agentSessionId: "agent",
          message: expect.not.stringContaining("session agent"),
          instructions: expect.stringContaining("Cake gave this batch to session agent."),
        });
      }),
    );
    project.releaseBuild();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(isClosed);
        yield* cake.until(() =>
          Effect.map(cake.batches, ([batch]) => batch?.agent?.closed === true),
        );
        const [batch, ...others] = yield* cake.batches;
        expect(others).toEqual([]);
        expect(batch?.agent).toMatchObject({ sessionId: "agent", closed: true });
        if (end === "is cut off by a restart") expect(batch?.problem?.summary).toBe("Interrupted");
        if (end !== "merges")
          expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
        // Whoever opens it again wants it open.
        closed.delete("agent");
        for (let look = 0; look < 3; look += 1) {
          yield* cake.pass;
          yield* cake.wait(50);
        }
        expect(closed.has("agent")).toBe(false);
      }),
    );
    expect(project.repository.exists(agent.worktree)).toBe(end === "fails");
    if (end === "fails") expect(project.status(agent.worktree)).toEqual(["notes.txt"]);
    expect(project.repository.allSubjects()).toContain("Fix the tests");
  },
);

it("keeps no result that is for another commit, or that nobody has", async () => {
  const project = setupSteps();
  const { types, tests, build } = project.steps;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const agent = cake.as("agent");
      let first = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          const sessions = [yield* cake.reviewed("alpha")];
          const { commit } = yield* lastCheck(cake);
          const target = project.main();
          const all = [types, tests, build].map((step) => ({ step, run: "all" as const }));
          const keep = (step: string) => ({ step, run: "keep" as const, reason: "Trust me" });
          const refusal = (recheck: StartMergeBatchInput["recheck"]) =>
            why(agent.goOn({ sessions, ...(recheck ? { recheck } : null) }));
          if (project.agent.asked.length === 1) {
            first = commit;
            expect(yield* refusal(undefined)).toContain("recheck is missing");
            expect(yield* refusal({ commit: target, steps: all })).toContain("has to be a commit");
            expect(yield* refusal({ commit, steps: all.slice(1) })).toContain("missing in recheck");
            expect(yield* refusal({ commit, steps: [all[0]!, keep(tests), all[2]!] })).toContain(
              "only a step that passed",
            );
            expect(yield* refusal({ commit, steps: [all[0]!, all[1]!, keep(build)] })).toContain(
              "only a step that passed",
            );
            expect(
              yield* refusal({
                commit,
                steps: [all[0]!, all[1]!, { ...keep(build), run: "part", command: "true" }],
              }),
            ).toContain("never ran");
            expect(
              yield* refusal({ commit, steps: [{ step: types, run: "keep" }, ...all.slice(1)] }),
            ).toContain("say why");
            expect(yield* refusal({ commit, steps: [...all, keep("true")] })).toContain(
              "not a step",
            );
            const repair = { target, commit: fixTests(project, commit, "still FAILING\n") };
            yield* agent.goOn({
              sessions,
              repair: { ...repair, reason: "First try" },
              recheck: project.recheck(commit),
            });
          } else {
            expect(commit).not.toBe(first);
            // It only counted there because of the last decision.
            expect(project.agent.asked[1]).toContain(`decided: ${types}`);
            expect(yield* refusal({ commit, steps: [keep(types), ...all.slice(1)] })).toContain(
              "only a step that passed",
            );
            yield* agent.goOn({
              sessions,
              repair: { target, commit: fixTests(project, first), reason: "Second try" },
              recheck: project.recheck(first),
            });
          }
          return "complete" as const;
        });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.repair).toMatchObject({ reason: "Second try" });
      expect(project.ran("types")).toEqual([first]);
      expect(project.ran("build")).toEqual([project.main()]);
    }),
  );
  expect(project.agent.asked).toHaveLength(2);
});

it.each([
  { moves: false, title: "" },
  { moves: true, title: ", also when main moves after the second one" },
])("gives a new failure to a new session, and merges both repairs$title", async ({ moves }) => {
  const project = setupSteps();
  const { agent } = project;
  const late = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      const repair = (files: Record<string, string>, reason: string) =>
        Effect.gen(function* () {
          const { combined, commit } = commitOnBatch(project, files);
          const checked = (yield* cake.batches)[0]?.checks.some(
            (check) => check.commit === combined,
          );
          yield* cake.as(agent.asks.at(-1) ?? "").goOn({
            sessions,
            repair: { target: project.main(), commit, reason },
            ...(checked ? { recheck: runAll(project, combined) } : null),
          });
        });
      const refusals: string[] = [];
      let closedDuringBatch = false;
      agent.act = () =>
        Effect.gen(function* () {
          if (agent.asked.length === 1) {
            yield* repair({ "beta.txt": "typed\n" }, "Use a known word");
            // Its turn is still open when the next check fails.
            yield* late.wait;
            return "failed" as const;
          }
          if (agent.asked.length === 2) {
            const first = cake.as("agent");
            const alpha = sessions[0]!;
            for (const call of [
              first.giveUp("I do not like it."),
              first.reject(alpha, "It fails."),
              first.correct(alpha, "Change it."),
              first.diagnose("true"),
              first.goOn({ sessions }),
            ])
              refusals.push(yield* why(call));
            late.open();
            // The queue goes on with its passes while the new session works.
            yield* cake.batchChanges.pipe(
              Stream.filter(
                ({ batches: [batch] }) =>
                  batch?.endedAt === undefined && batch?.earlierAgents?.[0]?.closed === true,
              ),
              Stream.runHead,
            );
            closedDuringBatch = true;
            expect(project.closed.get("agent")).toBe("resolved");
            expect(project.closed.has("agent-2")).toBe(false);
          }
          yield* repair({ "alpha.txt": "fixed\n" }, "Use a word that passes");
          if (moves && agent.asked.length === 2) {
            project.commit("Moved", { "shared.txt": "moved\n" });
          }
          return "complete" as const;
        });
      yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
      expect(agent.asks).toEqual(["agent", "agent-2", ...(moves ? ["agent-2"] : [])]);
      expect(refusals).toHaveLength(5);
      for (const refusal of refusals) expect(refusal).toContain("gave the batch to a new session");
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch).toMatchObject({
        earlierAgents: [
          {
            sessionId: "agent",
            failure: expect.stringMatching(/ fails$/),
            repair: {
              reason: "Use a known word",
              commit: project.repository.parentOf(project.main()),
            },
          },
        ],
        agent: { sessionId: "agent-2", failure: "1 failing test" },
        repair: { reason: "Use a word that passes", commit: project.main() },
        sessions: [{ outcome: "merged" }, { outcome: "merged" }],
      });
      for (const part of [
        "a.test.ts > adds",
        "Session agent got:",
        "Use a known word",
        "with the repairs of earlier sessions:",
        "run all tests again",
      ])
        expect(agent.asked[1]).toContain(part);
      expect(agent.stopped).toEqual(["agent"]);
      expect(closedDuringBatch).toBe(true);
      yield* cake.until(() =>
        Effect.sync(() =>
          [...agent.worktrees.values()].every((path) => !project.repository.exists(path)),
        ),
      );
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Use a word that passes",
    "Merge queue repair: Use a known word",
    "Work of beta",
    "Work of alpha",
    ...(moves ? ["Moved"] : []),
    "Base",
  ]);
  expect(project.repository.read("alpha.txt")).toBe("fixed\n");
  expect(project.repository.read("beta.txt")).toBe("typed\n");
  // What merged passed every step.
  for (const step of ["types", "tests", "build"] as const)
    expect(project.ran(step).at(-1)).toBe(project.main());
});

it("loads a batch that an earlier version stored with its one agent", async () => {
  const project = setupSteps();
  const stored = {
    id: "stored",
    repository: `${project.root}/.git`,
    projectPaths: [project.root],
    targetBranch: "main",
    startedBy: "timer",
    agent: { sessionId: "old-agent", worktreePath: "/worktrees/old", startedAt: 1 },
    repair: { managerSessionId: "old-agent", reason: "Fix", commit: "a".repeat(40) },
    startedAt: 1,
    endedAt: 2,
    sessions: [],
    checks: [],
  };
  project.saveQueue(
    JSON.stringify({ version: 1, data: { batches: [stored], holds: [], repairs: [] } }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* cake.batches).toEqual([stored]);
      expect(yield* why(cake.as("old-agent").diagnose("true"))).toContain("has ended");
    }),
  );
});

it("tells the new session which earlier repair does not fit any more", async () => {
  const project = setupSteps();
  const { agent } = project;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      agent.act = () =>
        Effect.gen(function* () {
          const as = cake.as(agent.asks.at(-1) ?? "");
          const alpha = yield* cake.reviewed("alpha");
          const beta = yield* cake.reviewed("beta");
          const target = project.main();
          const { commit: checked } = yield* lastCheck(cake);
          const recheck = runAll(project, checked);
          const [files, reason] =
            agent.asked.length === 1
              ? [{ "beta.txt": "typed\n" }, "Use a known word"]
              : [{ "alpha.txt": "fixed\n" }, "Use a word that passes"];
          if (agent.asked.length === 2) {
            // The first repair changed only this work.
            yield* as.reject(beta, "Nobody needs it.");
            yield* as.goOn({ sessions: [alpha], recheck });
            return "complete" as const;
          }
          const { commit } = commitOnBatch(project, files);
          yield* as.goOn({
            sessions: agent.asked.length === 1 ? [alpha, beta] : [alpha],
            repair: { target, commit, reason },
            recheck,
          });
          return "complete" as const;
        });
      yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
      expect(agent.asks).toEqual(["agent", "agent-2", "agent-2"]);
      expect(agent.asked[2]).toMatch(
        /not in the combined commit below any more[^]*Use a known word/,
      );
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.earlierAgents?.[0]?.repair).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Use a word that passes",
    "Work of alpha",
    "Base",
  ]);
});

it("keeps the session while its failure comes back, and an earlier repair without a new one", async () => {
  const project = setupSteps();
  const { agent } = project;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      agent.act = () =>
        Effect.gen(function* () {
          const as = cake.as(agent.asks.at(-1) ?? "");
          const alpha = yield* cake.reviewed("alpha");
          const beta = yield* cake.reviewed("beta");
          const { commit: checked } = yield* lastCheck(cake);
          const recheck = runAll(project, checked);
          const target = project.main();
          if (agent.asked.length < 3) {
            const word = agent.asked.length === 1 ? "still BROKEN\n" : "typed\n";
            const { commit } = commitOnBatch(project, { "beta.txt": word });
            yield* as.goOn({
              sessions: [alpha, beta],
              repair: { target, commit, reason: `Write ${word.trim()}` },
              recheck,
            });
          } else {
            yield* as.reject(alpha, "Its test never passes.");
            yield* as.goOn({ sessions: [beta], recheck });
          }
          return "complete" as const;
        });
      yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
      expect(agent.asks).toEqual(["agent", "agent", "agent-2"]);
      expect(agent.asked[1]).toContain("without any repair");
      expect(agent.asked[2]).not.toContain("still BROKEN");
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({
        earlierAgents: [
          { sessionId: "agent", repair: { reason: "Write typed", commit: project.main() } },
        ],
        agent: { sessionId: "agent-2" },
      });
      expect(batch?.repair).toBeUndefined();
      expect(batch?.problem).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual(["Merge queue repair: Write typed", "Work of beta", "Base"]);
  expect(project.repository.read("beta.txt")).toBe("typed\n");
});

it.each([
  { fix: false, what: "runs the complete check" },
  { fix: true, what: "asks the agent again" },
])("$what when main moves after a decision (with a repair: $fix)", async ({ fix }) => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const agent = cake.as("agent");
      let first = "";
      const sessionsOf = Effect.gen(function* () {
        const beta = yield* cake.reviewed("beta");
        return fix ? [yield* cake.reviewed("alpha"), beta] : [beta];
      });
      project.agent.act = () =>
        Effect.gen(function* () {
          const target = project.main();
          const sessions = yield* sessionsOf;
          if (project.agent.asked.length === 1) {
            first = (yield* lastCheck(cake)).commit;
            if (!fix) yield* agent.reject(yield* cake.reviewed("alpha"), "It fails.");
            yield* agent.goOn({
              sessions,
              recheck: project.recheck(first),
              ...(fix
                ? { repair: { target, commit: fixTests(project, first), reason: "Fix" } }
                : null),
            });
            project.commit("Moved", { "moved.txt": "moved\n" });
            return "complete" as const;
          }
          const combined = /without any repair: (\w+)/.exec(project.agent.asked[1] ?? "")?.[1];
          const old = { target, commit: fixTests(project, first), reason: "Fix" };
          expect(
            yield* why(agent.goOn({ sessions, repair: old, recheck: project.recheck(first) })),
          ).toContain("checked on an earlier target");
          yield* agent.goOn({
            sessions,
            repair: { ...old, commit: fixTests(project, combined ?? "") },
          });
          return "complete" as const;
        });
      yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
      const main = project.main();
      expect(first).not.toBe("");
      // Nothing counts from the commit on the old main.
      for (const step of ["types", "tests", "build"] as const)
        expect(project.ran(step).at(-1)).toBe(main);
      expect((yield* cake.batches)[0]?.checks.at(-1)?.decisions).toBeUndefined();
      expect(project.agent.asked).toHaveLength(fix ? 2 : 1);
      expect(project.subjects()[0]).toBe(fix ? "Merge queue repair: Fix" : "Work of beta");
    }),
  );
});

it("gives the agent authority over its batch only", async () => {
  const project = setupSteps();
  project.holdSecondRun();
  await project.start((cake) =>
    Effect.gen(function* () {
      // So the other work waits for the timer when the batch has ended.
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const agent = cake.as("agent");
      yield* cake.until(() => project.ran("tests").length === 2);
      yield* cake.join("other", { "other.txt": "other\n" }, fresh);
      const other = yield* cake.reviewed("other");
      expect(yield* why(cake.as("other").diagnose("true"))).toContain("not the project's merge");
      expect(
        yield* why(cake.as(projectChatSessionId(project.root)).reject(other, "No.")),
      ).toContain("Only the agent of a batch");
      project.agent.act = () =>
        Effect.gen(function* () {
          const { recheck } = yield* wayOut(cake, project);
          for (const call of [
            agent.goOn({ sessions: [other], recheck }),
            agent.diagnose("true", other),
            agent.correct(other, "Change it."),
            agent.reject(other, "I do not like it."),
          ])
            expect(yield* why(call)).toContain("not in the batch that Cake gave you");
          for (const call of [
            agent.hold(["other"], true),
            agent.setBatchStart("manual"),
            agent.assignRepair("other"),
          ])
            expect(yield* why(call)).toContain("not about the rest of the queue");
          expect(yield* why(cake.agentMerge("agent", project.agent.worktree))).toContain(
            "merges only with that batch",
          );
          yield* agent.giveUp("Somebody has to look at alpha.");
          return "complete" as const;
        });
      project.releaseSecondRun();
      yield* cake.until((queue) => queue?.stopped !== undefined);
      expect(project.agent.asked).toHaveLength(1);
      expect(yield* cake.request("other")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
});
