import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
it.each([
  "lifecycle",
  "handoff",
  "subject-handoff",
  "my-sessions",
  "default-sessions",
  "chosen-sessions",
  "pi-parent",
  "scripted-parent",
  "worker-explicit",
  "worker-default",
  "worker-specific",
  "worker-inherit",
  "worker-missing",
])(
  "production integration sessions: %s",
  async (scenario) => {
    const home = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
    try {
      const output = join(home, "integration-check.mjs");
      await run(process.execPath, [
        "--input-type=module",
        "--eval",
        `
      import { build } from "esbuild";
      import { serverBuildOptions } from "./scripts/build-server.mjs";
      await build({ ...serverBuildOptions, entryPoints: ["tests/integration/fixtures/integration-acceptance-backend.ts"], outfile: ${JSON.stringify(output)} });
    `,
      ]);
      const { stdout } = await run(process.execPath, [output, scenario], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CAKE_HOME: home,
          CAKE_SCRIPTED_DIRECTORY: home,
          PI_CODING_AGENT_DIR: join(home, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
        timeout: 50_000,
      });
      expect(stdout).toContain(`integration-acceptance-ok ${scenario}`);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
  60_000,
);
