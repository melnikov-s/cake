import { Clock, Effect, Fiber, Stream } from "effect";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  logPathOf,
  MERGE_HISTORY_LIMIT,
  type MergeCheckOutput,
  type MergeCheckRun,
} from "../../src/contracts/worktrees/merge-queue-history";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { isStopped, lastCheck, minute, settled } from "../helpers/merge-queue/harness";
import {
  cleanedUp,
  closeDuringCheck,
  ended,
  isAlive,
  setup,
  signalGroup,
  supervisorsOf,
  type Project,
} from "../helpers/merge-queue/real";

/**
 * What the merge queue does with real check processes, which outlive Cake, and with their logs.
 * What it decides is in `tests/app/domain/merge-queue`, where checks are plain data.
 * `merge-check-processes.test.ts` covers the processes alone.
 */

vi.setConfig({ testTimeout: 120_000 });

const textOf = (parts: Iterable<MergeCheckOutput>) => [...parts].map(({ text }) => text).join("");
const logOf = (run: MergeCheckRun | undefined, step = 0) =>
  readFileSync((run && logPathOf(run, step)) ?? "no log", "utf8");

/**
 * A check with four steps. Each notes the commits that it runs on, prints a line of its own, and
 * waits while `hold-<name>` exists. `lint` fails on BROKEN. `tests` fails as often as `failTests`
 * says, and can repeat only what failed.
 */
function setupChain() {
  const project = setup();
  const { at } = project;
  const step = (name: string, script = "") => {
    writeFileSync(
      at(`${name}.sh`),
      `echo "$(git rev-parse HEAD)" >> '${at(name)}'
echo "output of ${name}"
while [ -e '${at(`hold-${name}`)}' ]; do sleep 0.05; done
${script}
echo "end of ${name}"
`,
    );
    return `sh '${at(`${name}.sh`)}'`;
  };
  project.configure({
    mergeCheckCommand: [
      step("install"),
      step("lint", `if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi`),
      step("types"),
      step(
        "tests",
        `if [ -s '${at("flaky")}' ]; then
  sed -i.bak 1d '${at("flaky")}'
  echo " FAIL  a.test.ts > adds"; echo a.test.ts > "$CAKE_MERGE_CHECK_FAILURE"; exit 1
fi
if [ -n "$CAKE_MERGE_CHECK_RETRY" ]; then grep -q a.test.ts "$CAKE_MERGE_CHECK_FAILURE" || exit 3; fi`,
      ),
    ].join(" && "),
  });
  return {
    ...project,
    hasRun: (name: "lint" | "types") => existsSync(at(name)),
    hold: (name: "lint" | "types") => writeFileSync(at(`hold-${name}`), ""),
    release: (name: "lint" | "types") => rmSync(at(`hold-${name}`)),
    failTests: (times: number) => writeFileSync(at("flaky"), "fail\n".repeat(times)),
  };
}

/** Runs something with a clock that is so many minutes ahead. */
const clockAhead =
  (minutes: () => number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Clock.clockWith((live) => {
      const millis = () => live.currentTimeMillisUnsafe() + minutes() * minute;
      const nanosAhead = () => BigInt(minutes() * minute) * 1_000_000n;
      const wall = () => live.currentTimeNanosUnsafe() + nanosAhead();
      const monotonic = () => live.monotonicTimeNanosUnsafe() + nanosAhead();
      return effect.pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeMillisUnsafe: millis,
          currentTimeMillis: Effect.sync(millis),
          currentTimeNanosUnsafe: wall,
          currentTimeNanos: Effect.sync(wall),
          monotonicTimeNanosUnsafe: monotonic,
          monotonicTimeNanos: Effect.sync(monotonic),
          sleep: (duration) => live.sleep(duration),
        }),
      );
    });

/**
 * A check whose runs with these numbers fail because the Mac sleeps during them. The clock that the
 * check is watched with jumps at that moment. Every other run only looks for BROKEN.
 */
