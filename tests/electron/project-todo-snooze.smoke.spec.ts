import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { localSnoozeDateTime } from "../../src/renderer/lib/project-todo-snooze";
import { openProjectChat, showTodos } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

test("to-do context submenu, custom local deadline, renderer reload, rescheduling and early unsnooze", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-todo-snooze-"));
  const project = join(directory, "project");
  const cakeHome = join(directory, "cake");
  const title = "Review the release";
  const id = "00000000-0000-4000-8000-000000000011";
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await mkdir(project);
    await mkdir(join(cakeHome, "state"), { recursive: true });
    await mkdir(join(directory, "home"));
    const timestamp = "2026-01-01T00:00:00.000Z";
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 9,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: project,
              name: "Project",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              todos: {
                ...emptyProjectTodos(),
                items: [
                  {
                    id,
                    title,
                    description: "Check packaging and first launch.",
                    status: "",
                    state: "open",
                    revision: 0,
                    associations: [
                      {
                        kind: "source",
                        ref: "https://example.com/release",
                        title: "Release details",
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      }),
    );
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        HOME: join(directory, "home"),
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: join(directory, "user-data"),
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1500, height: 900 });
    // To-dos live in the shared Workspace accessory since chat-first navigation (582d0fc7);
    // its To-dos toggle counts the open to-dos.
    const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
    const toggle = panel.getByRole("button", { name: /^To-dos\b/ });
    const openProjectTodos = async () => {
      await page
        .getByRole("navigation", { name: "Projects and global utilities" })
        .getByRole("button", { name: "Open Cake Chat", exact: true })
        .click();
      await openProjectChat(page, "Project");
      await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
      await showTodos(page);
    };
    await openProjectTodos();
    const row = panel.locator(`[data-todo-id="${id}"]`);
    const action = row.getByRole("button", { name: title, exact: true });
    const openCustom = async (change = false) => {
      await row.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: change ? "Change snooze" : "Snooze", exact: true })
        .click();
      const custom = page.getByRole("menuitem", { name: "Custom", exact: true });
      await expect(custom).toHaveAttribute("aria-haspopup", "dialog");
      // Arrow keys walk the five presets down to Custom; ArrowRight opens its panel.
      for (let step = 0; step < 6; step += 1) await page.keyboard.press("ArrowDown");
      await expect(custom).toBeFocused();
      await page.keyboard.press("ArrowRight");
      const dialog = page.getByRole("dialog", { name: "Custom", exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("grid")).toBeVisible();
      return dialog;
    };
    // Details is independently keyboard operable and leaves the conversation closed.
    await row.getByRole("button", { name: `Details: ${title}` }).press("Enter");
    await action.focus();
    await expect(action).toBeFocused();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "Snooze", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await row.getByRole("button", { name: `${title}`, exact: true }).click();
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const dismissed = await openCustom();
    await dismissed.getByRole("button", { name: "Back to menu", exact: true }).click();
    await expect(
      page.getByRole("menu", { name: `Actions for ${title}`, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Snooze", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    const cancelled = await openCustom();
    await cancelled.getByLabel("Time", { exact: true }).fill("14:30");
    await cancelled.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(row.locator("time")).toHaveCount(0);
    const escaped = await openCustom();
    await page.keyboard.press("Escape");
    await expect(escaped).toBeHidden();
    const dialog = await openCustom();
    await expect(dialog.locator('[data-selected="true"] button')).toBeFocused();
    const dateInput = dialog.getByLabel("Date", { exact: true });
    const timeInput = dialog.getByLabel("Time", { exact: true });
    await dateInput.fill("2000-01-01");
    await timeInput.fill("10:00");
    await expect(dateInput).toHaveValue("2000-01-01");
    await expect(timeInput).toHaveValue("10:00");
    await dialog.getByRole("button", { name: "Snooze", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Choose a future date and time.");
    const future = localSnoozeDateTime(new Date(Date.now() + 2 * 86400_000).toISOString());
    await dateInput.fill(future.split("T")[0]!);
    await timeInput.fill(future.split("T")[1]!);
    await expect(dateInput).toHaveValue(future.split("T")[0]!);
    await expect(timeInput).toHaveValue(future.split("T")[1]!);
    await dialog.getByRole("button", { name: "Snooze", exact: true }).click();
    await expect(dialog).toBeHidden();
    // Focus is a window-local overlay that outlasts snoozing (e52180ef); unfocusing returns
    // the row to its underlying Snoozed section.
    await expect(
      panel
        .locator('[data-todo-id][data-todo-section="Current"]')
        .locator("..")
        .locator(`[data-todo-id="${id}"]`),
    ).toHaveCount(1);
    await row.hover();
    await row.getByRole("button", { name: `All messages: ${title}`, exact: true }).click();
    await expect(
      panel
        .locator('[data-todo-id][data-todo-section="Snoozed"]')
        .locator("..")
        .locator(`[data-todo-id="${id}"]`),
    ).toHaveCount(1);
    await expect(
      panel.locator('[data-todo-id][data-todo-section="Active"]').locator(".."),
    ).toHaveCount(0);
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    // Snoozed rows keep their details disclosure available (3977f22d).
    await expect(action).toHaveAttribute("aria-disabled", "false");
    await expect(row.locator("time")).toHaveAttribute("datetime", new Date(future).toISOString());
    // Links sit behind the row's link disclosure (50e4459e); expanding the row's details
    // earlier opened them too (3977f22d).
    await expect(
      row.getByRole("button", { name: `Hide 1 link for ${title}`, exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(row.getByRole("link", { name: "Release details" })).toBeVisible();
    await expect(toggle).toHaveAccessibleName("To-dos 0");
    // Deadlines belong to the backend, not the pane or renderer's lifetime.
    await page.reload();
    await openProjectTodos();
    await expect(row.locator("time")).toHaveAttribute("datetime", new Date(future).toISOString());
    await expect(panel.locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await expect(toggle).toHaveAccessibleName("To-dos 0");
    const changing = await openCustom(true);
    await expect(changing.getByLabel("Date", { exact: true })).toHaveValue(future.split("T")[0]!);
    await expect(changing.getByLabel("Time", { exact: true })).toHaveValue(future.split("T")[1]!);
    const laterDate = new Date(future);
    laterDate.setDate(laterDate.getDate() + 1);
    const later = localSnoozeDateTime(laterDate.toISOString());
    // DayPicker owns native arrow-key navigation; selecting a day preserves the time.
    const selectedDay = changing.locator('[data-selected="true"] button');
    await expect(selectedDay).toBeFocused();
    await selectedDay.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(changing.getByLabel("Date", { exact: true })).toHaveValue(later.split("T")[0]!);
    await expect(changing.getByLabel("Time", { exact: true })).toHaveValue(future.split("T")[1]!);
    await changing.getByRole("button", { name: "Save", exact: true }).click();
    await expect(changing).toBeHidden();
    await expect(row.locator("time")).toHaveAttribute("datetime", new Date(later).toISOString());
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unsnooze", exact: true }).click();
    await expect(
      panel
        .locator('[data-todo-id][data-todo-section="Active"]')
        .locator("..")
        .locator(`[data-todo-id="${id}"]`),
    ).toHaveCount(1);
    await expect(toggle).toHaveAccessibleName("To-dos 1");
    await expect(action).toHaveAttribute("aria-disabled", "false");
    // Keyboard context actions and submenu navigation use the same preset mutation.
    await action.focus();
    await expect(action).toBeFocused();
    await page.keyboard.press("Shift+F10");
    const snooze = page.getByRole("menuitem", { name: "Snooze", exact: true });
    await expect(snooze).toBeFocused();
    await snooze.press("ArrowRight");
    await snooze.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "15 minutes", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row.locator("time")).toHaveCount(1);
    await row.getByRole("button", { name: `Mark done: ${title}` }).click();
    await panel.getByRole("button", { name: "Show completed" }).click();
    await expect(
      panel
        .locator('[data-todo-id][data-todo-section="Done"]')
        .locator("..")
        .locator(`[data-todo-id="${id}"]`),
    ).toHaveCount(1);
    await action.focus();
    await expect(action).toBeFocused();
    await page.keyboard.press("Shift+F10");
    // A completed to-do offers only to be deleted (bba8aa48d).
    await expect(page.getByRole("menuitem", { name: /^Delete/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Snooze", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await row.hover();
    await row.getByRole("button", { name: `Reopen: ${title}` }).click();
    await expect(
      panel
        .locator('[data-todo-id][data-todo-section="Active"]')
        .locator("..")
        .locator(`[data-todo-id="${id}"]`),
    ).toHaveCount(1);
    await expect(row.locator("time")).toHaveCount(0);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
