import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { BootstrapLive } from "../../src/main/BootstrapLive";
import {
  type LoggedBatches,
  MergeCheckProcess,
  MergeCheckProcesses,
} from "../../src/services/worktrees/MergeCheckProcesses";
import { makeMergeCheckProcessesLive } from "../../src/services/worktrees/MergeCheckProcessesLive";
import { backendBundle } from "./fixtures/backend-bundle";

/** What only another process can show. `merge-queue-checks.test.ts` covers what the queue does with it. */

const starter = backendBundle("merge-check-starter");
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Has a process of its own start a check, and returns the check once that process is gone. */
async function startElsewhere(how: "exits" | "is-killed" | "killed-before-start", script: string) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "cake-merge-check-")));
  writeFileSync(join(directory, "hold"), "");
  const cake = spawn(process.execPath, [starter(), how, directory, script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  cake.stdout.setEncoding("utf8").on("data", (text) => (output += text));
  const closed = new Promise((resolve) => cake.once("exit", resolve));
  const lines = how === "killed-before-start" ? 1 : 2;
  await vi.waitFor(() => expect(output.split("\n")).toHaveLength(lines + 1), 20_000);
  const check = Schema.decodeUnknownSync(Schema.fromJsonString(MergeCheckProcess))(
    output.split("\n")[0],
  );
  onTestFinished(async () => {
    rmSync(join(directory, "hold"), { force: true });
    await vi.waitFor(() => expect(alive(-check.pid)).toBe(false), 20_000);
    rmSync(directory, { recursive: true, force: true });
  });
  if (how !== "exits") cake.kill("SIGKILL");
  await closed;
  const run = <A>(use: (checks: MergeCheckProcesses["Service"]) => Effect.Effect<A>) =>
    Effect.runPromise(
      Effect.flatMap(MergeCheckProcesses, use).pipe(
        Effect.provide(
          makeMergeCheckProcessesLive(join(directory, "logs")).pipe(Layer.provide(BootstrapLive)),
        ),
      ),
    );
  return { directory, check, run };
}
const whenUncertain = () => Effect.die("The check is certain");

it.each(["exits", "is-killed"] as const)(
  "lets a check go on when the Cake that started it %s, and tells another one how it ended",
  async (how) => {
    const { directory, check, run } = await startElsewhere(
      how,
      "echo begun; while [ -e hold ]; do sleep 0.05; done; echo done; exit 7",
    );
    await vi.waitFor(() => expect(readFileSync(check.logPath, "utf8")).toMatch(/begun\n$/));
    expect(alive(check.pid)).toBe(true);
    expect(readFileSync(check.logPath, "utf8")).toMatch(/begun\n$/);
    const ended = run((checks) => checks.awaitEnd(check, whenUncertain));
    rmSync(join(directory, "hold"));
    expect(await ended).toMatchObject({ reason: "exit", exitCode: 7, slept: 0 });
    expect(readFileSync(check.logPath, "utf8")).toMatch(/begun\ndone\n$/);
  },
  60_000,
);

it("lets another Cake stop a check with everything it started", async () => {
  const { directory, check, run } = await startElsewhere(
    "is-killed",
    "(trap '' TERM; while [ -e hold ]; do sleep 0.05; done) & echo $! > child; wait",
  );
  await vi.waitFor(() => expect(readFileSync(join(directory, "child"), "utf8")).toMatch(/\n$/));
  const child = Number(readFileSync(join(directory, "child"), "utf8"));
  expect(alive(child)).toBe(true);
  await run((checks) => checks.stop(check, whenUncertain));
  expect([alive(check.pid), alive(child)]).toEqual([false, false]);
  expect(existsSync(join(directory, "end"))).toBe(false);
}, 60_000);

it("starts nothing when Cake is killed before it saved the check", async () => {
  const { directory, check, run } = await startElsewhere("killed-before-start", "touch ran");
  expect(await run((checks) => checks.awaitEnd(check, whenUncertain))).toBeUndefined();
  expect(existsSync(join(directory, "ran"))).toBe(false);
}, 60_000);

it("does not stop a process that got the number of an ended check", async () => {
  const { directory, check, run } = await startElsewhere("exits", "true");
  await vi.waitFor(() => expect(alive(check.pid)).toBe(false));
  const other = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  onTestFinished(() => void other.kill("SIGKILL"));
  const reused = { ...check, pid: other.pid ?? 0, startedAt: check.startedAt - 60_000 };
  await run((checks) => checks.stop(reused, whenUncertain));
  expect(alive(reused.pid)).toBe(true);
  expect(existsSync(join(directory, "end"))).toBe(true);
}, 60_000);

it("deletes the oldest logs when all of them take too much space, but none of a batch that runs", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "cake-merge-check-")));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const keep = (batches: LoggedBatches) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const checks = yield* MergeCheckProcesses;
        for (const { id } of batches) {
          const [log] = checks.logPaths(id, "run", 1);
          mkdirSync(dirname(log), { recursive: true });
          writeFileSync(log, "x".repeat(400));
        }
        yield* checks.keepLogs(Effect.succeed(batches));
        return batches
          .map(({ id }) => id)
          .filter((id) => existsSync(checks.logPaths(id, "run", 1)[0]));
      }).pipe(
        Effect.provide(
          makeMergeCheckProcessesLive(directory, 1_000).pipe(Layer.provide(BootstrapLive)),
        ),
      ),
    );
  expect(
    await keep([
      { id: "new", ended: true },
      { id: "older", ended: true },
      { id: "oldest", ended: true },
      { id: "running", ended: false },
    ]),
  ).toEqual(["new", "older", "running"]);
});
