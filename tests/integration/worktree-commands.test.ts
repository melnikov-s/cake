import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Clock, Duration, Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BootstrapLive } from "../../src/main/BootstrapLive";
import {
  WorktreeCommands,
  type WorktreeCommandRequest,
} from "../../src/services/worktrees/WorktreeCommands";
import { makeWorktreeCommandsLive } from "../../src/services/worktrees/WorktreeCommandsLive";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const runtimes: Array<ManagedRuntime.ManagedRuntime<WorktreeCommands, never>> = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

/**
 * Time that only the test moves. Awake, timers end one after another. Asleep, nothing runs: the
 * time jumps, and what ended during it wakes once afterwards. TestClock can only do the first.
 */
function controlledClock() {
  let now = 0;
  const timers = new Set<{ readonly end: number; readonly wake: () => void }>();
  const moveTo = async (time: number) => {
    now = time;
    for (const timer of [...timers]) if (timer.end <= now) timer.wake();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const millis = () => now;
  const nanos = () => BigInt(now) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) =>
      Effect.callback<void>((resume) => {
        const timer = {
          end: now + Duration.toMillis(duration),
          wake: () => {
            timers.delete(timer);
            resume(Effect.void);
          },
        };
        timers.add(timer);
        return Effect.sync(() => timers.delete(timer));
      }),
  };
  return {
    clock,
    waiting: () => timers.size > 0,
    asleep: (minutes: number) => moveTo(now + minutes * 60_000),
    awake: async (minutes: number) => {
      const end = now + minutes * 60_000;
      for (;;) {
        const next = Math.min(...[...timers].map((timer) => timer.end));
        if (next > end) break;
        await moveTo(next);
      }
      await moveTo(end);
    },
  };
}

async function harness() {
  const directory = await mkdtemp(join(tmpdir(), "cake-worktree-commands-"));
  directories.push(directory);
  const logs = join(directory, "logs");
  const runtime = ManagedRuntime.make(
    makeWorktreeCommandsLive(logs).pipe(Layer.provide(BootstrapLive)),
  );
  runtimes.push(runtime);
  const run = (
    request: Omit<WorktreeCommandRequest, "workingDirectory" | "logName">,
    clock?: Clock.Clock,
  ) => {
    const command = Effect.flatMap(WorktreeCommands, (commands) =>
      commands.run({ workingDirectory: directory, logName: "fix-abc123", ...request }),
    ).pipe(Effect.result);
    return runtime.runPromise(
      clock ? command.pipe(Effect.provideService(Clock.Clock, clock)) : command,
    );
  };
  return { directory, logPath: join(logs, "fix-abc123.log"), run };
}

