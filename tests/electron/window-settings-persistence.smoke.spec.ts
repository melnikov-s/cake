import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { windowState } from "../fixtures/window-state";
import { openSettings } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

for (const action of ["close", "quit"] as const) {
  test(`persists a settings edit immediately before native ${action} and restores it on relaunch`, async () => {
    test.setTimeout(90_000);
    const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-window-settings-"));
    const userData = join(temporaryRoot, "user-data");
    const project = join(temporaryRoot, "project");
    const cakeHome = join(temporaryRoot, "cake-home");
    await Promise.all([
      mkdir(userData, { recursive: true }),
      mkdir(project, { recursive: true }),
      mkdir(join(cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(join(userData, "window-state.json"), windowState({ project }));
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: project,
            name: "Fixture",
            addedAt: new Date(0).toISOString(),
            lastOpenedAt: new Date(0).toISOString(),
          },
        ],
      }),
    );
    const launch = () =>
      electron.launch({
        args: [repositoryRoot],
        cwd: repositoryRoot,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_ELECTRON_USER_DATA: userData,
          CAKE_HOME: cakeHome,
          PI_CODING_AGENT_DIR: join(temporaryRoot, "pi-agent"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
    let application = await launch();
    try {
      const page = await application.firstWindow();
      // Launch always starts in global Cake Chat (40566199).
      await expect(
        page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await openSettings(page);
      await page.getByRole("button", { name: /^Appearance/ }).click();
      // Native mode control, not direct Store mutation.
      await page.getByRole("button", { name: "Dark", exact: true }).click();
      await page.getByRole("switch", { name: "Dynamic Theme" }).click();
      // Persist both edits: the default end time isn't a stored user choice.
      await page.getByLabel("Dark starts").fill("07:05");
      await page.getByLabel("Dark ends").fill("07:05");
      await page.getByRole("switch", { name: "Blinders Mode" }).click();
      const closed =
        action === "quit" ? application.waitForEvent("close") : page.waitForEvent("close");
      await application
        .evaluate(({ app, BrowserWindow }, operation) => {
          const window = BrowserWindow.getAllWindows().find(
            (candidate) => !candidate.isDestroyed(),
          );
          if (window?.isVisible()) throw new Error("Persistence smoke window must stay hidden");
          if (operation === "quit") app.quit();
          else window?.close();
        }, action)
        .catch((error: unknown) => {
          // Quitting can close the debugging transport before evaluate's receipt.
          if (action !== "quit") throw error;
        });
      await closed;
      const { appearance } = JSON.parse(
        await readFile(join(cakeHome, "state", "appearance.json"), "utf8"),
      );
      expect(appearance.values).toMatchObject({
        theme: "dark",
        dynamicThemeEnabled: true,
        darkStart: "07:05",
        darkEnd: "07:05",
        blindersEnabled: true,
      });
      if (action === "close") await application.close();
      application = await launch();
      const restored = await application.firstWindow();
      // Relaunch never restores the covering Settings surface; reopen it from the rail.
      await openSettings(restored);
      await restored.getByRole("button", { name: /^Appearance/ }).click();
      await expect(restored.getByRole("button", { name: "Dark", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(restored.getByRole("switch", { name: "Blinders Mode" })).toBeChecked();
      const dynamic = restored.getByRole("switch", { name: "Dynamic Theme" });
      await expect(dynamic).toBeChecked();
      await expect(restored.getByLabel("Dark starts")).toHaveValue("07:05");
      await expect(restored.getByLabel("Dark ends")).toHaveValue("07:05");
      await expect(restored.locator("html")).toHaveAttribute("data-theme", "light");
      await dynamic.click();
      await expect(restored.locator("html")).toHaveAttribute("data-theme", "dark");
    } finally {
      await application.close().catch(() => undefined);
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });
}
