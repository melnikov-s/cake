import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { openProjectChat } from "./fixtures/workspace-navigation";
import { readStateDocument } from "../helpers/state-document";

const repository = resolve(import.meta.dirname, "../..");

for (const mode of ["Browser Mode", "VS Code"] as const) {
  test(`${mode} switches between Chat and To-dos without losing the draft or selection`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "cake-todo-workspace-"));
    const project = join(directory, "project");
    const cakeHome = join(directory, "cake");
    const title = "Review the browser layout";
    const id = "00000000-0000-4000-8000-000000000011";
    const statePath = join(cakeHome, "state", "application.json");
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      await mkdir(project);
      await mkdir(join(cakeHome, "state"), { recursive: true });
      await mkdir(join(directory, "home"));
      const timestamp = "2026-01-01T00:00:00.000Z";
      await writeFile(
        statePath,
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
                browserDefaultUrl: "http://127.0.0.1:9/",
                todos: {
                  ...emptyProjectTodos(),
                  items: [
                    {
                      id,
                      title,
                      description: "Keep this item selected while viewing the workspace.",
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
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setContentSize(1500, 900),
      );
      // Launch starts in global Cake Chat (40566199); open the Project Chat from the rail.
      await openProjectChat(page, "Project");
      await expect(
        page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
      ).toBeVisible();
      // To-dos live in the Workspace accessory (582d0fc7); Focus is a row action (3977f22d).
      const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
      await workspace.getByRole("button", { name: /^To-dos / }).click();
      const todoList = page.getByRole("list", { name: "To-dos", exact: true });
      const selected = workspace.getByRole("button", {
        name: `${title}`,
        exact: true,
      });
      await workspace.getByRole("button", { name: title, exact: true }).hover();
      await selected.click();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      const readTodos = async () => (await readStateDocument(statePath)).data.projects[0].todos;
      // The conversation header stays visible when the pane closes.
      await expect(page.getByRole("button", { name: "All messages", exact: true })).toBeVisible();
      const modeButton = page
        .getByRole("group", { name: "Conversation workspace", exact: true })
        .getByRole("button", { name: mode === "VS Code" ? "VS Code" : "Browser", exact: true });
      await modeButton.click();
      await expect(
        page.getByRole("region", {
          name: mode === "VS Code" ? "VS Code workspace" : "Browser workspace",
          exact: true,
        }),
      ).toBeVisible();
      // Tool modes start on Chat and can switch to the same To-dos list.
      const companion = page.getByRole("group", { name: "Companion content", exact: true });
      await expect(companion.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(todoList).toHaveCount(0);
      const composer = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
      await expect(composer).toBeVisible();
      await composer.click();
      await composer.pressSequentially("Continue reviewing");
      await expect(composer).toHaveValue("Continue reviewing");
      await expect(composer).toBeFocused();
      await companion.getByRole("button", { name: /^To-dos\b/ }).press("Enter");
      await expect(todoList).toBeVisible();
      await expect(composer).toBeHidden();
      await companion.getByRole("button", { name: "Chat", exact: true }).press("Space");
      await expect(composer).toHaveValue("Continue reviewing");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await page.getByRole("button", { name: "Main", exact: true }).click();
      await expect(todoList).toBeVisible();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: "All messages", exact: true })).toBeVisible();
      // Viewing tool modes never mutates the persisted to-do.
      expect(await readTodos()).toMatchObject({ items: [{ id, state: "open", revision: 0 }] });
      // Opening a workspace without an accessory still shows the normal chat.
      await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
      await modeButton.click();
      await expect(composer).toBeVisible();
      await expect(composer).toHaveValue("Continue reviewing");
      if (mode === "Browser Mode") {
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        await expect(composer).toBeHidden();
        await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
        await expect(composer).toBeVisible();
        await expect(page.getByRole("textbox", { name: "Browser address" })).toBeVisible();
      }
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
