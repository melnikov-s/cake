import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { backendBundle } from "./fixtures/backend-bundle";

const run = promisify(execFile);
const backend = backendBundle("integration-acceptance-backend");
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
      const { stdout } = await run(process.execPath, [backend(), scenario], {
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
