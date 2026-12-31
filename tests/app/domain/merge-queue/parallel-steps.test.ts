import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import { endedWhileClosed } from "../../../helpers/merge-queue/crash";
import { gate, isStopped, lastCheck, minute, settled } from "../../../helpers/merge-queue/harness";
import { cleanedUp, mentions, setup } from "../../../helpers/merge-queue/memory";
import { besideNames, fixTests, setupBeside } from "../../../helpers/merge-queue/steps";

/** Checks whose steps run at the same time, after a `# parallel` line. */

it("starts the steps after the mark together, once the ones before it passed", async () => {
  const project = setupBeside();
  project.hold("install", "lint", "types", "tests");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.ran("install").length === 1);
      for (let round = 0; round < 10; round += 1) {
        yield* cake.pass;
        yield* cake.wait(50);
      }
      expect(project.started()).toEqual([]);
      expect((yield* cake.batches)[0]?.checks).toMatchObject([
        { next: [project.steps.lint, project.steps.types, project.steps.tests] },
      ]);

      project.release("install");
      yield* cake.until(() => project.started().length === 3);
      yield* cake.until(() => project.savedChecks().length === 3);
      const running = (yield* cake.batches)[0]?.checks ?? [];
      expect(project.resultsOf((yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "running"],
        ["types", "running"],
        ["tests", "running"],
      ]);
      expect(new Set(running.map(({ round }) => round)).size).toBe(1);
      expect(new Set(running.map(({ commit }) => commit)).size).toBe(1);
      for (const [index, name] of besideNames.entries()) {
        expect(project.logOf(running[index + 1])).toBe(`output of ${name}\n`);
      }

      // Each ends by itself, and keeps its own time.
      project.release("lint");
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.checks[1]?.result === "passed")),
      );
      expect(project.resultsOf((yield* cake.batches)[0])?.slice(2)).toEqual([
        ["types", "running"],
        ["tests", "running"],
      ]);
      expect(project.subjects()).toEqual(["Base"]);
      project.release("tests", "types");
      yield* cake.until(settled);
      yield* cleanedUp(cake, project);
    }),
  );
  const main = project.main();
  for (const name of ["install", ...besideNames] as const)
    expect(project.ran(name)).toEqual([main]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("keeps the order of a plain chain, and ends it at the first failure", async () => {
  const project = setupBeside("&&");
  project.hold("lint");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.until(() => project.ran("lint").length === 1);
      for (let round = 0; round < 10; round += 1) {
        yield* cake.pass;
        yield* cake.wait(50);
      }
      expect(project.started()).toEqual(["lint"]);
      expect(project.savedChecks()).toHaveLength(1);
      project.release("lint");
      yield* cake.until((queue) => queue?.stopped !== undefined);
      const [batch] = yield* cake.batches;
      expect(batch?.checks).toHaveLength(1);
      expect(batch?.checks[0]).not.toHaveProperty("round");
    }),
  );
  expect(project.started()).toEqual(["lint"]);
  expect(project.agent.asked[0]).toContain(`not run: ${project.steps.tests}`);
});

