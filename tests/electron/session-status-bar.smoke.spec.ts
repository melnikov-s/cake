import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { visualCaptureResultPrefix } from "../../scripts/visual-capture/result";

// The scenario itself asserts one line, overflow, keyboard reach and complete tooltip values.
for (const [state, width] of [
  ["default", 1280],
  ["link", 760],
  ["long-tooltip", 760],
  ["worktree", 760],
  ["local", 1280],
] as const) {
  test(`session statuses share the bar above the composer: ${state} at ${width}px`, async ({}, testInfo) => {
    test.setTimeout(60_000);
    const repository = resolve(import.meta.dirname, "../..");
    const output = testInfo.outputPath(`session-status-${state}-${width}.png`);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        join(repository, "scripts/visual-capture/run.mjs"),
        "remote-workspace-session",
        "--state",
        state,
        "--width",
        String(width),
        "--output",
        output,
        "--no-build",
      ],
      { cwd: repository, timeout: 50_000 },
    );
    const line = stdout.split("\n").find((line) => line.startsWith(visualCaptureResultPrefix));
    expect(line).toBeDefined();
    expect(JSON.parse(line!.slice(visualCaptureResultPrefix.length))).toMatchObject({
      scenario: "remote-workspace-session",
      state,
      outputPath: output,
    });
    await testInfo.attach("Session statuses", { path: output, contentType: "image/png" });
  });
}
