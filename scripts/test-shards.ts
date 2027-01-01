import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Seconds that each slow test file took on GitHub. `pnpm check:github --save-times RUN` renews it. */
const timesFile = "scripts/test-times.json";

/** Files that take less are not saved, and count as this. */
export const leastSavedSeconds = 1;

export const readTimes = (root: string): Record<string, number> =>
  JSON.parse(readFileSync(resolve(root, timesFile), "utf8"));

/** Divides the files into groups that take about equally long. Every file is in exactly one. */
export function divide(
  files: readonly string[],
  times: Readonly<Record<string, number>>,
  count: number,
) {
  const seconds = (file: string) => times[file] ?? leastSavedSeconds;
  const groups = Array.from({ length: count }, () => ({ seconds: 0, files: [] as string[] }));
  const slowestFirst = [...new Set(files)].sort(
    (a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1),
  );
  for (const file of slowestFirst) {
    const group = groups.reduce((least, next) => (next.seconds < least.seconds ? next : least));
    group.files.push(file);
    group.seconds += seconds(file);
  }
  return groups.map((group) => group.files);
}

/** Reads `2/7`. */
export function parseShard(text: string) {
  const [, index, count] = /^(\d+)\/(\d+)$/.exec(text)?.map(Number) ?? [];
  if (!index || !count || index > count) throw new Error(`"${text}" is not a shard such as 2/7.`);
  return { index, count };
}

const specs = (names: string[]) => names.map((name) => `tests/electron/${name}.smoke.spec.ts`);

/** Require native macOS services, Apple Silicon speech, or the Homebrew editor. */
export const macOnlySpecs = specs([
  // Local recognition and speech controls require Apple Silicon.
  "annotation-dictation-streaming",
  "cake-chat-overlay",
  "compact-composer",
  "composer-prompt-post-processing",
  "composer-undo",
  "composer-voice-layout",
  "conversation-mode",
  "dictation",
  "dictation-session-navigation",
  "layout-settings",
  "screen-capture",
  "widget-speech",
  // The fixture opens a real editor using the local Homebrew installation.
  "changeset-branch-point-diff",
  "document-links",
  "file-link",
  "layout-navigation",
  "remote-vscode",
  "session-changes",
  "terminal",
  "theme-tools",
  "vscode-header-safe-area",
  "vscode-rail-autohide",
  "vscode-selection-pills",
  "vscode-server-secret",
  "vscode-source-control",
  "vscode-theme",
  // macOS process, power and application lifecycle APIs.
  "keep-awake",
  "process-use",
  "project-chat-resolve-without-window",
  "resource-monitors",
  "single-instance",
]);

/** Files with macOS assertions also run here, in full, even when Linux can run part of them. */
export const macosTests = [
  "tests/app/services/cake-chats/limitedShell.test.ts",
  "tests/app/services/diagnostics/ProcessUse.test.ts",
  "tests/app/services/electron/AppUpdateChecks.test.ts",
  "tests/app/services/electron/CakeChatOverlayWindow.test.ts",
  "tests/app/services/electron/ScreenCaptureWindow.test.ts",
  "tests/app/services/electron/linked-file-opening.test.ts",
  "tests/app/services/integrations/guarded-claude.test.ts",
  "tests/integration/browser-real-editor.test.ts",
  "tests/integration/selected-text-script.test.ts",
  ...macOnlySpecs,
  ...specs([
    "background-windows",
    "chat-first-navigation",
    "hotkeys",
    "interview-open",
    "message-selection",
    "modifier-tap",
    "project-chat",
    "project-chat-header",
    "queued-messages",
    "screen-capture-hold",
    "screen-capture-routing-compatibility",
    "semantic-review",
    "semantic-review-entry-points",
    "slash-command",
    "transcript-follow",
  ]),
];
