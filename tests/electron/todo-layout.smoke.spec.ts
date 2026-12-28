import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { showTodos } from "./fixtures/workspace-navigation";
import { readStateDocument } from "../helpers/state-document";

const repository = resolve(import.meta.dirname, "../..");

test("restores the to-do layout on relaunch and exposes project names to keyboard users", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-todo-layout-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const launch = () =>
    electron.launch({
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
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    await findVisualCaptureScenario("global-chat-todos")!.seed(paths, "dark");
    app = await launch();
    const page = await app.firstWindow();
    // Room for every group: regrouping keeps the focused to-do in view, now in the last one.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1180, 1200),
    );
    const workspace = await showTodos(page);
    const layout = workspace.getByRole("combobox", { name: "To-do list layout" });
    await expect(layout).toHaveValue("flat");
    const release = workspace.getByRole("button", { name: "Coordinate the release", exact: true });
    await expect(release.locator("[data-todo-project-icon]")).toHaveCount(2);
    const focus = workspace.getByRole("button", { name: "Details: Coordinate the release" });
    await focus.press("Shift+Tab");
    await expect(release).toBeFocused();
    await expect(
      page.getByRole("tooltip", { name: /^(Cake, Website|Website, Cake)$/ }),
    ).toBeVisible();

    await layout.selectOption("project");
    await expect(layout).toHaveValue("project");
    await expect(
      workspace.getByRole("heading", { name: "Unassigned", exact: true }),
    ).toBeInViewport();
    const document = await readStateDocument(join(paths.cakeHome, "state", "application.json"));
    expect(document.data.todoListLayout).toBe("project");
    await app.close();

    app = await launch();
    const restored = await showTodos(await app.firstWindow());
    await expect(restored.getByRole("combobox", { name: "To-do list layout" })).toHaveValue(
      "project",
    );
    await expect(
      restored.getByRole("heading", { name: "Unassigned", exact: true }),
    ).toBeInViewport();
    await expect(
      restored.getByRole("button", { name: "Plan the next milestone", exact: true }),
    ).toBeInViewport();
  } finally {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
