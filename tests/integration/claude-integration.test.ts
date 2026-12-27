import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it("Claude finishes delegated worktree tasks, which auto-merge lands and resolves once its own agents have ended, unless they were lost", async () => {
  const home = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
  try {
    const output = join(home, "claude-check.mjs");
    await run(process.execPath, [
      "--input-type=module",
      "--eval",
      `
      import { build } from "esbuild";
      import { serverBuildOptions } from "./scripts/build-server.mjs";
      await build({ ...serverBuildOptions, entryPoints: ["tests/integration/fixtures/claude-backend.ts"], outfile: ${JSON.stringify(output)} });
    `,
    ]);
    const { stdout } = await run(process.execPath, [output], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CAKE_HOME: home,
        CAKE_FAKE_CLAUDE_PROGRAM: join(process.cwd(), "tests/fixtures/fake-claude.ts"),
        PI_CODING_AGENT_DIR: join(home, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
      timeout: 170_000,
    });
    expect(stdout).toContain("claude-backend-ok");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 180_000);
