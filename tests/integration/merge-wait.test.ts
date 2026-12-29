import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { backendBundle } from "./fixtures/backend-bundle";

const run = promisify(execFile);
const backend = backendBundle("merge-wait-backend");

describe("a delegated session that waits for another one's work", () => {
  let output = "";
  beforeAll(async () => {
    const home = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
    try {
      const { stdout } = await run(process.execPath, [backend()], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CAKE_HOME: home,
          PI_CODING_AGENT_DIR: join(home, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
        timeout: 230_000,
      });
      output = stdout;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 240_000);

  it.each([
    ["merged", "says so, asks for nothing, and goes on once after the merge, also a past one"],
    ["closed", "goes on if the other one closes without merging"],
    ["restarted", "still waits after a restart of Cake, and goes on then"],
  ])("%s: %s", (name) => {
    expect(output.split("\n").filter((line) => line.startsWith(`merge-wait-${name}-`))).toEqual([
      `merge-wait-${name}-ok`,
    ]);
  });
});
