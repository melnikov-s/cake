import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { backendBundle } from "./fixtures/backend-bundle";

const run = promisify(execFile);
const backend = backendBundle("image-generation-backend");

describe("images.generate", () => {
  let output = "";
  beforeAll(async () => {
    const home = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
    try {
      const { stdout } = await run(process.execPath, [backend()], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CAKE_HOME: home,
          CAKE_FAKE_CLAUDE_PROGRAM: join(process.cwd(), "tests/fixtures/fake-claude.ts"),
          CAKE_FAKE_CODEX_PROGRAM: join(process.cwd(), "tests/fixtures/fake-codex.ts"),
          PI_CODING_AGENT_DIR: join(home, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
        timeout: 170_000,
      });
      output = stdout;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 180_000);

  it.each([
    ["pi", "a Claude session gets images through Pi, and a choice saved earlier still works"],
    ["off", "refuses Codex while it is off, says so, and starts nothing else instead"],
    ["codex", "a Claude session and a permanent chat get images through Codex while it is on"],
    ["failing", "says why an image failed and who else can make one, without a second try"],
    ["no-agent", "a Claude session uses the model of an integration without an agent"],
    ["restart", "the images can still be shown after a restart of Cake"],
  ])("%s: %s", (name) => {
    expect(output.split("\n").filter((line) => line.startsWith(`image-${name}-`))).toEqual([
      `image-${name}-ok`,
    ]);
  });
});
