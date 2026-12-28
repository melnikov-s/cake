import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  previousBuildMayReturn,
  readSourceLaunch,
  sourceLaunch,
  startsUpdate,
} from "../../../src/main/source-launch";

let build: string;
beforeEach(() => {
  build = mkdtempSync(join(tmpdir(), "cake-source-launch-"));
  writeFileSync(join(build, "source-build.json"), JSON.stringify({ commit: "abc", mode: "slim" }));
});
afterEach(() => rmSync(build, { recursive: true, force: true }));

const launched = (process: Partial<NodeJS.Process> = {}) =>
  ({
    env: {
      CAKE_SOURCE_LAUNCH: JSON.stringify({
        root: "/cake",
        builds: "/builds",
        directory: "/run",
        trial: false,
      }),
    },
    connected: true,
    send: vi.fn(() => true),
    ...process,
  }) as unknown as NodeJS.Process;

it("knows the checkout and the commit of a Cake that the launcher started", () => {
  const process = launched();
  readSourceLaunch(process, build);
  expect(sourceLaunch(false)).toMatchObject({
    root: "/cake",
    build: { commit: "abc", mode: "slim" },
  });
  // A Cake that an agent starts from this one must not think that it can update.
  expect(process.env.CAKE_SOURCE_LAUNCH).toBeUndefined();
  expect(sourceLaunch(false)?.send({ type: "cake:restart" })).toBe(true);
  expect(process.send).toHaveBeenCalledWith({ type: "cake:restart" });
});

it("offers no updates in a packaged app", () => {
  readSourceLaunch(launched(), build);
  expect(sourceLaunch(true)).toBeUndefined();
});

it.each([
  ["nothing can start it again", { send: undefined }],
  ["another program started it", { env: {} }],
])("offers no updates when %s", (_case, process) => {
  readSourceLaunch(launched(process), build);
  expect(sourceLaunch(false)).toBeUndefined();
});

it("offers no updates for a build without a commit", () => {
  readSourceLaunch(launched(), join(build, "missing"));
  expect(sourceLaunch(false)).toBeUndefined();
});

/** Starts as an update, with a launcher that the test plays. */
function trial(launch: { acknowledges?: boolean } = { acknowledges: true }) {
  const process = Object.assign(new EventEmitter(), {
    env: {
      CAKE_SOURCE_LAUNCH: JSON.stringify({
        root: "/cake",
        builds: "/builds",
        directory: "/builds/new",
        trial: true,
        ...launch,
      }),
    },
    connected: true,
    send: vi.fn(() => true),
  });
  readSourceLaunch(process as unknown as NodeJS.Process, build);
  const update = sourceLaunch(false)!;
  return { process, update };
}

it("counts an update as accepted only once the launcher says so", async () => {
  const { process, update } = trial();
  expect(startsUpdate()).toBe(true);
  const accepted = vi.fn();
  const started = update.started().then(accepted);
  expect(process.send).toHaveBeenCalledWith({ type: "cake:started" });
  process.emit("message", { type: "something else" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(accepted).not.toHaveBeenCalled();
  process.emit("message", { type: "cake:accepted" });
  await started;
  expect(accepted).toHaveBeenCalledWith(true);
  // The channel may close now.
  expect(process.eventNames()).toEqual([]);
  // The next start could still choose the previous build.
  expect(previousBuildMayReturn()).toBe(true);
  update.settled();
  expect(previousBuildMayReturn()).toBe(false);
});

it.each([
  ["the launcher ends before it answers", { acknowledges: true }, true],
  ["the launcher was gone already", { acknowledges: true }, false],
  ["the launcher is from before answers existed", {}, true],
])("does not count an update as accepted when %s", async (_case, launch, connected) => {
  const { process, update } = trial(launch);
  process.connected = connected;
  const started = update.started();
  process.emit("disconnect");
  expect(await started).toBe(false);
  expect(previousBuildMayReturn()).toBe(true);
});

it("needs no answer when this is not an update", async () => {
  readSourceLaunch(launched(), build);
  expect(previousBuildMayReturn()).toBe(true);
  expect(await sourceLaunch(false)?.started()).toBe(true);
  sourceLaunch(false)?.settled();
  expect(previousBuildMayReturn()).toBe(false);
  // Without a launcher there is no other build.
  readSourceLaunch(launched({ env: {} }), build);
  expect(previousBuildMayReturn()).toBe(false);
});
