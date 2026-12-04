import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { widgetTabsScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");

test("the centered modes, conversation title, and Workspace tabs stay independent", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-workspace-layout-"));
  const paths = {
    project: join(directory, "project"),
    cakeHome: join(directory, "cake"),
    userData: join(directory, "user-data"),
  };
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await widgetTabsScenario.seed(paths, "dark");
    const applicationFile = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(applicationFile, "utf8"));
    const project = state.data.projects[0];
    const item = project.todos.items[0];
    item.title = "Verify the release build";
    project.todoRecommendation = { id: item.id, reason: "A clean build unblocks shipping." };
    state.data.widgetAttachments = state.data.widgetAttachments.filter(
      (attachment: { slot: string }) => attachment.slot === "tab",
    );
    await writeFile(applicationFile, JSON.stringify(state));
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
    const screenshot = (name: string) =>
      page.screenshot({ path: testInfo.outputPath(name), animations: "disabled", scale: "css" });
    const resizeWindow = (width: number) =>
      app!.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(width, 850);
      }, width);
    await resizeWindow(1360);
    await page.getByRole("button", { name: "Open Project Chat for Widget workspace" }).click();
    await page.mouse.move(690, 300);
    const modes = page.getByRole("group", { name: "Conversation workspace" });
    const title = page.locator('[data-slot="workspace-title"]');
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    const todos = workspace.getByRole("button", { name: /^To-dos/ });
    const widgets = workspace.getByRole("button", { name: "Widgets", exact: true });
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    const dismiss = page.getByRole("button", { name: "Dismiss recommendation" });
    const expectGeometry = async () => {
      await expect(title).toContainText("Widget workspace");
      const geometry = await modes.evaluate((element) => {
        const mode = element.getBoundingClientRect();
        const header = element.closest('[data-slot="workspace-native-header"]')!;
        const title = document.querySelector('[data-slot="workspace-title"]')!;
        const controls = document.querySelector('[data-slot="window-controls-drag-region"]')!;
        return {
          centerDelta: Math.abs((mode.left + mode.right) / 2 - innerWidth / 2),
          clearsControls: mode.left >= controls.getBoundingClientRect().right,
          titleBelowBar: title.getBoundingClientRect().top >= header.getBoundingClientRect().bottom,
          fits: document.documentElement.scrollWidth === innerWidth,
        };
      });
      expect(geometry).toMatchObject({ clearsControls: true, titleBelowBar: true, fits: true });
      expect(geometry.centerDelta).toBeLessThanOrEqual(1);
    };
    await expectGeometry();
    await expect(dismiss).toBeVisible();
    await expect(todos).toHaveAttribute("aria-pressed", "true");
    await expect(workspace.getByRole("button", { name: item.title, exact: true })).toBeVisible();
    const split = page.getByRole("separator", { name: "Resize Workspace", exact: true });
    for (let step = 0; step < 10; ++step) await split.press("ArrowLeft");
    await expect(widgets).toHaveText("Widgets");
    await screenshot("workspace-chat-todos.png");

    await widgets.press("Enter");
    await expect(widgets).toBeFocused();
    await expect(widgets).toHaveAttribute("aria-pressed", "true");
    const frame = page.locator('[data-widget-attachment="activity-tab"] iframe').contentFrame();
    await frame.getByRole("button", { name: "Change local count" }).click();
    await expect(frame.getByText("Local count: 1", { exact: true })).toBeVisible();
    await expect(workspace.getByRole("searchbox", { name: "Search to-dos" })).toHaveCount(0);
    await screenshot("workspace-chat-widget.png");
    await workspace.getByRole("button", { name: /^Sessions/ }).click();
    await workspace.getByRole("button", { name: /^My Sessions/ }).click();
    await expect(widgets).toHaveAttribute("aria-pressed", "false");
    await widgets.click();
    await expect(frame.getByText("Local count: 1", { exact: true })).toBeVisible();
    await page.getByRole("separator", { name: "Resize Workspace", exact: true }).press("Home");
    await expectGeometry();
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await expectGeometry();
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();

    await composer.fill("Keep this Project Chat draft");
    for (const [button, surface] of [
      ["Browser", "Browser workspace"],
      ["VS Code", "VS Code workspace"],
      ["Project Canvas", "Project Canvas workspace"],
    ]) {
      await modes.getByRole("button", { name: button, exact: true }).click();
      await expect(page.getByRole("region", { name: surface, exact: true })).toBeVisible();
      const companion = page.getByRole("complementary", { name: "Current conversation companion" });
      const chat = companion.getByRole("button", { name: "Chat", exact: true });
      const widgets = companion.getByRole("button", { name: "Widgets", exact: true });
      await expect(chat).toHaveAttribute("aria-pressed", "true");
      await expect(companion.getByRole("button", { name: /^To-?dos/ })).toHaveCount(0);
      await expect(composer).toHaveValue("Keep this Project Chat draft");
      await expectGeometry();
      if (button === "Project Canvas") {
        const split = page.getByRole("separator", { name: "Resize current session sidebar" });
        for (let step = 0; step < 8; ++step) await split.press("ArrowLeft");
        await expect(widgets).toHaveText("Widgets");
      }
      await widgets.press("Enter");
      await expect(widgets).toBeFocused();
      await expect(frame.getByText("Local count: 1", { exact: true })).toBeVisible();
      await expect(composer).toBeHidden();
      await expect(chat).toHaveAttribute("aria-pressed", "false");
      await expect(widgets).toHaveAttribute("aria-pressed", "true");
      if (button === "Project Canvas") await screenshot("workspace-canvas-widget.png");
      await chat.press("Space");
      await expect(chat).toBeFocused();
      await expect(composer).toHaveValue("Keep this Project Chat draft");
      await expect(page.getByRole("searchbox", { name: "Search to-dos" })).toHaveCount(0);
      if (button === "Project Canvas") {
        await expect(dismiss).toBeVisible();
        await screenshot("workspace-canvas-chat.png");
      }
    }
    await resizeWindow(760);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(760);
    await expectGeometry();
    await modes.getByRole("button", { name: "Main", exact: true }).click();
    await expectGeometry();
    await dismiss.press("Enter");
    await expect(dismiss).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Keep this Project Chat draft");
    await todos.click();
    await expect(workspace.getByRole("button", { name: item.title, exact: true })).toBeVisible();
    const stored = JSON.parse(await readFile(applicationFile, "utf8")).data.projects[0];
    expect(stored.todos.items[0]).toMatchObject(item);
    expect(stored.todoRecommendation).toEqual(project.todoRecommendation);

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setMinimumSize(480, 600),
    );
    await resizeWindow(640);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(640);
    await expectGeometry();
    await widgets.press("Enter");
    // In the narrow overlay, the widget must paint in front of the Workspace surface.
    await frame.getByRole("button", { name: "Change local count" }).click();
    await expect(frame.getByText("Local count: 2", { exact: true })).toBeVisible();
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
