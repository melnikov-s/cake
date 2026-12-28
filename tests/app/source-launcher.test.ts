import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { superviseCake, type CakeLaunch } from "../../scripts/source-launcher.mjs";

/** The launcher with Cakes that do what the test says. */
function launcher() {
  const starts: {
    directory: string;
    launch: CakeLaunch;
    process: EventEmitter & {
      stderr: EventEmitter;
      kill: (signal: string) => void;
      send: (message: { readonly type: string }) => void;
    };
  }[] = [];
  const cake = superviseCake({
    directory: "/first",
    startTimeoutMs: 1_000,
    exitTimeoutMs: 500,
    spawn: (directory, launch) => {
      const process = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        kill: vi.fn((signal: string) => void process.emit("exit", null, signal)),
        send: vi.fn(),
      });
      starts.push({ directory, launch, process });
      return process;
    },
  });
  const latest = () => starts.at(-1)!;
  return {
    done: cake.done,
    stop: cake.stop,
    starts,
    latest,
    async restart(directory: string, handoff: unknown = {}) {
      latest().process.emit("message", { type: "cake:restart", directory, handoff });
      latest().process.emit("exit", 0, null);
      await vi.advanceTimersByTimeAsync(0);
    },
    async exit(code: number) {
      latest().process.emit("exit", code, null);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("ends with Cake, and passes its exit code on", async () => {
  const { done, exit, starts } = launcher();
  expect(starts).toMatchObject([{ directory: "/first", launch: { trial: false } }]);
  await exit(3);
  expect(await done).toBe(3);
});

it("starts the next build with what Cake handed over, and keeps it once it has started", async () => {
  const { done, restart, exit, latest, starts } = launcher();
  await restart("/second", { sharing: { port: 1 } });
  expect(latest()).toMatchObject({
    directory: "/second",
    launch: { trial: true, handoff: { sharing: { port: 1 } } },
  });
  expect(latest().launch.acknowledges).toBe(true);
  expect(latest().process.send).not.toHaveBeenCalled();
  latest().process.emit("message", { type: "cake:started" });
  expect(latest().process.send).toHaveBeenCalledWith(
    { type: "cake:accepted" },
    expect.any(Function),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(latest().process.kill).not.toHaveBeenCalled();
  // A crash later on is not a failed update.
  await exit(1);
  expect(await done).toBe(1);
  expect(starts).toHaveLength(2);
});

it("returns to the previous build when the new one stops at its start, and says why", async () => {
  const { restart, exit, latest } = launcher();
  await restart("/second", { sharing: { port: 1 } });
  latest().process.stderr.emit("data", "Error: broken\n");
  await exit(1);
  expect(latest()).toMatchObject({
    directory: "/first",
    launch: {
      trial: false,
      handoff: { sharing: { port: 1 } },
      failure: {
        message: "The new version stopped while it was starting.",
        details: "Error: broken",
      },
    },
  });
});

it("returns to the previous build when the new one never says that it started", async () => {
  const { restart, latest } = launcher();
  await restart("/second");
  const { process } = latest();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(process.kill).toHaveBeenCalledWith("SIGKILL");
  expect(latest()).toMatchObject({
    directory: "/first",
    launch: { failure: { message: "The new version did not start within 1 seconds." } },
  });
});

it("ends when the user quits a new build while it starts", async () => {
  const { done, restart, exit, starts } = launcher();
  await restart("/second");
  await exit(0);
  expect(await done).toBe(0);
  expect(starts).toHaveLength(2);
});

it("restarts a Cake that gets stuck while it quits", async () => {
  const { latest } = launcher();
  const { process } = latest();
  process.emit("message", { type: "cake:restart", directory: "/second", handoff: {} });
  await vi.advanceTimersByTimeAsync(500);
  expect(process.kill).toHaveBeenCalledWith("SIGKILL");
  expect(latest().directory).toBe("/second");
});

it("starts nothing more when the terminal stops it", async () => {
  const { done, restart, stop, starts } = launcher();
  await restart("/second");
  stop("SIGTERM");
  expect(await done).toBe(1);
  expect(starts).toHaveLength(2);
});

it("still restarts after the user kept Cake open when the terminal asked it to stop", async () => {
  const { restart, stop, latest } = launcher();
  latest().process.kill = vi.fn();
  stop("SIGINT");
  await restart("/second");
  expect(latest().directory).toBe("/second");
});

it("does not accept a build which it already gave up", async () => {
  const { restart, latest } = launcher();
  await restart("/second");
  const { process } = latest();
  vi.mocked(process.kill).mockImplementation(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  // Sent just before the signal arrived.
  process.emit("message", { type: "cake:started" });
  process.emit("exit", null, "SIGKILL");
  await vi.advanceTimersByTimeAsync(0);
  expect(process.send).not.toHaveBeenCalled();
  expect(latest()).toMatchObject({ directory: "/first", launch: { trial: false } });
});