it("lets every step finish when two fail at once, and gives the agent both failures", async () => {
  const project = setupBeside();
  project.hold("tests");
  project.program("look-for-failing", ({ files }) =>
    Effect.succeed({ exit: mentions(files, "FAILING") ? 1 : 0 }),
  );
  let combined = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN FAILING\n" });
      const repairing = gate();
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* repairing.wait;
          combined = (yield* lastCheck(cake)).commit;
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha")],
            repair: {
              target: project.main(),
              commit: fixTests(project, combined),
              reason: "Use a word that passes",
            },
            recheck: {
              commit: combined,
              steps: [
                { step: project.steps.install, run: "all" },
                { step: project.steps.lint, run: "all" },
                { step: project.steps.types, run: "keep", reason: "Only a text file changed" },
                {
                  step: project.steps.tests,
                  run: "part",
                  command: "look-for-failing",
                  reason: "Nothing else reads it",
                },
              ],
            },
          });
          return "complete" as const;
        });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.checks[1]?.result === "exit")),
      );
      // The failed lint neither ends the tests nor starts the repair before they are done.
      for (let round = 0; round < 10; round += 1) {
        yield* cake.pass;
        yield* cake.wait(50);
      }
      expect(project.agent.asked).toEqual([]);
      expect(project.savedChecks()).toHaveLength(1);
      project.release("tests");
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([
        {
          task: expect.stringMatching(
            /^Repairing the merge check: lint-app fails, 1 failing test$/,
          ),
        },
      ]);
      repairing.open();
      yield* cake.until(settled);
      expect(project.resultsOf((yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "exit"],
        ["types", "passed"],
        ["tests", "exit"],
        ["tests", "again", "exit"],
        ["install", "passed"],
        ["lint", "passed"],
        [undefined, "passed"],
      ]);
      const checks = (yield* cake.batches)[0]?.checks ?? [];
      expect(project.logOf(checks[1])).toMatch(/^output of lint\n[^]*this is BROKEN\n$/);
      expect(project.logOf(checks[2])).toBe("output of types\nend of types\n");
      expect(project.logOf(checks[3])).toMatch(
        /^output of tests\n[^]* FAIL {2}a.test.ts > adds\n$/,
      );
      expect(project.agent.asked[0]).toContain(`Log: ${checks[1]?.steps?.[0]?.logPath}\n`);
      expect(project.agent.asked[0]).toContain(`Log: ${checks[4]?.steps?.[0]?.logPath}\n`);
      expect(checks[1]).not.toHaveProperty("failedTests");
      expect(checks[5]?.decisions).toMatchObject([{ step: project.steps.types, from: combined }]);
      expect(checks[7]?.decisions).toMatchObject([
        { step: project.steps.tests, command: "look-for-failing" },
      ]);
    }),
  );
  const [asked = "", ...others] = project.agent.asked;
  expect(others).toEqual([]);
  for (const part of [
    "2 steps of the merge check failed",
    `Failed step:\n\n    ${project.steps.lint}`,
    `Failed step:\n\n    ${project.steps.tests}`,
    "this is BROKEN",
    "a.test.ts > adds",
    "they failed again",
    `failed: ${project.steps.lint}`,
    `passed: ${project.steps.types}`,
    `failed: ${project.steps.tests}`,
  ])
    expect(asked).toContain(part);
  expect(project.ran("types")).toEqual([combined]);
  expect(project.ran("lint")).toEqual([combined, project.main()]);
  expect(project.ran("tests")).toEqual([combined, `${combined} again`]);
  expect(project.subjects()[0]).toBe("Merge queue repair: Use a word that passes");
});

it("names every failed step in the problem when nobody repairs them", async () => {
  const project = setupBeside();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN FAILING\n" });
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      const checks = (yield* cake.batches)[0]?.checks ?? [];
      expect(queue?.problem).toMatchObject({
        checkId: checks[1]?.id,
        otherCheckIds: [checks[4]?.id],
      });
      expect(queue?.problem?.failure).toMatch(
        /The lint check .* failed after .*\n.*this is BROKEN/,
      );
      expect(queue?.problem?.failure).toMatch(/The tests .* failed\..*\na\.test\.ts > adds/);
      expect(queue?.problem?.output).toContain("this is BROKEN");
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
});

it("repeats only the failed tests, after everything beside them ended", async () => {
  const project = setupBeside();
  project.failTests(1);
  project.hold("types");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.checks[3]?.result === "exit")),
      );
      yield* cake.pass;
      yield* cake.wait(300);
      expect(project.ran("tests")).toHaveLength(1);
      project.release("types");
      yield* cake.until(settled);
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({ unreliable: ["a.test.ts > adds"] });
      expect(project.resultsOf(batch)?.slice(3)).toEqual([
        ["tests", "exit"],
        ["tests", "again", "passed"],
      ]);
    }),
  );
  const main = project.main();
  expect(project.ran("tests")).toEqual([main, `${main} again`]);
  expect(project.ran("types")).toEqual([main]);
  expect(project.agent.asked).toEqual([]);
});

