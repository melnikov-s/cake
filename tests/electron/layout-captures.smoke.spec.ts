import { readFile } from "node:fs/promises";
import { parseVisualCaptureArguments } from "../../scripts/visual-capture/arguments";
import { captureVisual } from "../../scripts/visual-capture/capture";
import { expect, test } from "./fixtures/shared-cake";

test.describe.configure({ mode: "parallel" });

type Theme = "light" | "dark";
type Capture = readonly [state: string, theme: Theme, width: number, height?: number];

/**
 * Named visual-capture scenarios. Each one checks real geometry, hit targets and navigation while
 * it prepares the state, and fails the capture when a check fails.
 */
const scenarios: ReadonlyArray<{
  readonly name: string;
  readonly checks: string;
  readonly window?: boolean;
  readonly captures: readonly Capture[];
}> = [
  {
    name: "activity-worktree",
    checks: "the activity button is in the message box of a worktree session",
    captures: [
      ["default", "light", 1280],
      ["open", "dark", 1280],
    ],
  },
  {
    name: "assistant-markdown-table",
    checks: "table actions stay painted across scroll and hover changes",
    captures: [
      ["default", "dark", 1024, 900],
      ["default", "light", 760, 900],
    ],
  },
  {
    name: "conversation-identity",
    checks: "the chat header names the conversation below centered title-bar controls",
    window: true,
    captures: [
      ["project-chat", "dark", 1440, 784],
      ["long-title", "dark", 1280, 784],
      ["long-title", "dark", 760, 784],
      ["short-title", "dark", 1280, 784],
      ["browser", "dark", 960, 784],
      ["global-chat", "dark", 960, 784],
    ],
  },
  {
    name: "project-thumbnails",
    checks: "project artwork keeps its size",
    window: true,
    captures: [
      ["expanded", "light", 1280, 800],
      ["compact", "dark", 1280, 800],
      ["compact", "light", 760, 800],
    ],
  },
  {
    name: "interface-icons",
    checks: "icons keep one size and hierarchy",
    window: true,
    captures: [
      ["todos", "light", 1280, 800],
      ["todos", "dark", 760, 800],
      ["sessions", "light", 760, 800],
      ["terminal", "dark", 760, 800],
      ["actions", "light", 1280, 800],
      ["actions", "dark", 1280, 800],
    ],
  },
  ...([0, 7, 12, "large"] as const).map((count) => ({
    name: `numbered-icon-buttons-${count}`,
    checks: "numbered icon buttons keep their size and count",
    captures: [
      ["default", "light", 1280],
      ["default", "dark", 1280],
      ...(count === 7 ? ([["hover", "dark", 760]] as const) : []),
      ...(count === "large" ? ([["focus", "dark", 760]] as const) : []),
    ] satisfies Capture[],
  })),
  {
    name: "report-headers",
    checks: "report headers keep one line beside their status and controls",
    captures: [
      ["completed", "dark", 1000, 760],
      ["completed", "light", 820, 760],
      ["failed", "dark", 820, 760],
      ["failed-start", "light", 760, 760],
      ["aborted", "dark", 760, 760],
      ["queued", "light", 820, 760],
      ["running", "dark", 820, 760],
      ["collapsed", "dark", 760, 760],
      ["collapsed", "dark", 1280, 760],
      ["collapsed-expecting", "dark", 760, 760],
    ],
  },
  {
    name: "session-update-reports",
    checks: "response headings share gutters",
    captures: ["default", "expanded", "note"].flatMap((state): Capture[] => [
      [state, "dark", 1024, 1000],
      [state, "light", 760, 1000],
    ]),
  },
  {
    name: "session-header-title",
    checks: "session titles shorten beside working controls",
    captures: [
      ["long-title", "dark", 800, 760],
      ["long-title", "light", 1440, 760],
      ["short-title", "light", 1000, 760],
      ["long-subagent-title", "light", 1024, 760],
      ["long-subagent-title", "dark", 800, 760],
      ["project-chat", "light", 1024, 760],
      ["project-chat", "light", 800, 760],
    ],
  },
  {
    name: "remote-workspace-session",
    checks: "session statuses share one line above the composer",
    captures: [
      ["default", "dark", 1280],
      ["link", "dark", 760],
      ["long-tooltip", "dark", 760],
      ["worktree", "dark", 760],
      ["local", "dark", 1280],
    ],
  },
  {
    name: "session-update-spacing",
    checks: "session updates have compact aligned controls",
    captures: [
      ["default", "light", 1024, 700],
      ["default", "dark", 1024, 700],
      ["narrow", "light", 760, 700],
      ["narrow", "dark", 760, 700],
    ],
  },
  {
    name: "compact-session-reports",
    checks: "session reports have compact aligned controls",
    captures: [
      ["default", "light", 1024, 700],
      ["narrow", "dark", 760, 700],
    ],
  },
];

for (const { name, checks, window = false, captures } of scenarios)
  for (const [state, theme, width, height] of captures)
    test(`${checks}: ${name} ${state} at ${width}px (${theme})`, async ({
      sharedCake,
    }, testInfo) => {
      test.setTimeout(120_000);
      const output = testInfo.outputPath("capture.png");
      const result = await captureVisual(
        parseVisualCaptureArguments([
          name,
          ...["--state", state, "--theme", theme, "--width", String(width)],
          ...(height ? ["--height", String(height)] : []),
          ...(window ? ["--capture", "window"] : []),
          ...["--output", output, "--no-build"],
        ]),
        { launch: (options) => sharedCake.launch(options ?? {}) },
      );
      expect(result).toMatchObject({ scenario: name, state, outputPath: output });
      if (window) expect(result.dimensions).toEqual({ width, height });
      expect((await readFile(output)).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      await testInfo.attach(name, { path: output, contentType: "image/png" });
    });