function checkWithNaps(naps: ReadonlyArray<number>, failing = true) {
  const project = setup();
  const naptimes = project.at("naps");
  writeFileSync(
    project.at("check.sh"),
    `git rev-parse HEAD | sed 's/^/run /' >> '${project.at("checks")}'
run=$(grep -c . '${project.at("checks")}')
case " ${naps.join(" ")} " in *" $run "*)
  echo nap >> '${naptimes}'
  ${failing ? 'echo "Test timed out"; exit 1' : ":"} ;;
esac
if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi
`,
  );
  mkdirSync(project.at("bin"));
  writeFileSync(
    project.at("bin/date"),
    `#!/bin/sh
echo $(($(/bin/date +%s) + 1200 * $(cat '${naptimes}' 2>/dev/null | grep -c .)))
`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${project.at("bin")}:${process.env.PATH}`);
  onTestFinished(() => void vi.unstubAllEnvs());
  const asleep = () =>
    existsSync(naptimes) ? readFileSync(naptimes, "utf8").trim().split("\n").length * 20 : 0;
  return { ...project, withNaps: clockAhead(asleep) };
}

it("counts a check that passed although the Mac slept", async () => {
  const project = checkWithNaps([1], false);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
    }),
  );
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("tells the project's check command in which process it runs, and no diagnosis", async () => {
  // This suite can itself be part of a merge check.
  vi.stubEnv("CAKE_MERGE_CHECK", undefined);
  onTestFinished(() => void vi.unstubAllEnvs());
  const mark = 'echo "mark=$CAKE_MERGE_CHECK process=$$"';
  const project = setup();
  project.configure({ mergeCheckCommand: `${mark} >> '${project.at("marks")}' && false` });
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("work", { "work.txt": "work\n" });
      yield* cake.as("manager").start(yield* cake.reviewed("work"));
      yield* cake.until(() => project.prompts.length === 1);
      yield* cake.as("manager").diagnose(mark);
      yield* cake.until(() => project.prompts.length === 2);
    }),
  );
  expect(readFileSync(project.at("marks"), "utf8")).toMatch(/^mark=(\d+) process=\1\n$/);
  expect(project.prompts[1]?.text).toMatch(/mark= process=\d+/);
});

it("can be stopped at once while a check runs", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      // The check would never end by itself.
      yield* cake.user.stop.pipe(Effect.timeout("10 seconds"));
      expect(project.isHeld()).toBe(true);
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
});

it("goes on after a restart with the check that still runs, and leaves nothing of it behind", async () => {
  const project = setup();
  const check = await closeDuringCheck(project, {
    alpha: { "alpha.txt": "alpha\n" },
    beta: { "beta.txt": "beta\n" },
  });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      for (let round = 0; round < 5; round += 1) {
        yield* cake.pass;
      }
      expect(isAlive(check.process.pid)).toBe(true);
      expect(existsSync(check.worktreePath)).toBe(true);
      const [batch] = yield* cake.batches;
      expect(batch).not.toHaveProperty("problem");
      expect(batch?.checks).toMatchObject([{ id: check.runId, logPath: check.process.logPath }]);
      expect(batch?.checks[0]).not.toHaveProperty("result");
      project.release();
      yield* cake.until(settled);
      expect(yield* cake.batches).toMatchObject([
        {
          sessions: [
            { sessionId: "alpha", outcome: "merged" },
            { sessionId: "beta", outcome: "merged" },
          ],
          checks: [{ result: "passed" }],
        },
      ]);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  expect(readFileSync(check.process.logPath, "utf8")).toBe("");
});

it("merges what passed while Cake was closed, with the time at which it did", async () => {
  const project = setup({ mergeCheckCommand: "" });
  project.configure({ mergeCheckCommand: `sh '${project.at("check.sh")}' && echo second` });
  const check = await closeDuringCheck(project);
  project.release();
  await ended(check);
  expect(existsSync(join(check.process.directory, "end"))).toBe(true);
  await project.start((cake) =>
    Effect.gen(function* () {
      // Supervisor timestamps have one-second precision. Restart in the next virtual minute.
      const restartedAt = yield* Clock.currentTimeMillis;
      yield* cake.until(settled);
      const [run] = (yield* cake.batches)[0]?.checks ?? [];
      expect(run?.result).toBe("passed");
      expect(run?.endedAt).toBeLessThan(restartedAt);
      expect(run?.steps?.[1]?.startedAt).toBeLessThan(restartedAt);
      yield* cleanedUp(project);
    }).pipe(clockAhead(() => 1)),
  );
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it.each([
  { how: "vanished without an exit code", prepare: () => undefined },
  {
    how: "has a number that another process got since",
    prepare: (project: Project) => {
      const other = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      onTestFinished(() => void other.kill("SIGKILL"));
      const file = project.queueFile;
      const saved = JSON.parse(readFileSync(file, "utf8"));
      const { process: check } = saved.data.running[0].checks[0];
      Object.assign(check, { pid: other.pid, startedAt: check.startedAt - 60_000 });
      writeFileSync(file, JSON.stringify(saved));
      return other.pid;
    },
  },
])("runs a check again that $how", async ({ prepare }) => {
  const project = setup();
  const check = await closeDuringCheck(project);
  signalGroup(check.process.pid, "SIGKILL");
  await ended(check);
  project.release();
  const other = prepare(project);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.checks).toMatchObject([
        { result: "stopped" },
        { result: "passed" },
      ]);
    }),
  );
  if (other !== undefined) expect(isAlive(other)).toBe(true);
  expect(project.checks()).toEqual([check.commit, check.commit]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it.each(["passed", "failed"])(
  "runs a check again that %s before the computer restarted",
  async (result) => {
    const project = setup();
    const check = await closeDuringCheck(project);
    signalGroup(check.process.pid, "SIGKILL");
    await ended(check);
    project.release();
    writeFileSync(
      join(check.process.directory, "end"),
      `exit ${result === "passed" ? 0 : 1} 0 1000\n`,
    );
    await project.start((cake) => cake.until(settled));
    expect(project.checks()).toEqual([check.commit, check.commit]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    expect(project.prompts).toEqual([]);
  },
);

it("ends the rest of a check whose main process was killed, and runs it again", async () => {
  const project = setup();
  const check = await closeDuringCheck(project);
  process.kill(check.process.pid, "SIGKILL");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => {
        expect(queue?.problem).toBeUndefined();
        return project.checks().length === 2;
      });
      expect(isAlive(-check.process.pid)).toBe(false);
      project.release();
      yield* cake.until(settled);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit, check.commit]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("starts no second check while something of the first may run, and does not stop it", async () => {
  const project = setup();
  const waiting = `sh -c 'while [ -e "${project.at("hold")}" ]; do sleep 0.05; done' leftover`;
  project.configure({ mergeCheckCommand: `${waiting} & sh '${project.at("check.sh")}'` });
  const check = await closeDuringCheck(project);
  // The supervisor and its time limit, which would end the rest.
  for (const pid of supervisorsOf(check)) process.kill(pid, "SIGKILL");
  await vi.waitFor(() => expect(isAlive(check.process.pid)).toBe(false));
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "An earlier check may still run",
        detail: expect.stringContaining(String(check.process.pid)),
      });
      yield* cake.user.stop;
      yield* cake.pass;
      expect(isAlive(-check.process.pid)).toBe(true);
      expect(existsSync(check.worktreePath)).toBe(true);
      expect(project.checks()).toHaveLength(1);
      project.release();
      yield* cake.until(isStopped);
    }),
  );
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Base"]);
});

it("stops a check at its time limit while Cake is closed, and reports that", async () => {
  const project = setup({ mergeCheckTimeoutSeconds: 5 });
  const check = await closeDuringCheck(project);
  await ended(check);
  expect(project.isHeld()).toBe(true);
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "Check ran out of time",
        detail: expect.stringContaining("not finished after 5 seconds"),
      });
      expect((yield* cake.batches)[0]?.checks).toMatchObject([{ result: "timeout" }]);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Base"]);
});

it.each(["after the restart", "just before Cake closes"])(
  "stops a check with everything it started when the user stops the batch %s",
  async (moment) => {
    const project = setup();
    const child = project.at("child");
    // One that a polite signal does not end.
    project.configure({
      mergeCheckCommand: `(trap '' TERM; while [ -e '${project.at("hold")}' ]; do sleep 0.1; done) & echo $! > '${child}'; sh '${project.at("check.sh")}'`,
    });
    const check = await closeDuringCheck(project);
    if (moment === "just before Cake closes")
      await project.start((cake) =>
        Effect.gen(function* () {
          yield* cake.until((queue) => queue?.activity === "checking");
          yield* cake.user.stop;
        }),
      );
    await project.start((cake) =>
      Effect.gen(function* () {
        if (moment === "after the restart") {
          yield* cake.until((queue) => queue?.activity === "checking");
          expect(isAlive(Number(readFileSync(child, "utf8")))).toBe(true);
          yield* cake.user.stop;
        }
        yield* cake.until(isStopped);
        expect(isAlive(-check.process.pid)).toBe(false);
        expect(isAlive(Number(readFileSync(child, "utf8")))).toBe(false);
        expect((yield* cake.batches)[0]).toMatchObject({
          checks: [{ result: "stopped" }],
          problem: { summary: "Stopped" },
        });
        yield* cleanedUp(project);
      }),
    );
    expect(project.isHeld()).toBe(true);
    expect(project.checks()).toEqual([check.commit]);
    expect(project.subjects()).toEqual(["Base"]);
  },
);

it("gives each step of a chain its own log, live and after a restart, and the agent that of the failed one", async () => {
  const project = setupChain();
  project.hold("lint");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.until(() => project.hasRun("lint"));
      const isLintShown = cake.batches.pipe(
        Effect.map(([batch]) => batch?.checks[0]?.steps?.[1]?.startedAt !== undefined),
      );
      yield* cake.until(() => isLintShown);
      const run = yield* lastCheck(cake);
      expect(textOf(yield* Stream.runCollect(cake.output(run, 0)))).toBe(
        "output of install\nend of install\n",
      );

      // The reader sees the first lines while the step runs, and then only what is new.
      const seen: MergeCheckOutput[] = [];
      const reading = yield* cake.output(run, 1).pipe(
        Stream.runForEach((part) => Effect.sync(() => void seen.push(part))),
        Effect.forkChild,
      );
      yield* cake.until(() => seen.length > 0);
      expect(textOf(seen)).toBe("output of lint\n");
      project.release("lint");
      yield* cake.until((queue) => queue?.stopped !== undefined);
      yield* Fiber.join(reading);
      expect(textOf(seen)).toMatch(/^output of lint\n.*alpha.txt\nthis is BROKEN\n$/);
      expect(seen[1]?.from).toBe(seen[0]?.to);
      const { steps, exitCode } = yield* lastCheck(cake);
      expect(exitCode).toBe(1);
      const [asked = ""] = project.agent.asked;
      expect(asked).toContain(`Log: ${steps?.[1]?.logPath}\n`);
      expect(asked).toContain("this is BROKEN");
      expect(asked).not.toContain("output of install");
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const run = yield* lastCheck(cake);
      const read = (step: number) =>
        Stream.runCollect(cake.output(run, step)).pipe(Effect.map(textOf));
      expect(yield* read(0)).toBe("output of install\nend of install\n");
      expect(yield* read(1)).toContain("this is BROKEN");
      expect(yield* read(2)).toBe("");
    }),
  );
});

it("keeps the logs of a check that passed and of its second run, also across a restart during it", async () => {
  const project = setupChain();
  project.failTests(1);
  project.hold("types");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.hasRun("types"));
    }),
  );
  project.release("types");
  await project.start((cake) => cake.until(settled));
  await project.start((cake) =>
    Effect.gen(function* () {
      const [first, again] = (yield* cake.batches)[0]?.checks ?? [];
      expect([first?.result, again?.result]).toEqual(["exit", "passed"]);
      expect(["install", "lint", "types"].map((_, step) => logOf(first, step))).toEqual(
        ["install", "lint", "types"].map((name) => `output of ${name}\nend of ${name}\n`),
      );
      expect(logOf(first, 3)).toBe("output of tests\n FAIL  a.test.ts > adds\n");
      expect(logOf(again)).toBe("output of tests\nend of tests\n");
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("lets the user read all of a long log, in parts from its end", async () => {
  const project = setup();
  const lines = Array.from({ length: 40_000 }, (_, line) => `line ${line} ✓`);
  writeFileSync(project.at("long.txt"), `${lines.join("\n")}\n`);
  project.configure({ mergeCheckCommand: `cat '${project.at("long.txt")}' && echo short` });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      const run = yield* lastCheck(cake);
      const parts: MergeCheckOutput[] = [...(yield* Stream.runCollect(cake.output(run)))];
      expect(parts).toHaveLength(1);
      while (parts[0]?.from) parts.unshift(yield* cake.earlierOutput(run, 0, parts[0].from));
      expect(parts.length).toBeGreaterThan(3);
      expect(textOf(parts)).toBe(readFileSync(project.at("long.txt"), "utf8"));
      expect(textOf(yield* Stream.runCollect(cake.output(run, 1)))).toBe("short\n");
    }),
  );
});

it("deletes the logs of a batch that leaves the history, and no others", async () => {
  const project = setup();
  const logs = project.at("catalog/worktree-logs/merge-batches");
  const old = Array.from({ length: MERGE_HISTORY_LIMIT }, (_, index) => `old-${index}`);
  for (const id of [...old, "forgotten"]) {
    mkdirSync(join(logs, id), { recursive: true });
    writeFileSync(join(logs, id, "run-1.log"), "output\n");
  }
  mkdirSync(project.at("state"));
  const batches = old.map((id) => ({
    id,
    repository: join(project.root, ".git"),
    projectPaths: [project.root],
    targetBranch: "main",
    startedBy: "timer",
    startedAt: 1,
    endedAt: 2,
    sessions: [],
    checks: [],
  }));
  writeFileSync(
    project.queueFile,
    JSON.stringify({ version: 1, data: { batches, holds: [], repairs: [], running: [] } }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      yield* cleanedUp(project);
      const [batch, ...others] = yield* cake.batches;
      expect(others.map(({ id }) => id)).toEqual(old.slice(0, -1));
      expect(readdirSync(logs).sort()).toEqual([batch?.id, ...old.slice(0, -1)].sort());
      expect(logOf(batch?.checks[0])).toBe("");
    }),
  );
});

/** A check that says what the test tells it to, in the file that Cake gave it. */
function setupReports(script = "") {
  const project = setup();
  const { at } = project;
  writeFileSync(
    at("check.sh"),
    `echo "$(git rev-parse HEAD)" >> '${at("checks")}'
run=$(grep -c . '${at("checks")}')
while [ -e '${at("hold")}' ]; do
  if [ -e '${at("says")}' ]; then mv '${at("says")}' "$CAKE_MERGE_CHECK_STATUS"; fi
  sleep 0.05
done
${script}
`,
  );
  const link = { name: "Open preview", url: "https://example.com/builds/7" };
  return {
    ...project,
    link,
    says: (content: unknown) => {
      writeFileSync(at("next"), typeof content === "string" ? content : JSON.stringify(content));
      renameSync(at("next"), at("says"));
    },
    isRead: () => !existsSync(at("says")),
  };
}

it("shows what a check says while it runs, and keeps it after the check and across restarts", async () => {
  const project = setupReports();
  const { link } = project;
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const shows = (report: unknown) =>
        cake.until(() =>
          Effect.map(lastCheck(cake), (run) => isDeepStrictEqual(run?.report, report)),
        );
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* lastCheck(cake)).not.toHaveProperty("report");
      project.says({ status: "1 of 3 pages built" });
      yield* shows({ status: "1 of 3 pages built" });
      project.says({ status: "2 of 3 pages built", ...link });
      yield* shows({ status: "2 of 3 pages built", link });
      // Neither ends the check nor takes back what it said before.
      for (const broken of ['{"status": "3 of', JSON.stringify({ status: "x".repeat(20_000) })]) {
        project.says(broken);
        yield* cake.until(() => project.isRead());
        // test-time: process — Cake looks at the file of a real process once a second, and shows nothing for what it ignores.
        yield* Effect.sleep("1500 millis");
        expect((yield* lastCheck(cake)).report).toEqual({ status: "2 of 3 pages built", link });
      }
    }),
  );
  // While Cake is closed.
  project.says({ status: "3 of 3 pages built", ...link });
  await vi.waitFor(() => expect(project.isRead()).toBe(true));
  const report = { status: "3 of 3 pages built", link };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until(() =>
        Effect.map(lastCheck(cake), (run) => isDeepStrictEqual(run.report, report)),
      );
      expect(yield* lastCheck(cake)).not.toHaveProperty("result");
      const [batch] = (yield* cake.as(projectChatSessionId(project.root)).inspect).batches;
      expect(batch?.checks[0]?.report).toEqual(report);
      project.release();
      yield* cake.until(settled);
      yield* cleanedUp(project);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* lastCheck(cake)).toMatchObject({ result: "passed", report });
    }),
  );
});

it("gives neither a second run nor the next check what an earlier one said", async () => {
  const project = setupReports(`if [ $run = 1 ]; then
  echo '{"status":"2 pages are broken","name":"Open preview","url":"https://example.com/builds/7"}' > "$CAKE_MERGE_CHECK_STATUS"
  echo " FAIL  a.test.ts > adds"; echo a.test.ts > "$CAKE_MERGE_CHECK_FAILURE"; exit 1
fi`);
  project.configure({ mergeCheckCommand: `sh '${project.at("check.sh")}' && true` });
  const { link } = project;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      const [first, again] = (yield* cake.batches)[0]?.checks ?? [];
      expect(first).toMatchObject({
        result: "exit",
        steps: [{ report: { status: "2 pages are broken", link } }, {}],
      });
      expect(again).toMatchObject({ result: "passed", retry: true });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(settled);
      const next = yield* lastCheck(cake);
      expect(next.id).not.toBe(again?.id);
      expect(JSON.stringify([first?.steps?.[1], again, next])).not.toContain("report");
    }),
  );
  expect(project.checks()).toHaveLength(3);
});

it("does not wait for a check that put a pipe in place of its status", async () => {
  const project = setupReports(
    'rm -f "$CAKE_MERGE_CHECK_STATUS"; mkfifo "$CAKE_MERGE_CHECK_STATUS"; sleep 2',
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled).pipe(Effect.timeout("30 seconds"));
      const run = yield* lastCheck(cake);
      expect(run.result).toBe("passed");
      expect(run).not.toHaveProperty("report");
    }),
  );
});
