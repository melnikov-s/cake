import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import electronBinary from "electron";

const repositoryRoot = resolve(import.meta.dirname, "../..");

/** Launches a bare second Cake process against the same profile and reports its exit code. */
function launchSecondInstance(env: NodeJS.ProcessEnv) {
  return new Promise<number | null>((resolveExit, reject) => {
    const child = spawn(electronBinary, [repositoryRoot], {
      cwd: repositoryRoot,
      env,
      stdio: "ignore",
    });
    // test-time: watchdog — Kill the second Electron instance if it fails to exit.
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("The second Cake instance did not exit"));
    }, 20_000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      resolveExit(code);
    });
  });
}

test("a second launch on the same profile exits and hands its window request to the primary", async () => {
  test.setTimeout(90_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-single-instance-"));
  const env = {
    ...process.env,
    CAKE_ELECTRON_SMOKE: "1",
    CAKE_ELECTRON_USER_DATA: join(temporaryRoot, "user-data"),
    CAKE_HOME: join(temporaryRoot, "cake-home"),
    PI_CODING_AGENT_DIR: join(temporaryRoot, "cake-home", "pi"),
    PI_CODING_AGENT_SESSION_DIR: "",
  };
  const application = await electron.launch({ args: [repositoryRoot], cwd: repositoryRoot, env });

  const expectBackgroundWindows = async () => {
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every(
            (window) => !window.isVisible() && !window.isFocused(),
          ),
        ),
      )
      .toBe(true);
  };

  try {
    const page = await application.firstWindow();
    // Every launch starts in global Cake Chat (40566199).
    await expect(
      page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expectBackgroundWindows();

    // The primary owns the profile: a second launch exits cleanly without opening anything.
    expect(await launchSecondInstance(env)).toBe(0);
    expect(application.windows()).toHaveLength(1);
    await expectBackgroundWindows();

    if (process.platform !== "darwin") return;
    // macOS keeps the process alive without windows; a second launch is how the user gets
    // the window back instead of a second process sharing (and corrupting) the profile.
    await page.close();
    await expect.poll(() => application.windows().length).toBe(0);
    const reopened = application.waitForEvent("window");
    expect(await launchSecondInstance(env)).toBe(0);
    await expect(
      (await reopened).getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expectBackgroundWindows();
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
