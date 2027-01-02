import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import type { MergeBatchRecord } from "../../../../src/contracts/worktrees/merge-queue-history";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { minute, settled } from "../../../helpers/merge-queue/harness";
import { cleanedUp, mentions, setup, type Cake } from "../../../helpers/merge-queue/memory";

/** What the merge queue does while the Mac sleeps, and once it is awake. */

/** Shorter than the time limit of a check, which the clock of a test does not stop for a sleep. */
const nap = 20 * minute;

/** A project in whose check the lid closes during the runs with these numbers. */
function checkWithNaps(...naps: ReadonlyArray<number>) {
  const project = setup({ mergeCheckCommand: "sleepy" });
  let runs = 0;
  project.program("sleepy", ({ files }) =>
    Effect.gen(function* () {
      runs += 1;
      if (naps.includes(runs)) {
        project.computer.awake = false;
        yield* TestClock.adjust(nap);
        return { exit: 1, slept: nap, output: "Test timed out\n" };
      }
      return mentions(files, "BROKEN") ? { exit: 1, output: "this is BROKEN\n" } : {};
    }),
  );
  return { ...project, runs: () => runs };
}
const resultsOf = (batch: MergeBatchRecord | undefined) =>
  batch?.checks.map(({ result }) => result);
const asleep = (cake: Cake) => cake.until((queue) => queue?.activity === "asleep");
/** In each of them Cake runs for some seconds. Its timers stand still in between. */
const darkWakes = Effect.fn("darkWakes")(function* (cake: Cake) {
  for (let wake = 0; wake < 8; wake += 1) {
    yield* cake.wait(10_000);
    yield* cake.pass;
  }
});

it("waits through every sleep for a real wake, and then merges without anybody's help", async () => {
  // More often than anybody would try again by hand.
  const naps = [1, 2, 3, 4, 5];
  const project = checkWithNaps(...naps);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      for (const run of naps) {
        yield* asleep(cake);
        yield* darkWakes(cake);
        expect(project.runs()).toBe(run);
        const queue = yield* cake.pass;
        expect(queue).toMatchObject({
          activity: "asleep",
          sessions: [
            { sessionId: "alpha", inBatch: true },
            { sessionId: "beta", inBatch: true },
          ],
        });
        expect(queue).not.toHaveProperty("problem");
        expect(queue).not.toHaveProperty("stopped");
        expect(yield* cake.as(projectChatSessionId(project.root)).inspect).toMatchObject({
          activity: "asleep",
        });
        project.computer.awake = true;
        yield* cake.until(() => project.runs() > run);
      }
      yield* cake.until(settled);
      expect(yield* cake.notices).toEqual([]);
      const [batch, ...others] = yield* cake.batches;
      expect(others).toEqual([]);
      expect(resultsOf(batch)).toEqual([...naps.map(() => "sleep"), "passed"]);
    }),
  );
  expect(project.agent.asked).toEqual([]);
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
});

it("waits on after a restart of Cake, and goes on with the same batch after the wake", async () => {
  const project = checkWithNaps(1);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* asleep(cake);
    }),
  );
  // Earlier versions also saved what failed during a sleep.
  const saved = JSON.parse(project.savedQueue() ?? "");
  saved.data.running[0].checked[0].verdict = [
    { passed: false, reason: "sleep", message: "Test timed out", logPath: "/log", slept: nap },
  ];
  project.saveQueue(JSON.stringify(saved));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* asleep(cake);
      yield* darkWakes(cake);
      expect(project.runs()).toBe(1);
      expect((yield* cake.pass)?.activity).toBe("asleep");
      project.computer.awake = true;
      yield* cake.until(settled);
      yield* cleanedUp(cake, project);
      expect(yield* cake.notices).toEqual([]);
      const [batch, ...others] = yield* cake.batches;
      expect(others).toEqual([]);
      expect(resultsOf(batch)).toEqual(["sleep", "passed"]);
    }),
  );
  expect(project.unreadableQueue()).toBeUndefined();
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("reports a real failure after the wake as always", async () => {
  const project = checkWithNaps(1);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* asleep(cake);
      yield* darkWakes(cake);
      expect(project.agent.asked).toEqual([]);
      project.computer.awake = true;
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.failure).toContain("this is BROKEN");
      expect(yield* cake.notices).toHaveLength(1);
      expect(resultsOf((yield* cake.batches)[0])).toEqual(["sleep", "exit"]);
    }),
  );
  expect(project.runs()).toBe(2);
  expect(project.agent.asked[0]).toContain("this is BROKEN");
  expect(project.subjects()).toEqual(["Base"]);
});

it("can be stopped while it waits for the wake", async () => {
  const project = checkWithNaps(1);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* asleep(cake);
      yield* cake.user.stop;
      yield* cake.until((queue) => queue?.stopped === "user");
      project.computer.awake = true;
      yield* darkWakes(cake);
    }),
  );
  expect(project.runs()).toBe(1);
  expect(project.subjects()).toEqual(["Base"]);
});

it("says that it waits only once no other step runs any more", async () => {
  const project = setup({ mergeCheckCommand: "# parallel\nsleepy\ncheck.sh" });
  project.hold();
  let runs = 0;
  project.program("sleepy", () =>
    Effect.sync(() => {
      runs += 1;
      if (runs > 1) return {};
      project.computer.awake = false;
      return { exit: 1, slept: nap, output: "Test timed out\n" };
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(
        Effect.fnUntraced(function* () {
          return (yield* cake.batches)[0]?.checks.some(({ result }) => result === "sleep") === true;
        }),
      );
      yield* cake.wait(minute);
      expect((yield* cake.pass)?.activity).toBe("checking");
      project.release();
      yield* asleep(cake);
      project.computer.awake = true;
      yield* cake.until(settled);
    }),
  );
  expect(runs).toBe(2);
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});
