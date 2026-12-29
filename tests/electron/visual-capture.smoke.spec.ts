import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { parseVisualCaptureArguments } from "../../scripts/visual-capture/arguments";
import { captureVisual } from "../../scripts/visual-capture/capture";
import { visualCaptureResultPrefix } from "../../scripts/visual-capture/result";

// Galaxy S22 Ultra CSS viewport probes use the harness's maintained Android
// profile; desktop uses an ordinary non-touch Chromium context.
for (const [width, height] of [
  [412, 915],
  [915, 412],
  [1440, 900],
] as const) {
  for (const state of ["default", "restored-open", "restored-closed", "restored-settings"]) {
    test(`browser entry ${state} at ${width}x${height}`, async () => {
      const outputRoot = await mkdtemp(join(tmpdir(), "cake-sidebar-defaults-"));
      try {
        const result = await captureVisual(
          parseVisualCaptureArguments([
            "browser-sidebar-defaults",
            "--state",
            state,
            "--width",
            String(width),
            "--height",
            String(height),
            "--output",
            join(outputRoot, "sidebar.png"),
            "--no-build",
          ]),
        );
        expect(result.dimensions).toEqual({ width, height });
      } finally {
        await rm(outputRoot, { recursive: true, force: true });
      }
    });
  }
}

for (const [width, height] of [
  [384, 824],
  [824, 384],
] as const) {
  test(`browser phone artifact scrolls without overlapping history at ${width}x${height}`, async () => {
    const outputRoot = await mkdtemp(join(tmpdir(), "cake-phone-artifact-capture-"));
    try {
      const options = parseVisualCaptureArguments([
        "browser-responsive",
        "--state",
        "artifact",
        "--width",
        String(width),
        "--height",
        String(height),
        "--output",
        join(outputRoot, "artifact.png"),
        "--no-build",
      ]);
      // The named scenario checks code/history geometry, scroll reachability,
      // close-to-composer navigation, and reopening the real saved artifact.
      const result = await captureVisual(options);
      expect(result.dimensions).toEqual({ width, height });
    } finally {
      await rm(outputRoot, { recursive: true, force: true });
    }
  });
}

test("captures a highlighted assistant code block from the compiled Electron app", async () => {
  const outputRoot = await mkdtemp(join(tmpdir(), "cake-visual-capture-smoke-output-"));
  const output = join(outputRoot, "assistant-hover.png");
  let isolatedRoot: string | undefined;

  try {
    const options = parseVisualCaptureArguments([
      "assistant-markdown-code",
      "--state",
      "hover",
      "--theme",
      "dark",
      "--width",
      "1000",
      "--height",
      "760",
      "--output",
      output,
      "--no-build",
    ]);
    const result = await captureVisual(options, {
      onTemporaryRoot: (path) => {
        isolatedRoot = path;
      },
    });

    const png = await readFile(output);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(result).toMatchObject({
      schemaVersion: 1,
      scenario: "assistant-markdown-code",
      state: "hover",
      outputPath: output,
      mimeType: "image/png",
      checksum: `sha256:${createHash("sha256").update(png).digest("hex")}`,
    });
    expect(result.dimensions.width).toBeGreaterThan(400);
    expect(result.dimensions.height).toBeGreaterThan(200);
    expect(isolatedRoot).toBeDefined();
    await expect(stat(isolatedRoot!)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(outputRoot, { recursive: true, force: true });
  }
});

// Exercise the supported bundled CLI, not Playwright's direct source importer:
// the scenario graph includes application CSS/raw imports handled by that bundler.
test("the command line captures Project Chat navigation after restoring a Project Session before chat catalog readiness", async () => {
  // It bundles the command and opens Cake. A command stopped by its time limit exits with 0, so
  // the test would report a missing result.
  test.setTimeout(100_000);
  const repository = resolve(import.meta.dirname, "../..");
  const output = test.info().outputPath("project-chat-ready.png");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      join(repository, "scripts/visual-capture/run.mjs"),
      "chat-first-navigation",
      "--state",
      "sessions",
      "--capture",
      "window",
      "--output",
      output,
      "--no-build",
    ],
    { cwd: repository, timeout: 90_000 },
  );

  // The scenario must reach the real Project Chat composer, seeded transcript
  // and Sessions pane before it can publish an image. A visible rail alone
  // previously led to a failed navigation and missing-composer timeout here.
  const line = stdout.split("\n").find((line) => line.startsWith(visualCaptureResultPrefix));
  expect(line).toBeDefined();
  const result = JSON.parse(line!.slice(visualCaptureResultPrefix.length));
  const png = await readFile(output);
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(result).toMatchObject({
    scenario: "chat-first-navigation",
    state: "sessions",
    dimensions: { width: 1280, height: 900 },
    outputPath: output,
    checksum: `sha256:${createHash("sha256").update(png).digest("hex")}`,
  });
  await test.info().attach("Project Chat ready", { path: output, contentType: "image/png" });
});