it("keeps what the first steps of a plain chain made for the second run of failed tests", async () => {
  const project = setupBeside("&&");
  project.failTests(1);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
    }),
  );
  const main = project.main();
  expect(project.ran("install")).toEqual([main]);
  expect(project.ran("tests")).toEqual([main, `${main} again`]);
  expect(project.agent.asked).toEqual([]);
});

it("stops every step when the user stops the batch while several run", async () => {
  const project = setupBeside();
  project.hold(...besideNames);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.started().length === 3 && project.savedChecks().length === 3);
      const checks = project.savedChecks();
      yield* cake.user.stop.pipe(Effect.timeout("2 seconds"));
      yield* cake.until(isStopped);
      for (const check of checks) expect(project.isRunning(check)).toBe(false);
      expect(project.resultsOf((yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "stopped"],
        ["types", "stopped"],
        ["tests", "stopped"],
      ]);
      yield* cleanedUp(cake, project);
      project.release(...besideNames);
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.ran("tests")).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("goes on with all steps that ran when Cake closed, and counts what ended meanwhile", async () => {
  const project = setupBeside();
  project.hold(...besideNames);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.started().length === 3 && project.savedChecks().length === 3);
    }),
  );
  const [lint, types, tests] = project.savedChecks();
  if (!lint || !types || !tests) throw new Error("Not every check was saved");
  for (const check of [lint, types, tests]) expect(project.isRunning(check)).toBe(true);
  project.release("lint");
  await endedWhileClosed(project, lint);
  await project.kill(types);
  await endedWhileClosed(project, types);
  project.release("types");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      expect(project.isRunning(tests)).toBe(true);
      project.release("tests");
      yield* cake.until(settled);
      expect(project.resultsOf((yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "passed"],
        ["types", "stopped"],
        ["tests", "passed"],
        ["types", "passed"],
      ]);
      yield* cleanedUp(cake, project);
    }),
  );
  const main = project.main();
  expect(project.ran("install")).toEqual([main]);
  expect(project.ran("lint")).toEqual([main]);
  expect(project.ran("types")).toEqual([main, main]);
  expect(project.ran("tests")).toEqual([main]);
});

it.each([
  { beside: "passes", lint: "alpha\n", stopped: "Check ran out of time" },
  { beside: "fails", lint: "BROKEN\n", stopped: "The agent did not decide" },
])(
  "ends only the step that runs out of time, while the one beside it $beside",
  async ({ lint, stopped }) => {
    const project = setupBeside();
    project.configure({ mergeCheckTimeoutSeconds: 2 });
    project.hold("tests");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": lint });
        const queue = yield* cake.until((item) => item?.stopped !== undefined);
        expect(queue?.problem?.summary).toBe(stopped);
        expect(project.resultsOf((yield* cake.batches)[0])).toEqual([
          ["install", "passed"],
          ["lint", lint === "BROKEN\n" ? "exit" : "passed"],
          ["types", "passed"],
          ["tests", "timeout"],
        ]);
      }),
    );
    // Only a failure is something to repair, and then the agent hears of both.
    expect(project.agent.asked).toHaveLength(lint === "BROKEN\n" ? 1 : 0);
    if (project.agent.asked[0]) expect(project.agent.asked[0]).toContain("(timeout)");
    expect(project.prompts).toEqual([]);
  },
);

it("repeats only the step that failed while the Mac slept", async () => {
  const project = setup({ mergeCheckCommand: "# parallel\nsleepy\nother" });
  const runs = { sleepy: 0, other: 0 };
  project.program("sleepy", () =>
    Effect.gen(function* () {
      runs.sleepy += 1;
      if (runs.sleepy > 1) return {};
      yield* TestClock.adjust(20 * minute);
      return { exit: 1, slept: 20 * minute, output: "Test timed out\n" };
    }),
  );
  project.program("other", () => Effect.sync(() => ((runs.other += 1), {})));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.checks.map(({ result }) => result)).toEqual([
        "sleep",
        "passed",
        "passed",
      ]);
    }),
  );
  expect(runs).toEqual({ sleepy: 2, other: 1 });
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});
