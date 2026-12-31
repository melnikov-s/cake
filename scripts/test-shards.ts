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

/**
 * Test files with a part that only macOS runs. GitHub runs everything on Linux, and
 * `pnpm check:github` runs these on this Mac too. `tests/app/github-check.test.ts` fails if a test for macOS is missing here.
 */
export const macosTests = [
  "tests/app/services/cake-chats/limitedShell.test.ts",
  "tests/app/services/diagnostics/ProcessUse.test.ts",
  "tests/app/services/electron/AppUpdateChecks.test.ts",
  "tests/app/services/electron/CakeChatOverlayWindow.test.ts",
  "tests/app/services/electron/ScreenCaptureWindow.test.ts",
  "tests/app/services/integrations/guarded-claude.test.ts",
  "tests/integration/browser-real-editor.test.ts",
  "tests/integration/selected-text-script.test.ts",
];
