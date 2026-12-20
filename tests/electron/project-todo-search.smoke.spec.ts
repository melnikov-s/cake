import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");

for (const theme of ["light", "dark"] as const) {
  test(`to-do header search filters and clears without losing selection in ${theme} mode`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "cake-todo-search-"));
    const paths = {
      cakeHome: join(directory, "cake"),
      project: join(directory, "project"),
      userData: join(directory, "user-data"),
    };
    const scenario = findVisualCaptureScenario("project-chat-todos")!;
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    let dispose: void | (() => Promise<void>) = undefined;
    try {
      dispose = await scenario.seed(paths, theme);
      app = await electron.launch({
        args: [repository],
        cwd: repository,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: paths.cakeHome,
          CAKE_ELECTRON_USER_DATA: paths.userData,
          PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1500, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await scenario.prepare(page, "open", app);
      // To-dos live in the shared Workspace accessory since chat-first navigation (582d0fc7).
      const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
      const search = panel.getByRole("searchbox", { name: "Search to-dos" });
      const selected = panel.getByRole("button", {
        name: "Startup investigation",
        exact: true,
      });
      const clear = panel.getByRole("button", { name: "Clear search to-dos" });

      await expect(panel.getByRole("combobox", { name: "Sort to-dos" })).toHaveCount(0);
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(panel.getByRole("region", { name: "Needs attention", exact: true })).toHaveCount(
        0,
      );
      await expect(panel.getByRole("region", { name: "Snoozed", exact: true })).toHaveCount(0);
      // The focused startup report sits in the Focus overlay above the input-blocked
      // navigation task, which keeps its Active section (e52180ef, 3977f22d).
      const sectionIds = (section: string) =>
        panel
          .locator(`[data-todo-id][data-todo-section="${section}"]`)
          .locator("..")
          .locator(":scope > li")
          .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-todo-id")));
      await expect
        .poll(() => sectionIds("Current"))
        .toEqual(["00000000-0000-4000-8000-000000000011"]);
      await expect
        .poll(() => sectionIds("Active"))
        .toEqual(["00000000-0000-4000-8000-000000000012"]);

      for (const width of [1500, 780]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(search).toBeVisible();
        // The search sits below the Workspace tabs, inside the accessory, without overflow.
        const searchBox = await search.boundingBox();
        const panelBox = await panel.boundingBox();
        const tabsBox = await panel
          .getByRole("group", { name: "Workspace content", exact: true })
          .boundingBox();
        expect(searchBox!.x).toBeGreaterThanOrEqual(panelBox!.x);
        expect(searchBox!.x + searchBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width);
        expect(searchBox!.y).toBeGreaterThanOrEqual(tabsBox!.y + tabsBox!.height);
        expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );

        await search.click();
        await expect(search).toBeFocused();
        await search.pressSequentially("CONVERSATIONS");
        await expect(search).toHaveValue("CONVERSATIONS");
        await expect(
          panel.getByRole("button", { name: "Improve project navigation", exact: true }),
        ).toBeVisible();
        await expect(selected).toHaveCount(0);
        await search.press("Escape");
        await expect(search).toHaveValue("");
        await expect(search).toBeFocused();
        await expect(selected).toHaveAttribute("aria-pressed", "true");

        await search.pressSequentially("STARTUP");
        await expect(selected).toBeVisible();
        // Plain Tab is the window's writing shortcut (5ee95d62): it never moves an explicit
        // writing focus such as the search box. Clearing returns focus to search.
        await expect(search).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(search).toBeFocused();
        await expect(search).toHaveValue("STARTUP");
        await clear.click();
        await expect(search).toBeFocused();
        await expect(search).toHaveValue("");

        await search.pressSequentially("not a real task");
        await expect(panel.getByRole("status")).toHaveText("No matching to-dos.");
        await expect(panel.getByRole("region")).toHaveCount(0);
        await clear.click();
        await expect(selected).toHaveAttribute("aria-pressed", "true");

        await search.pressSequentially("PRIORITIES");
        await expect(panel.getByRole("region", { name: "Active", exact: true })).toHaveCount(0);
        await expect(panel.getByRole("status")).toHaveText("No matching to-dos.");
        await expect(
          panel.getByRole("button", { name: "Reopen: Discuss the next milestone" }),
        ).toHaveCount(0);
        const done = panel.getByRole("button", { name: "Show completed" });
        await expect(done).toBeVisible();
        if ((await done.getAttribute("aria-expanded")) !== "true") await done.click();
        await expect(
          panel.getByRole("button", { name: "Reopen: Discuss the next milestone" }),
        ).toBeVisible();
        await clear.click();
        await expect(selected).toHaveAttribute("aria-pressed", "true");
        const hide = panel.getByRole("button", { name: "Hide completed" });
        await expect(hide).toHaveAttribute("aria-expanded", "true");
        await hide.click();
        await expect(
          panel.getByRole("button", { name: "Reopen: Discuss the next milestone" }),
        ).toHaveCount(0);
      }
    } finally {
      await app?.close();
      await dispose?.();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
