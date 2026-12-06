import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { widgetTabsScenario } from "../../scripts/visual-capture/scenarios";
import { workingDirectorySessionPath } from "../../src/services/storage/session-files";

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
    const seedRow = async (path: string, id: string, title: string, day: number) => {
      const directory = workingDirectorySessionPath(path, join(paths.cakeHome, "pi", "sessions"));
      const timestamp = new Date(Date.UTC(2026, 0, day)).toISOString();
      await mkdir(directory, { recursive: true });
      const file = join(
        directory,
        `2026-01-${String(day).padStart(2, "0")}T00-00-00-000Z_${id}.jsonl`,
      );
      const rows = [
        { type: "session", version: 3, id, timestamp, cwd: path },
        { type: "session_info", id: "001", parentId: null, timestamp, name: title },
      ];
      await writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
      await utimes(file, new Date(timestamp), new Date(timestamp));
    };
    const other = state.data.projects[1].path;
    await seedRow(paths.project, "review-release", "Review release checklist", 8);
    await seedRow(other, "verify-build", "Verify build output", 10);
    state.data.unreadSessionIds = ["review-release"];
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
    const paneTitle = page.locator('[data-slot="workspace-title"]');
    const projectIdentity = page.getByRole("navigation", { name: "Project identity" });
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    const todos = workspace.getByRole("button", { name: /^To-dos/ });
    const widgets = workspace.getByRole("button", { name: "Widgets", exact: true });
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    const dismiss = page.getByRole("button", { name: "Dismiss recommendation" });
    const companion = page.getByRole("complementary", { name: "Current conversation companion" });
    const main = page.locator('[data-slot="workspace-surface"]');
    const expectGeometry = async (primary = main, pane?: Locator) => {
      const canvas = (await primary.getAttribute("aria-label")) === "Project Canvas workspace";
      await expect(canvas ? paneTitle : projectIdentity).toHaveText("Widget workspace");
      await expect(canvas ? projectIdentity : paneTitle).toHaveCount(0);
      if (!canvas) {
        await expect(
          projectIdentity.getByRole("button", { name: "Widget workspace", exact: true }),
        ).toBeVisible();
        await expect(projectIdentity.locator('[data-slot="avatar"]')).toBeVisible();
      }
      const geometry = await modes.evaluate((element) => {
        const mode = element.getBoundingClientRect();
        const header = element.closest('[data-slot="workspace-native-header"]')!;
        const project = header.querySelector('[data-slot="window-project-identity"]');
        const title = document.querySelector('[data-slot="workspace-title"]');
        const history = header
          .querySelector('[aria-label="Conversation history"]')!
          .getBoundingClientRect();
        const controls = document.querySelector('[data-slot="window-controls-drag-region"]')!;
        const toggle = document.querySelector('[data-slot="shell-workspace-controls"]')!;
        return {
          clearsToggle: mode.right <= toggle.getBoundingClientRect().left,
          clearsControls: mode.left >= controls.getBoundingClientRect().right,
          titleInPlace: project
            ? project.getBoundingClientRect().left >= history.right &&
              project.getBoundingClientRect().right <= mode.left
            : title!.getBoundingClientRect().top >= header.getBoundingClientRect().bottom,
          fits: document.documentElement.scrollWidth === innerWidth,
        };
      });
      expect(geometry).toMatchObject({
        clearsControls: true,
        clearsToggle: true,
        titleInPlace: true,
        fits: true,
      });
      const center = async (locator: Locator) => {
        const box = (await locator.boundingBox())!;
        return box.x + box.width / 2;
      };
      await expect
        .poll(async () => {
          const mode = (await modes.boundingBox())!;
          const history = (await page
            .getByRole("group", { name: "Conversation history", exact: true })
            .locator("..")
            .boundingBox())!;
          const expected = Math.max(
            await center(primary),
            history.x + history.width + mode.width / 2 + (canvas ? 0 : 72),
          );
          return Math.abs(mode.x + mode.width / 2 - expected);
        })
        .toBeLessThan(1.1);
      if (pane) {
        const strip = pane.locator('[data-slot="workspace-tab-strip"]');
        const surface = pane.locator('[data-slot="workspace-navigator-surface"]');
        await expect
          .poll(async () => {
            const tabs = await strip.evaluate((element) => {
              const buttons = [...element.querySelectorAll("button")].filter(
                (button) =>
                  !button.closest("[inert]") && getComputedStyle(button).visibility === "visible",
              );
              const rects = buttons.map((button) => button.getBoundingClientRect());
              return (
                (Math.min(...rects.map((rect) => rect.left)) +
                  Math.max(...rects.map((rect) => rect.right))) /
                2
              );
            });
            return Math.abs(tabs - (await center(surface)));
          })
          .toBeLessThan(1.1);
      } else {
        await expect(page.locator('[data-slot="workspace-tab-strip"]')).toHaveCount(0);
      }
    };
    const drag = async (split: Locator, delta: number, verify: () => Promise<void>) => {
      const box = (await split.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      try {
        await page.mouse.move(x + delta, y, { steps: 6 });
        await verify();
      } finally {
        await page.mouse.up();
      }
    };
    await expectGeometry(main, workspace);
    await expect(dismiss).toBeVisible();
    await expect(todos).toHaveAttribute("aria-pressed", "true");
    await expect(workspace.getByRole("button", { name: item.title, exact: true })).toBeVisible();
    const split = page.getByRole("separator", { name: "Resize Workspace", exact: true });
    const beforeSplit = (await workspace.boundingBox())!.width;
    await drag(split, -260, async () => {
      await expect
        .poll(async () => (await workspace.boundingBox())!.width)
        .toBeGreaterThan(beforeSplit + 100);
      await expectGeometry(main, workspace);
    });
    await expect
      .poll(async () => (await workspace.boundingBox())!.width)
      .toBeGreaterThan(beforeSplit + 100);
    await expectGeometry(main, workspace);
    await expect(widgets).toHaveText("Widgets");
    await screenshot("workspace-chat-todos.png");
    const surfaceStyle = (pane: Locator) =>
      pane.locator('[data-slot="workspace-navigator-surface"]').evaluate((surface) => {
        const { backgroundColor, borderRadius, borderWidth, boxShadow } = getComputedStyle(surface);
        const header = surface.querySelector("header")!.getBoundingClientRect();
        const input = surface
          .querySelector('[aria-label="Search to-dos"]')!
          .getBoundingClientRect();
        return {
          backgroundColor,
          borderRadius,
          borderWidth,
          boxShadow,
          headerHeight: header.height,
          searchOffset: input.top - header.top,
          searchInset: input.left - header.left,
        };
      });
    const chatStyle = await surfaceStyle(workspace);
    const supportingNames = [/^To-dos\b/, /^Project Sessions\b/, /^My Sessions\b/];
    const tabNames = (pane: Locator) =>
      Promise.all(
        supportingNames.map((name) =>
          pane
            .getByRole("button", { name })
            .filter({ visible: true })
            .first()
            .getAttribute("aria-label"),
        ),
      );
    const chatNames = await tabNames(workspace.getByRole("group", { name: "Workspace content" }));

    await widgets.press("Enter");
    await expect(widgets).toBeFocused();
    await expect(widgets).toHaveAttribute("aria-pressed", "true");
    const frame = page.locator('[data-widget-attachment="activity-tab"] iframe').contentFrame();
    await frame.getByRole("button", { name: "Change local count" }).click();
    await expect(frame.getByText("Local count: 1", { exact: true })).toBeVisible();
    await expect(workspace.getByRole("searchbox", { name: "Search to-dos" })).toHaveCount(0);
    await screenshot("workspace-chat-widget.png");
    await workspace.getByRole("button", { name: /^Project Sessions/ }).click();
    const projectSessions = workspace.getByRole("region", {
      name: "Project Sessions",
      exact: true,
    });
    await expect(
      projectSessions.getByRole("heading", { name: "My Sessions", exact: true }),
    ).toBeVisible();
    await expect(
      projectSessions.getByRole("heading", { name: "Delegated", exact: true }),
    ).toBeVisible();
    await expect(
      projectSessions.getByRole("button", { name: "Delegated", exact: true }),
    ).toHaveCount(0);
    await expect(
      projectSessions.getByText("Review release checklist", { exact: true }),
    ).toBeVisible();
    await expect(projectSessions.getByText("Verify build output", { exact: true })).toHaveCount(0);
    const myRow = projectSessions.locator('.session-item[data-session-id="review-release"]');
    await expect(myRow.getByRole("img", { name: "Ready, unread" })).toBeVisible();
    await expect(
      page
        .getByRole("button", { name: "Open Project Chat for Widget workspace" })
        .getByRole("img", { name: "Unread sessions in Widget workspace" }),
    ).toBeVisible();
    await screenshot("project-sessions-wide.png");
    await split.press("Home");
    await expectGeometry(main, workspace);
    for (let i = 0; i < 3; ++i) await split.press("Shift+ArrowLeft");
    await workspace.getByRole("button", { name: /^My Sessions/ }).click();
    const mine = workspace.getByRole("region", { name: "My Sessions", exact: true });
    await expect(mine.getByRole("heading")).toHaveCount(0);
    const sessionRows = mine.locator('[data-slot="conversation-navigator-row"]');
    await expect(sessionRows).toHaveCount(3);
    await expect(sessionRows.first()).toContainText("Review release checklist");
    await expect(sessionRows.first().getByRole("img", { name: "Ready, unread" })).toBeVisible();
    await expect(
      sessionRows.locator('.session-title [data-slot="session-source"] [data-slot="avatar"]'),
    ).toHaveCount(3);
    await expectGeometry(main, workspace);
    await screenshot("my-sessions-narrow.png");
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await expectGeometry();
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
    await expectGeometry(main, workspace);
    await expect(mine).toBeVisible();
    await split.press("End");
    await expect(widgets).toHaveAttribute("aria-pressed", "false");
    await widgets.click();
    await expect(frame.getByText("Local count: 1", { exact: true })).toBeVisible();

    await composer.fill("Keep this Project Chat draft");
    for (const [button, surface] of [
      ["Browser", "Browser workspace"],
      ["VS Code", "VS Code workspace"],
      ["Project Canvas", "Project Canvas workspace"],
    ]) {
      await modes.getByRole("button", { name: button, exact: true }).click();
      const tool = page.getByRole("region", { name: surface, exact: true });
      await expect(tool).toBeVisible();
      const chat = companion.getByRole("button", { name: "Chat", exact: true });
      const widgets = companion.getByRole("button", { name: "Widgets", exact: true });
      await expect(chat).toHaveAttribute("aria-pressed", "true");
      await expect(composer).toHaveValue("Keep this Project Chat draft");
      await expectGeometry(tool, companion);
      if (button !== "Project Canvas") {
        const split = page.getByRole("separator", { name: "Resize current session sidebar" });
        await split.press("Home");
        for (let i = 0; i < 7; ++i) await split.press("Shift+ArrowLeft");
        const tabs = companion.getByRole("group", { name: "Companion content" });
        expect(await tabNames(tabs)).toEqual(chatNames);
        const toolTodos = tabs.getByRole("button", { name: supportingNames[0] });
        await toolTodos.press("Enter");
        await expect(toolTodos).toBeFocused();
        await expect(toolTodos).toHaveAttribute("aria-pressed", "true");
        await expect(composer).toBeHidden();
        await expect(
          companion.getByRole("button", { name: item.title, exact: true }),
        ).toBeVisible();
        expect(await surfaceStyle(companion)).toEqual(chatStyle);
        await expectGeometry(tool, companion);
        const modeName = button === "Browser" ? "browser" : "code";
        if (button === "VS Code") await expect(tool.getByText(/^Starting VS Code/)).toBeHidden();
        await screenshot(`workspace-${modeName}-todos.png`);
        await tabs.getByRole("button", { name: supportingNames[1] }).click();
        await expect(
          companion.getByText("Review release checklist", { exact: true }),
        ).toBeVisible();
        await tabs.getByRole("button", { name: supportingNames[2] }).click();
        await expect(companion.getByText("Verify build output", { exact: true })).toBeVisible();
        await resizeWindow(760);
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(760);
        await expectGeometry(tool, companion);
        await split.press("Home");
        await expect(tabs.locator("..")).toHaveAttribute("data-stage", /^(icons|overflow)$/);
        // Compact tabs still accept pointer and keyboard activation.
        await toolTodos.click();
        await expect(companion.getByRole("searchbox", { name: "Search to-dos" })).toBeVisible();
        const compact = await tabs.evaluate((row) => ({
          content: row.scrollWidth,
          visible: row.clientWidth,
          strip: row.parentElement!.clientWidth,
          stage: row.parentElement!.dataset.stage,
        }));
        expect(compact.content, JSON.stringify(compact)).toBeLessThanOrEqual(compact.visible);
        await expect(tabs.getByRole("button", { name: supportingNames[2] })).toHaveText("3");
        await expectGeometry(tool, companion);
        await screenshot(`workspace-${modeName}-narrow.png`);
        await chat.press("Space");
        await expect(composer).toHaveValue("Keep this Project Chat draft");
        await resizeWindow(1360);
        for (let i = 0; i < 7; ++i) await split.press("Shift+ArrowLeft");
      }
      if (button === "Project Canvas") {
        const split = page.getByRole("separator", { name: "Resize current session sidebar" });
        const before = (await companion.boundingBox())!.width;
        await drag(split, -160, async () => {
          await expect
            .poll(async () => (await companion.boundingBox())!.width)
            .toBeGreaterThan(before + 100);
          await expectGeometry(tool, companion);
        });
        await expect
          .poll(async () => (await companion.boundingBox())!.width)
          .toBeGreaterThan(before + 100);
        await expect(widgets).toBeVisible();
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        await expectGeometry(tool);
        await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
        await expectGeometry(tool, companion);
        await expect(chat).toHaveAttribute("aria-pressed", "true");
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
    await expectGeometry(
      page.getByRole("region", { name: "Project Canvas workspace", exact: true }),
      companion,
    );
    await modes.getByRole("button", { name: "Main", exact: true }).click();
    await expectGeometry(main, workspace);
    await dismiss.press("Enter");
    await expect(dismiss).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Keep this Project Chat draft");
    await todos.click();
    await expect(workspace.getByRole("button", { name: item.title, exact: true })).toBeVisible();
    await workspace.getByRole("button", { name: `Focus to-do: ${item.title}` }).press("Enter");
    const pane = page.locator('[data-slot="session-pane"]');
    const focusBar = pane.locator('[data-slot="selection-bar"]');
    await expect(focusBar).toContainText(item.title);
    expect((await focusBar.boundingBox())!.y).toBe((await pane.boundingBox())!.y);
    await screenshot("workspace-chat-todo-focus.png");
    await focusBar.getByRole("button", { name: "Clear to-do focus" }).click();
    await expect(focusBar).toHaveCount(0);
    const stored = JSON.parse(await readFile(applicationFile, "utf8")).data.projects[0];
    expect(stored.todos.items[0]).toMatchObject(item);
    expect(stored.todoRecommendation).toEqual(project.todoRecommendation);

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setMinimumSize(480, 600),
    );
    await resizeWindow(640);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(640);
    await expectGeometry(main, workspace);
    await widgets.press("Enter");
    // In the narrow overlay, the widget must paint in front of the Workspace surface.
    await frame.getByRole("button", { name: "Change local count" }).click();
    await expect(frame.getByText("Local count: 2", { exact: true })).toBeVisible();
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
