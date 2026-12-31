import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import { readStateDocument } from "../helpers/state-document";

const repositoryRoot = resolve(import.meta.dirname, "../..");

for (const theme of ["light", "dark"] as const) {
  test(`left toolbar five modes, accessible disclosure and stable workspace (${theme})`, async () => {
    test.setTimeout(240_000);
    const temporary = await mkdtemp(join(tmpdir(), "cake-toolbar-"));
    const userData = join(temporary, "user-data");
    const cakeHome = join(temporary, "cake-home");
    const project = join(temporary, "project");
    await Promise.all(
      [userData, project, join(cakeHome, "state"), resolve(".visual-captures")].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme }));
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: project,
              name: "Toolbar fixture",
              addedAt: new Date(0).toISOString(),
              lastOpenedAt: new Date(0).toISOString(),
            },
          ],
        },
      }),
    );
    const application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(temporary, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      await page.emulateMedia({ reducedMotion: "reduce" });
      const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
      const workspace = page.locator('[data-slot="workspace"]');
      const surface = page.locator('[data-slot="workspace-surface"]');
      const edge = page.locator('[data-slot="project-rail-edge"]');
      const composer = page.getByRole("combobox", { name: /^Message/ }).first();
      await expect(composer).toBeVisible({ timeout: 20_000 });
      const width = async () => (await rail.boundingBox())?.width ?? 0;
      const screenshot = async (name: string) =>
        page.screenshot({
          path: resolve(`.visual-captures/left-toolbar-rebased-${theme}-${name}.png`),
          animations: "disabled",
        });
      const revealAtEdge = async () => {
        const bounds = (await edge.boundingBox())!;
        await page.mouse.move(1, bounds.y + 100);
      };
      const settings = async () => {
        if (!(await rail.isVisible())) await revealAtEdge();
        await rail.getByRole("button", { name: "Settings", exact: true }).click();
        await page.getByRole("button", { name: /^Appearance/ }).click();
        await expect(page.getByLabel("Layout", { exact: true })).toBeVisible();
      };
      const back = async () => {
        await page.getByRole("button", { name: "Back to chat", exact: true }).click();
        await composer.focus();
        await page.mouse.move(600, 200);
      };
      await expect.poll(width).toBe(54);
      await expect(rail).toHaveAttribute("data-expanded", "false");
      const initialBounds = await workspace.boundingBox();
      await rail.hover();
      await expect.poll(width).toBe(240);
      expect(await workspace.boundingBox()).toEqual(initialBounds);
      await expect(rail).toHaveAttribute("data-expanded", "true");
      await screenshot("off-dynamic");
      await settings();
      await screenshot("settings");

      for (const layout of ["full", "slim"] as const) {
        await page.getByLabel("Layout", { exact: true }).selectOption(layout);
        await back();
        await expect.poll(width).toBe(layout === "full" ? 240 : 54);
        const before = await workspace.boundingBox();
        await rail.getByRole("button", { name: "Add project", exact: true }).hover();
        await expect.poll(width).toBe(layout === "full" ? 240 : 54);
        await expect(rail).toHaveAttribute("data-expanded", String(layout === "full"));
        // Add project is an icon-only + on the Projects heading in both widths.
        await expect(page.getByRole("tooltip").filter({ hasText: "Add project" })).toBeVisible();
        if (layout === "full")
          // Content rows use regular weight; only the selected row is medium.
          await expect(
            rail
              .getByRole("button", { name: "Settings", exact: true })
              .locator('[data-slot="icon-button-label"]'),
          ).toHaveCSS("font-weight", "400");
        expect(await workspace.boundingBox()).toEqual(before);
        await screenshot(`off-${layout}`);
        await settings();
      }
      // Remember Dynamic, independently of the auto-hidden Full/Slim choice.
      await page.getByLabel("Layout", { exact: true }).selectOption("dynamic");
      await page.getByRole("switch", { name: "Auto-hide", exact: true }).click();
      await expect(page.getByLabel("Layout", { exact: true })).toHaveValue("full");
      await expect(page.getByRole("option", { name: "Dynamic", exact: true })).toBeDisabled();
      await screenshot("settings-auto-hide");
      for (const layout of ["full", "slim"] as const) {
        await page.getByLabel("Layout", { exact: true }).selectOption(layout);
        await back();
        await expect.poll(width).toBe(0);
        const before = await workspace.boundingBox();
        expect(before?.x).toBe(0);
        const edgeBounds = (await edge.boundingBox())!;
        expect((await surface.boundingBox())?.x).toBeLessThanOrEqual(edgeBounds.width);
        await expect(
          page.getByRole("button", { name: "Show left toolbar", exact: true }),
        ).toHaveCount(0);
        // The old button's center now belongs to the workspace, not a hidden control.
        expect(
          await page.evaluate((y) => {
            const hit = document.elementFromPoint(14, y);
            return Boolean(
              hit?.closest('[data-slot="workspace-surface"]') && !hit.closest("button"),
            );
          }, edgeBounds.y + 14),
        ).toBe(true);
        await screenshot(`hidden-${layout}`);
        const scroll = await workspace.evaluate((element) =>
          [...element.querySelectorAll("*")].map((node) => node.scrollTop),
        );
        await revealAtEdge();
        await expect.poll(width).toBe(layout === "full" ? 240 : 54);
        await screenshot(`on-${layout}`);
        expect(await workspace.boundingBox()).toEqual(before);
        expect(
          await workspace.evaluate((element) =>
            [...element.querySelectorAll("*")].map((node) => node.scrollTop),
          ),
        ).toEqual(scroll);
        await page.mouse.move(600, 200);
        await expect.poll(width).toBe(0);
        // Sequential keyboard focus reveals the panel; Escape returns to the prior control.
        const chatMode = page.getByRole("button", { name: "Main", exact: true });
        await chatMode.focus();
        await page.keyboard.press("Shift+Tab");
        await expect(rail.locator(":focus")).toHaveCount(1);
        await expect.poll(width).toBe(layout === "full" ? 240 : 54);
        await page.keyboard.press("Escape");
        await expect(chatMode).toBeFocused();
        await expect.poll(width).toBe(0);
        await revealAtEdge();
        const sharing = rail.getByRole("button", { name: /^Browser sharing:/ });
        await sharing.click();
        const popup = page.getByRole("dialog", { name: "Browser sharing", exact: true });
        await expect(popup).toBeVisible();
        await popup.hover();
        await expect.poll(width).toBe(layout === "full" ? 240 : 54);
        await page.keyboard.press("Escape");
        await expect(popup).toHaveCount(0);
        await expect(sharing).toBeFocused();
        await expect.poll(width).toBe(layout === "full" ? 240 : 54);
        await page.keyboard.press("Escape");
        await expect.poll(width).toBe(0);
        await settings();
      }
      await page.mouse.move(600, 200);
      await page.reload();
      await expect(composer).toBeVisible({ timeout: 20_000 });
      // The first frame can still show the default rail while the saved
      // auto-hide preference is being applied. Reveal the restored rail.
      await expect(rail).toHaveAttribute("data-auto-hide", "true");
      await expect.poll(width).toBe(0);
      await settings();
      await expect(page.getByRole("switch", { name: "Auto-hide", exact: true })).toBeChecked();
      await expect(page.getByLabel("Layout", { exact: true })).toHaveValue("slim");
      await page.getByRole("switch", { name: "Auto-hide", exact: true }).click();
      await expect(page.getByLabel("Layout", { exact: true })).toHaveValue("dynamic");
      await expect
        .poll(
          async () =>
            (await readStateDocument(join(cakeHome, "state", "application.json"))).data.leftToolbar,
        )
        .toEqual({ autoHide: false, layout: "dynamic" });
      const windows = await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          visible: window.isVisible(),
          focused: window.isFocused(),
        })),
      );
      expect(windows.every((window) => !window.visible && !window.focused)).toBe(true);
    } finally {
      await application.close();
      await rm(temporary, { recursive: true, force: true });
    }
  });
}
