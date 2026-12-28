import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { openProjectChat, showTodos } from "./fixtures/workspace-navigation";
import { readStateDocument } from "../helpers/state-document";

const repository = resolve(import.meta.dirname, "../..");

test("action-first attention: keyboard reason editor, dismiss/restore, snooze, completion and durable reload", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-todo-attention-"));
  const project = join(directory, "project");
  const cakeHome = join(directory, "cake");
  const file = join(cakeHome, "state", "application.json");
  const id = "00000000-0000-4000-8000-000000000011";
  const title = "Startup investigation";
  const reason = "Review the startup findings";
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await mkdir(project);
    await mkdir(join(directory, "home"));
    await mkdir(join(cakeHome, "state"), { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        version: 10,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: project,
              name: "Project",
              addedAt: "2026-01-01T00:00:00.000Z",
              lastOpenedAt: "2026-01-01T00:00:00.000Z",
              todos: {
                ...emptyProjectTodos(),
                items: [
                  {
                    id,
                    title,
                    description: "Findings are ready for review.",
                    status: "",
                    state: "open",
                    needsAttention: true,
                    attentionReason: reason,
                    revision: 0,
                    associations: [
                      {
                        kind: "source",
                        ref: "https://example.com/findings",
                        title: "Startup findings",
                      },
                    ],
                  },
                  {
                    id: "00000000-0000-4000-8000-000000000012",
                    title: "Choose navigation",
                    description: "Compare layouts.",
                    status: "",
                    state: "open",
                    revision: 0,
                    associations: [],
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
    const open = async () => {
      await page
        .getByRole("navigation", { name: "Projects and global utilities" })
        .getByRole("button", { name: "Open Cake Chat", exact: true })
        .click();
      await openProjectChat(page, "Project");
      const input = page.getByRole("combobox", { name: "Message Project Chat" });
      await expect(input).toBeVisible();
      // To-dos live in the shared Workspace accessory since chat-first navigation (582d0fc7).
      await showTodos(page);
    };
    await open();
    const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
    const row = panel.locator(`[data-todo-id="${id}"]`);
    const action = row.getByRole("button", { name: title, exact: true });
    const category = (name: string) =>
      panel.locator(`[data-todo-id][data-todo-section="${name}"]`).locator("..");
    // The row's context menu opens on its first item; arrow keys reach the reason editor.
    const editor = async (label: string, target = action, steps = 1) => {
      await expect(panel.locator('[aria-busy="true"]')).toHaveCount(0);
      await target.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: /^(Snooze|Change snooze)$/ })).toBeFocused();
      const menuitem = page.getByRole("menuitem", { name: label, exact: true });
      for (let step = 0; step < steps; step += 1) await page.keyboard.press("ArrowDown");
      await expect(menuitem).toBeFocused();
      await page.keyboard.press("ArrowRight");
      const dialog = page.getByRole("dialog", { name: label, exact: true });
      await expect(dialog).toBeVisible();
      return dialog;
    };
    await expect(category("Needs attention").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    // Needs attention rows lead with the to-do title; the reason shows beneath (0876d9f5).
    await expect(action).toHaveText(title);
    await expect(row).toContainText(reason);
    // Links sit behind the row's link disclosure (50e4459e).
    const showLinks = row.getByRole("button", { name: `Show 1 link for ${title}`, exact: true });
    await showLinks.click();
    await expect(row.getByRole("link", { name: "Startup findings", exact: true })).toBeVisible();
    const attach = row.getByRole("button", { name: `Attach to-do as context: ${title}` });
    const dismiss = row.getByRole("button", { name: `Dismiss attention: ${title}` });
    await page.mouse.move(1, 1);
    await expect(attach).toHaveCSS("opacity", "0");
    await expect(dismiss).toHaveCSS("opacity", "0");
    await row.hover();
    await expect(attach).toHaveCSS("opacity", "1");
    await expect(dismiss).toHaveCSS("opacity", "1");
    await row.getByRole("button", { name: `${title}`, exact: true }).click();
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      row.getByRole("button", { name: /^(All messages|Dismiss attention):/ }),
    ).toHaveCount(1);
    const unfocus = row.getByRole("button", { name: `All messages: ${title}` });
    await page.mouse.move(1, 1);
    await expect(unfocus).toHaveCSS("opacity", "0");
    await expect(attach).toHaveCSS("opacity", "0");
    await row.hover();
    await expect(unfocus).toHaveCSS("opacity", "1");
    await unfocus.click();
    await expect(category("Needs attention").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    // The title stays the row's label; the reason shows beneath it (0876d9f5).
    await expect(action).toHaveText(title);
    await expect(row).toContainText(reason);
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(
      row.getByRole("button", { name: /^(All messages|Dismiss attention):/ }),
    ).toHaveCount(1);
    await row.hover();
    await dismiss.click();
    await expect(category("Active").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await expect(action).toHaveText(title);
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(panel.getByRole("region", { name: "Needs attention", exact: true })).toHaveCount(
      0,
    );
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Restore needs attention", exact: true }).click();
    // Needs attention rows lead with the to-do title; the reason shows beneath (0876d9f5).
    await expect(action).toHaveText(title);
    await expect(row).toContainText(reason);
    // Shift+Tab retains native row navigation back from the row's details into its actions.
    // With the pointer away, keyboard focus reveals the inline actions and X.
    const hideLinks = row.getByRole("button", { name: `Hide 1 link for ${title}`, exact: true });
    await expect(row.getByRole("link", { name: "Startup findings", exact: true })).toBeVisible();
    // Clicking the disclosure twice keeps the links shown and leaves keyboard focus on it.
    await hideLinks.click();
    await showLinks.click();
    await expect(hideLinks).toBeFocused();
    await page.mouse.move(1, 1);
    await page.keyboard.press("Shift+Tab");
    await expect(
      row.getByRole("button", { name: `Change label for ${title}. Current label: Unlabelled` }),
    ).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dismiss).toBeFocused();
    await expect(attach).toHaveCSS("opacity", "1");
    await expect(dismiss).toHaveCSS("opacity", "1");
    await page.keyboard.press("Shift+Tab");
    await expect(attach).toBeFocused();
    await expect(attach).toHaveCSS("opacity", "1");
    await page.keyboard.press("Shift+Tab");
    const done = row.getByRole("button", { name: `Mark done: ${title}` });
    await expect(done).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(row.getByRole("button", { name: `Details: ${title}`, exact: true })).toBeFocused();
    await row.hover();
    await attach.click();
    const removeAttachment = page.getByRole("button", { name: `Remove To-do · ${title}` });
    await expect(removeAttachment).toBeVisible();
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await removeAttachment.click();
    await row.hover();
    await dismiss.click();
    await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(action).toHaveText(title);
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Restore needs attention", exact: true }).click();
    const dialog = await editor("Edit attention reason…");
    const input = dialog.getByRole("textbox", { name: "What needs your attention?" });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(reason);
    await input.fill("");
    await input.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("Enter what needs your attention.");
    await input.pressSequentially("Review the change before merging");
    await expect(input).toHaveValue("Review the change before merging");
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await input.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(row).toContainText("Review the change before merging");
    // Editing and dismissing never send the existing Project Chat draft.
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    await composer.fill("Discuss these findings");
    await row.hover();
    await row.getByRole("button", { name: `Dismiss attention: ${title}` }).click();
    await expect(composer).toHaveValue("Discuss these findings");
    await expect(category("Active").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await expect(action).toHaveText(title);
    // Restore reuses the retained reason without a model. Reload persistence is checked below.
    await action.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Restore needs attention", exact: true }).click();
    await expect(row).toContainText("Review the change before merging");
    await row.getByRole("button", { name: `${title}`, exact: true }).click();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Snooze", exact: true }).click();
    await page.getByRole("menuitem", { name: "1 day", exact: true }).click();
    await expect(category("Current").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await row.hover();
    await row.getByRole("button", { name: `All messages: ${title}` }).click();
    await expect(category("Snoozed").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await expect(action).toHaveText(title);
    const snoozedDeadline = await row.locator("time").getAttribute("datetime");
    const snoozedDialog = await editor("Edit attention reason…", action, 2);
    const snoozedInput = snoozedDialog.getByRole("textbox", { name: "What needs your attention?" });
    await snoozedInput.fill("Approve the revised scope");
    await snoozedInput.press("Enter");
    await expect(row.locator("time")).toHaveAttribute("datetime", snoozedDeadline!);
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unsnooze", exact: true }).click();
    await expect(category("Needs attention").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await expect(row).toContainText("Approve the revised scope");
    await row.hover();
    await row.getByRole("button", { name: `Mark done: ${title}` }).click();
    await panel.getByRole("button", { name: "Show completed" }).click();
    await expect(category("Done").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    await row.hover();
    await row.getByRole("button", { name: `Reopen: ${title}` }).click();
    await expect(category("Active").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    // No retained reason: small native menu content input with Add/Cancel.
    const other = panel.getByRole("button", { name: "Choose navigation", exact: true });
    const cancelled = await editor("Mark needs attention…", other);
    await cancelled
      .getByRole("textbox", { name: "What needs your attention?" })
      .pressSequentially("Discard this draft");
    await cancelled.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(cancelled).toBeHidden();
    const manual = await editor("Mark needs attention…", other);
    const manualInput = manual.getByRole("textbox", { name: "What needs your attention?" });
    await expect(manualInput).toBeFocused();
    await expect(manualInput).toHaveValue("");
    await manualInput.pressSequentially("Choose sidebar or tabs");
    await expect(manualInput).toHaveValue("Choose sidebar or tabs");
    await expect(manual.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    await manualInput.press("Enter");
    await expect(
      category("Needs attention").locator('[data-todo-id="00000000-0000-4000-8000-000000000012"]'),
    ).toContainText("Choose sidebar or tabs");
    await expect
      .poll(async () => {
        const saved = await readStateDocument(file);
        return saved.data.projects[0].todos.items.find(
          ({ id }: { id: string }) => id === "00000000-0000-4000-8000-000000000012",
        ).attentionReason;
      })
      .toBe("Choose sidebar or tabs");
    await page.reload();
    await open();
    await expect(
      category("Needs attention").locator('[data-todo-id="00000000-0000-4000-8000-000000000012"]'),
    ).toContainText("Choose sidebar or tabs");
    await expect(category("Active").locator(`[data-todo-id="${id}"]`)).toHaveCount(1);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused()),
      ),
    ).toBe(true);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
