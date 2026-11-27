import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const exec = promisify(execFile);

it("production backend applies a recorded Project folder change before loading state", async () => {
  const root = await mkdtemp(join(process.cwd(), ".repoint-startup-test-"));
  try {
    const output = join(root, "repoint-check.mjs");
    await exec(process.execPath, [
      "--input-type=module",
      "--eval",
      `import { build } from "esbuild"; import { serverBuildOptions } from "./scripts/build-server.mjs"; await build({ ...serverBuildOptions, entryPoints: ["tests/integration/fixtures/repoint-backend.ts"], outfile: ${JSON.stringify(output)} });`,
    ]);
    const { stdout } = await exec(process.execPath, [output], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CAKE_HOME: root,
        PI_CODING_AGENT_DIR: join(root, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
      timeout: 30_000,
    });
    const line = stdout.split("\n").find((entry) => entry.includes("repoint-fixture-result"));
    const result = JSON.parse(line ?? "{}");
    expect(result.projects).toEqual([result.expected]);
    expect(result.allowed).toBe(true);
    expect(result.oldAllowed).toBe(false);
    expect(result.sessions).toEqual(["root-session"]);
    expect(result.pending).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
