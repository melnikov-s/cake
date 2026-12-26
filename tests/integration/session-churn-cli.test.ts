import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["scripts/measure-session-churn.ts", ...args], {
    cwd: resolve(import.meta.dirname, "../.."),
    encoding: "utf8",
  });

it("rejects an invalid workload or revision before building or leaving a run directory", async () => {
  const parent = await mkdtemp(join(tmpdir(), "cake-churn-cli-"));
  try {
    for (const args of [
      ["--laps", "0"],
      ["--laps", "1.5"],
      ["--sessions", "3"],
      ["--baseline", "refs/heads/nonexistent-churn-test-ref"],
    ]) {
      const result = cli(...args, "--output", join(parent, "new-run"));
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("build:slim");
    }
    expect(await readdir(parent)).toEqual([]);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it("never overwrites earlier measurements", async () => {
  const existing = await mkdtemp(join(tmpdir(), "cake-churn-previous-"));
  try {
    await writeFile(join(existing, "previous.txt"), "keep");
    const result = cli("--output", existing, "--smoke");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("EEXIST");
    expect(await readdir(existing)).toEqual(["previous.txt"]);
  } finally {
    await rm(existing, { recursive: true, force: true });
  }
});
