import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readSourceLaunch, sourceLaunch } from "../../../src/main/source-launch";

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
  expect(sourceLaunch(false)?.send({ type: "cake:started" })).toBe(true);
  expect(process.send).toHaveBeenCalledWith({ type: "cake:started" });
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
