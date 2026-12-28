import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, it } from "vitest";

const run = promisify(execFile);
let output = "";

beforeAll(async () => {
  const home = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
  try {
    const program = join(home, "claude-check.mjs");
    await run(process.execPath, [
      "--input-type=module",
      "--eval",
      `
      import { build } from "esbuild";
      import { serverBuildOptions } from "./scripts/build-server.mjs";
      await build({ ...serverBuildOptions, entryPoints: ["tests/integration/fixtures/claude-background-backend.ts"], outfile: ${JSON.stringify(program)} });
    `,
    ]);
    ({ stdout: output } = await run(process.execPath, [program], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CAKE_HOME: home,
        CAKE_FAKE_CLAUDE_PROGRAM: join(process.cwd(), "tests/fixtures/fake-claude.ts"),
        PI_CODING_AGENT_DIR: join(home, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
      timeout: 590_000,
    }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 600_000);

it.each([
  ["no-report", "sends no reply yet"],
  ["no-request", "asks the user for nothing"],
  ["status", "is shown as waiting to agents"],
  ["readiness", "is accepted as ready in the turn that resumes it"],
  ["resumed", "lands with the report of that turn"],
  ["quick", "goes on in a late turn if the command ended within the first one"],
  ["settling", "goes on in a late turn if the command ended while the first one settled"],
  ["late", "goes on in a turn that begins long after the command ended"],
  ["chained", "is accepted as ready after several turns of Claude's own, one with a report in it"],
  ["failing", "fails, and never lands, if the turn that resumes it fails"],
  ["interrupted", "never lands if the turn that resumes it is interrupted"],
  ["crashed", "fails, and never lands, if Claude Code crashes in the turn that resumes it"],
  ["ended", "is finished if the command ends and nothing resumes it"],
  ["lost", "is finished, but no longer ready, if Claude Code crashes"],
  ["before-restart", "is unfinished until Cake quits"],
  ["restarted", "is finished, but no longer ready, after a restart of Cake"],
  ["served", "is finished once Claude Code has ended a server at its time limit"],
  ["unsaid", "goes on in a late turn also if Claude Code doesn't tell its state"],
  [
    "silent",
    "fails visibly, and never lands, if nothing tells whether a turn follows a time limit",
  ],
  ["vanished", "fails visibly, and never lands, if its server is gone without a word"],
  ["cut", "takes no turn if it is stopped between the end of its server and that turn"],
  ["unheard", "takes no turn then either if Claude Code doesn't answer the Stop"],
  ["halted", "is stopped by the user together with its command"],
  ["dismissed", "is stopped by the user together with its agent"],
  ["resolved", "can be resolved, and then no longer waits"],
  ["revoked", "never lands if it is stopped after it declared readiness"],
  ["joined", "goes on after another message, and still lands"],
])("a delegated task whose command goes on after its turn: %s %s", (name) => {
  const lines = output.split("\n").filter((line) => line.startsWith(`background-${name}-`));
  expect(lines).toEqual([`background-${name}-ok`]);
});
