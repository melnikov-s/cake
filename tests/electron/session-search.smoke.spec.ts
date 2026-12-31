import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

for (const theme of ["light", "dark"] as const) {
  test(`session search supports keyboard, selection, resolved sessions and global cross-project discovery (${theme})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "cake-session-search-"));
    const paths = {
      userData: join(root, "user-data"),
      cakeHome: join(root, "cake-home"),
      project: join(root, "project"),
    };
    const scenario = findVisualCaptureScenario("session-search")!;
    await scenario.seed(paths, theme);
    const application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: paths.userData,
        CAKE_HOME: paths.cakeHome,
        PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      await scenario.prepare(page, "default");
      const trigger = page.getByRole("button", { name: "Search sessions", exact: true });
      const dialog = page.getByRole("dialog", { name: "Search sessions", exact: true });
      const filter = dialog.getByRole("combobox", { name: "Search session titles" });
      const message = page.getByRole("combobox", { name: "Message", exact: true });
      await expect(filter).toBeFocused();
      await expect(dialog.getByRole("listbox", { name: "Sessions", exact: true })).toBeVisible();
      await expect(dialog.getByRole("option")).toHaveCount(4);
      // Launch starts in global Cake Chat (40566199): its mounted composer must not steal focus.
      await expect(
        page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
      ).toBeAttached();
      await expect(filter).toBeFocused();
      await page.keyboard.press("Shift+Digit4");
      await expect(filter).toHaveValue("$");
      await expect(page.locator("[data-chat-picker-preview]")).toHaveCount(0);
      await filter.fill("");
      await page.keyboard.type("srch dlg");
      await expect(filter).toHaveValue("srch dlg");
      await expect(dialog.getByRole("option")).toHaveCount(1);
      await expect(dialog.getByRole("option", { selected: true })).toContainText(
        "Search dialog keyboard",
      );
      await page.keyboard.press("Shift+Tab");
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(dialog.getByRole("switch", { name: "Include resolved" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(filter).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
      await expect(message).toBeFocused();
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
        "Search dialog keyboard",
      );
      await page.keyboard.type("A retained search-session draft");
      await expect(message).toHaveValue("A retained search-session draft");

      await showSessions(page);
      const selectedRow = page.locator('.session-item[data-session-id="visual-session-search-1"]');
      await selectedRow.locator(".session-resolve-action").click();
      await trigger.click();
      await page.keyboard.type("search dialog");
      await expect(filter).toHaveValue("search dialog");
      await expect(dialog.getByRole("option")).toHaveCount(0);
      await dialog.getByRole("switch", { name: "Include resolved" }).click();
      await expect(dialog.getByRole("option")).toHaveCount(1);
      await expect(dialog.getByRole("img", { name: "Resolved session" })).toBeVisible();
      await dialog.getByRole("option", { name: /Search dialog keyboard/ }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
        "Search dialog keyboard",
      );
      await expect(page.getByTestId("resolved-session-notice")).toBeVisible();
      if (theme === "light")
        await page.screenshot({
          path: test.info().outputPath("resolved-search-result.png"),
          animations: "disabled",
        });

      await trigger.click();
      await expect(filter).toHaveValue("");
      await page.keyboard.type("website");
      await expect(filter).toHaveValue("website");
      await expect(dialog.getByRole("option")).toHaveCount(1);
      await expect(dialog.getByRole("option")).toContainText("Website search");
      await filter.fill("");
      await expect(dialog.getByRole("option")).toHaveCount(3);
      await expect(filter).toHaveAttribute("aria-busy", "false");
      await page.keyboard.press("ArrowDown");
      await expect(filter).toBeFocused();
      const activeOption = dialog.getByRole("option", { selected: true });
      await expect(activeOption).toHaveCount(1);
      const activeId = await filter.getAttribute("aria-activedescendant");
      await dialog.getByRole("option").first().hover();
      await expect(filter).toHaveAttribute("aria-activedescendant", activeId!);
      await expect(activeOption).toHaveAttribute("id", activeId!);
      await expect(dialog.locator(".session-item")).toHaveCount(3);
      await expect(dialog.locator(".session-item").first().locator("time")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();

      // Navigate to the source again, then use real keyboard input for both $ paths.
      await trigger.click();
      await page.keyboard.type("workspace layout");
      await page.keyboard.press("Enter");
      await expect(message).toBeFocused();
      const preview = page.locator("[data-chat-picker-preview]");
      const sidebarSearch = page.getByPlaceholder("Search sessions…");
      await sidebarSearch.click();
      await page.keyboard.press("Shift+Digit4");
      await expect(sidebarSearch).toHaveValue("$");
      await expect(preview).toHaveCount(0);
      await sidebarSearch.fill("");
      await message.focus();
      await page.mouse.move(500, 68);
      await page.keyboard.press("Shift+Digit4");
      await expect(preview.getByText("Search sessions", { exact: true })).toBeVisible();
      await expect(message).toBeFocused();
      await expect(message).toHaveValue("$");
      await page.keyboard.press("1");
      await expect(preview).toBeHidden();
      await page.keyboard.press("0");
      await page.keyboard.press("0");
      await expect(message).toHaveValue("$100");
      await expect(message).toBeFocused();
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await page.keyboard.press("Shift+Digit4");
      await expect(preview).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(preview).toBeHidden();
      await expect(message).toBeFocused();
      await expect(message).toHaveValue("$100$");
      await page.keyboard.press("Shift+Digit4");
      await expect(preview).toBeVisible();
      if (theme === "dark")
        await page.screenshot({
          path: test.info().outputPath("session-shortcut-preview.png"),
          animations: "disabled",
        });
      await page.keyboard.press("Tab");
      await expect(filter).toBeFocused();
      await expect(message).toHaveValue("$100$");
      await page.keyboard.press("Escape");
      await expect(message).toBeFocused();

      // Run the shortcut with focus outside the composer, too.
      await trigger.focus();
      await page.keyboard.press("Shift+Digit4");
      await expect(preview).toBeVisible();
      await expect(trigger).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(filter).toBeFocused();
      await page.keyboard.type("website");
      await expect(dialog.getByRole("option")).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
        "Website search",
      );
      await expect(message).toBeFocused();
      await page.keyboard.type("Draft in destination");
      await expect(message).toHaveValue("Draft in destination");
      await trigger.click();
      await page.keyboard.type("workspace layout");
      await page.keyboard.press("Enter");
      await expect(message).toHaveValue("$100$");
    } finally {
      await application.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