describe("WorktreeCommands", { timeout: 20_000 }, () => {
  it.each([
    ["an explicit exit status", "echo before; exit 3", 3],
    ["a failing command under set -e", "false\necho never", 1],
  ])("fails %s with its output and log", async (_name, script, code) => {
    const { run, logPath } = await harness();
    const result = await run({ label: "setup", script });
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "WorktreeCommandError", reason: "exit", logPath },
    });
    if (result._tag !== "Failure") return;
    expect(result.failure.message).toContain(`failed with exit code ${code}`);
    expect(result.failure.message).toContain(`Full log: ${logPath}`);
    expect(await readFile(logPath, "utf8")).not.toContain("never");
  });

  it.each([
    { how: "fails", end: "exit 1", timeout: undefined, reason: "exit" },
    { how: "times out", end: "sleep 30", timeout: "2 seconds", reason: "timeout" },
  ] as const)(
    "shows the useful last lines without Node's SQLite warnings when a check $how",
    async ({ end, timeout, reason }) => {
      const { run, directory, logPath } = await harness();
      const sqliteWarnings = Array.from(
        { length: 50 },
        (_, index) =>
          `(node:${index}) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n` +
          "(Use `node --trace-warnings ...` to show where the warning was created)\n",
      ).join("");
      const useful = [
        "Error: the real cause",
        "(node:7) ExperimentalWarning: Another feature is an experimental feature and might change at any time",
        "(Use `node --trace-warnings ...` to show where the warning was created)",
        "(node:8) Warning: SQLite is slow",
        "",
      ].join("\n");
      await writeFile(join(directory, "output"), useful + sqliteWarnings);
      const result = await run({ label: "check", script: `cat output; ${end}`, timeout });
      expect(result).toMatchObject({ _tag: "Failure", failure: { reason } });
      if (result._tag !== "Failure") return;
      expect(result.failure.message).toContain(useful);
      expect(result.failure.message).not.toContain("ExperimentalWarning: SQLite");
      expect(await readFile(logPath, "utf8")).toContain(useful + sqliteWarnings);
    },
  );

  it("drains large output into the log instead of stalling on a full pipe", async () => {
    const { run, logPath } = await harness();
    const result = await run({
      label: "create",
      // ~400 KB on stderr and stdout: more than any pipe buffer.
      script: `i=0; while [ $i -lt 4000 ]; do printf '%0100d\\n' $i >&2; printf '%0100d\\n' $i; i=$((i+1)); done`,
    });
    expect(result._tag).toBe("Success");
    expect((await readFile(logPath, "utf8")).length).toBeGreaterThan(800_000);
  });

  it("closes stdin so a prompting tool cannot wait forever", async () => {
    const { run, logPath } = await harness();
    const result = await run({
      label: "create",
      script: `if read answer; then echo "read:$answer"; else echo "stdin closed"; fi`,
    });
    expect(result._tag).toBe("Success");
    expect(await readFile(logPath, "utf8")).toContain("stdin closed");
  });

  it("stops a command and its children when the timeout expires", async () => {
    const { run, directory } = await harness();
    const childPidPath = join(directory, "child.pid");
    const started = Date.now();
    const result = await run({
      label: "remove",
      script: `sleep 30 & child=$!; echo $child > '${childPidPath}'; wait $child`,
      timeout: "500 millis",
    });
    // test-time: watchdog — Ensure the runaway shell process was killed before the outer test deadline.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "timeout" } });
    const childPid = Number((await readFile(childPidPath, "utf8")).trim());
    expect(childPid).toBeGreaterThan(0);
    await vi.waitFor(() => {
      expect(() => process.kill(childPid, 0)).toThrowError(
        expect.objectContaining({ code: "ESRCH" }),
      );
    });
  });

  it("doesn't count the time that the computer sleeps toward the timeout", async () => {
    const { run, directory } = await harness();
    const time = controlledClock();
    const running = run(
      {
        label: "check",
        script: "while [ ! -e finish ]; do sleep 0.05; done",
        timeout: "60 minutes",
      },
      time.clock,
    );
    await vi.waitFor(() => expect(time.waiting()).toBe(true));
    await time.awake(5);
    await time.asleep(54);
    await time.awake(1);
    await time.asleep(600);
    await time.awake(50);
    await writeFile(join(directory, "finish"), "");
    expect(await running).toMatchObject({ _tag: "Success" });
  });

  it("stops a command that hangs at the timeout, counted in time awake", async () => {
    const { run } = await harness();
    const time = controlledClock();
    let ended = false;
    const running = run(
      { label: "check", script: "sleep 600", timeout: "60 minutes" },
      time.clock,
    ).finally(() => {
      ended = true;
    });
    await vi.waitFor(() => expect(time.waiting()).toBe(true));
    await time.awake(30);
    await time.asleep(54);
    await time.awake(29);
    expect(time.waiting()).toBe(true);
    expect(ended).toBe(false);
    await time.awake(1);
    const result = await running;
    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "sleep" } });
    if (result._tag === "Failure") expect(result.failure.message).toContain("timed out");
  });

  it("tells a failure after a sleep from one without, also right after the computer wakes", async () => {
    const { run, directory } = await harness();
    for (const [minutes, reason] of [
      [0.1, "exit"],
      [16, "sleep"],
    ] as const) {
      const time = controlledClock();
      const running = run(
        {
          label: "check",
          script: "while [ ! -e finish ]; do sleep 0.05; done; rm finish; exit 1",
          timeout: "60 minutes",
        },
        time.clock,
      );
      await vi.waitFor(() => expect(time.waiting()).toBe(true));
      await time.awake(5);
      await time.asleep(minutes);
      await writeFile(join(directory, "finish"), "");
      expect(await running).toMatchObject({ _tag: "Failure", failure: { reason } });
    }
  });

  it.each([
    { what: "a program in the script", script: "sh -c 'kill -KILL $$'; true", crashed: true },
    { what: "the shell itself", script: "kill -SEGV $$", crashed: true },
    { what: "nothing; it fails", script: "exit 1", crashed: false },
    { what: "nothing; it fails with a high code", script: "exit 255", crashed: false },
  ])("tells a crash from a failure when a signal ends $what", async ({ script, crashed }) => {
    const { run } = await harness();
    expect(await run({ label: "check", script })).toMatchObject({
      _tag: "Failure",
      failure: { reason: crashed ? "crash" : "exit" },
    });
  });

  it("resolves tools through Cake's own PATH rather than a login shell's", async () => {
    const { run, logPath } = await harness();
    const expected = (await execFileAsync("/bin/sh", ["-c", "command -v git"])).stdout.trim();
    expect((await run({ label: "create", script: "command -v git" }))._tag).toBe("Success");
    expect(await readFile(logPath, "utf8")).toContain(`${expected}\n`);
  });
});
