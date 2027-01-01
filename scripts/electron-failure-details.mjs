/* global process */
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "@playwright/test";

let closed = 0;

/**
 * Closes an application and keeps what explains a failure, next to the test's trace: the text of
 * each window, which Playwright doesn't record for Electron, and Cake's own logs. The application
 * closes before Playwright knows whether the test failed, so this keeps them for every test. Only
 * runs that throw the rest away ask for it: see .github/workflows/electron-trial.yml.
 */
export async function closeWithDetails(application, cakeHome, close) {
  if (process.env.CAKE_ELECTRON_FAILURE_DETAILS !== "1") return close();
  const directory = detailsDirectory();
  if (!directory) return close();
  // What can't be read must not fail a test.
  await Promise.allSettled(
    application.windows().map(async (page, index) => {
      const text = await page.locator("body").ariaSnapshot({ timeout: 2_000 });
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, `window-${index + 1}.yml`), text);
    }),
  );
  try {
    return await close();
  } finally {
    if (cakeHome)
      await cp(join(cakeHome, "logs"), join(directory, "logs"), { recursive: true }).catch(
        () => undefined,
      );
  }
}

/** Undefined outside a test, where nothing collects the files. */
function detailsDirectory() {
  try {
    return test.info().outputPath(`cake-${++closed}`);
  } catch {
    return undefined;
  }
}
