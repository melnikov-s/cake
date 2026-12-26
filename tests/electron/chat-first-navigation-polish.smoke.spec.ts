import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

async function expectTitlebarAlignment(application: ElectronApplication, page: Page) {
  if (process.platform !== "darwin") return;
  const window = await application.browserWindow(page);
  let lights = await window.evaluate((native) => native.getWindowButtonPosition());
  expect(lights).not.toBeNull();
  let center = lights!.y + 7;
  const first = page
    .getByRole("group", { name: "Conversation workspace" })
    .getByRole("button")
    .first();
  // The shell header carries the modes and the Workspace toggle on the traffic-light line;
  // the Workspace's own To-dos/Sessions strip sits below it (468c9f44, 3d30e85c).
  const targets = [first, page.getByRole("button", { name: "Close Workspace", exact: true })];
  await expect
    .poll(async () => {
      lights = await window.evaluate((native) => native.getWindowButtonPosition());
      if (!lights) return false;
      center = lights.y + 7;
      const boxes = await Promise.all(targets.map((target) => target.boundingBox()));
      return boxes.every((box) => box && Math.abs(box.y + box.height / 2 - center) < 0.75);
    })
    .toBe(true);
  test
    .info()
    .annotations.push({ type: "native-titlebar", description: JSON.stringify({ lights, center }) });
  const firstBounds = (await first.boundingBox())!;
  const zoomRight = lights!.x + 2 * 23 + 14;
  expect(firstBounds.x).toBeGreaterThanOrEqual(zoomRight);
  const railBounds = (await page.locator('[data-slot="project-rail"]').boundingBox())!;
  expect(railBounds.y).toBeGreaterThan(center + 7);
  await expect(first).toHaveCSS("-webkit-app-region", "no-drag");
  await expect(page.locator('[data-slot="window-controls-drag-region"]')).toHaveCSS(
    "-webkit-app-region",
    "drag",
  );
  await test.info().attach("native-titlebar-alignment", {
    body: JSON.stringify({ lights, center, firstBounds, railBounds }),
    contentType: "application/json",
  });
}

test("narrow navigation overlays labels, keeps overflowing projects reachable and returns from dedicated application views", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-navigation-polish-"));
  const paths = {
    cakeHome: join(temporary, "cake-home"),
    project: join(temporary, "project"),
    userData: join(temporary, "user-data"),
  };
  const scenario = findVisualCaptureScenario("chat-first-navigation")!;
  const cleanup = await scenario.seed(paths, "dark");
  const repositoryRoot = resolve(import.meta.dirname, "../..");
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
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(960, 784),
    );
    await scenario.prepare(page, "project-todos", application);
    const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
    const input = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    await input.click();
    await expect(input).toBeFocused();
    await input.pressSequentially("Preserve this conversation draft");
    await page.mouse.move(500, 220);
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(54);
    await expectTitlebarAlignment(application, page);
    const workspaceControlBounds = async () => {
      const tools = page.getByRole("group", { name: "Workspace tools", exact: true });
      const titleBarHeight = await tools.evaluate((element) =>
        Number.parseFloat(
          getComputedStyle(element.closest('[data-slot="workspace-native-header"]')!).height,
        ),
      );
      return Promise.all(
        [
          tools,
          page.getByRole("button", { name: "Main", exact: true }),
          page.getByRole("button", { name: "VS Code", exact: true }),
          page.getByRole("button", { name: "Browser", exact: true }),
          tools.getByRole("button", { name: "Terminal", exact: true }),
        ].map(async (control) => {
          const box = await control.boundingBox();
          return box && { ...box, y: box.y - titleBarHeight / 2 };
        }),
      );
    };
    // The options button shows its side-chat count inline, so the tools to its left shift with
    // the count. Measure them from that button; its own right edge is the fixed anchor.
    const optionsBounds = async () =>
      (await page.getByRole("button", { name: /^Conversation options/ }).boundingBox())!;
    const fromOptions = (
      box: { x: number; y: number; width: number; height: number } | null | undefined,
      options: { x: number },
    ) => ({ ...box!, x: box!.x - options.x });
    const chatOptions = await optionsBounds();
    const chatControlBounds = await workspaceControlBounds();
    expect(chatControlBounds.every(Boolean)).toBe(true);
    await expect(page.getByRole("button", { name: "Project Canvas", exact: true })).toBeVisible();
    const workspace = page.locator('[data-slot="workspace"]');
    const before = (await workspace.boundingBox())!;
    const projects = rail.locator('[data-slot="project-rail-scroll"]');
    expect(await projects.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );
    const footerBefore = (await rail
      .getByRole("button", { name: "Settings", exact: true })
      .boundingBox())!;
    await rail.hover();
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(240);
    for (const name of ["Search sessions", "Settings", "Automations", "Artifacts"])
      await expect(
        rail.getByRole("button", { name, exact: true }).locator('[data-slot="icon-button-label"]'),
      ).toBeVisible();
    // Icon-only rail controls: the heading + and the browser-sharing status dot.
    await expect(rail.getByRole("button", { name: "Add project", exact: true })).toBeVisible();
    await expect(
      rail.getByRole("button", { name: "Browser sharing: Offline — go online", exact: true }),
    ).toBeVisible();
    expect((await workspace.boundingBox())!.x).toBe(before.x);
    expect((await workspace.boundingBox())!.width).toBe(before.width);
    const last = rail.getByRole("button", {
      name: "Open Project Chat for project-28",
      exact: true,
    });
    await last.focus();
    await page.mouse.move(500, 220);
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(240);
    await expect(last).toBeFocused();
    expect(await projects.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(
      (await rail.getByRole("button", { name: "Settings", exact: true }).boundingBox())!.y,
    ).toBe(footerBefore.y);
    await page.keyboard.press("Shift+Tab");
    await expect(rail.locator(":focus")).toHaveCount(1);
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(240);
    for (const name of ["Settings", "Automations"]) {
      await rail.getByRole("button", { name, exact: true }).click();
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(rail).toHaveCount(0);
      await expect(workspace).not.toHaveAttribute("data-session-id");
      await expect(page.locator('[data-slot="session-pane"]')).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toHaveCount(0);
      await expect(page.getByRole("complementary", { name: "Workspace", exact: true })).toHaveCount(
        0,
      );
      expect((await workspace.boundingBox())!.x).toBe(0);
      await expect(page.locator('[data-slot="shell-workspace-toggle"]')).toHaveCount(0);
      expect(
        await (await application.browserWindow(page)).evaluate((native) => native.isFullScreen()),
      ).toBe(false);
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      await expect(input).toHaveValue("Preserve this conversation draft");
      await expect(workspace).toHaveAttribute("data-session-id", /^project-chat:/);
    }
    await rail.getByRole("button", { name: "Artifacts", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "Search artifact library" })).toBeVisible();
    await expect(workspace).not.toHaveAttribute("data-session-id");
    await expect(page.locator('[data-slot="session-pane"]')).toHaveCount(0);
    await expect(
      rail.locator('[aria-label^="Open Project Chat for"][aria-current="page"]'),
    ).toHaveCount(0);
    await expect(rail.getByRole("button", { name: "Artifacts", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.getByRole("button", { name: "Close all artifacts", exact: true }).click();
    await expect(input).toHaveValue("Preserve this conversation draft");
    await expect(workspace).toHaveAttribute("data-session-id", /^project-chat:/);
    await expect(
      rail.locator('[aria-label^="Open Project Chat for"][aria-current="page"]'),
    ).toHaveCount(1);
    const accessory = page.getByRole("complementary", { name: "Workspace", exact: true });
    await accessory.getByRole("button", { name: /^(?:Project|All) Sessions,/ }).click();
    await expect(
      accessory.getByRole("button", { name: "New session in this project", exact: true }),
    ).toBeVisible();
    await rail.getByRole("button", { name: "New session", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New session", exact: true })).toBeVisible();
    await page
      .getByRole("dialog", { name: "New session", exact: true })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await scenario.prepare(page, "browser", application);
    await expectTitlebarAlignment(application, page);
    await expect(page.getByRole("button", { name: "Project Canvas", exact: true })).toHaveCount(0);
    const browserControlBounds = await workspaceControlBounds();
    // Project Chat adds Canvas to the centered switcher. The outer group and terminal
    // retain their anchors; compare the individual mode buttons within the same Session.
    const browserOptions = await optionsBounds();
    expect(browserOptions.x + browserOptions.width).toBe(chatOptions.x + chatOptions.width);
    for (const index of [0, -1])
      expect(fromOptions(browserControlBounds.at(index), browserOptions)).toEqual(
        fromOptions(chatControlBounds.at(index), chatOptions),
      );
    const mainMode = page.getByRole("button", { name: "Main", exact: true });
    await mainMode.click();
    await expect(mainMode).toHaveAttribute("aria-pressed", "true");
    expect(await workspaceControlBounds()).toEqual(browserControlBounds);
    await page.getByRole("button", { name: "Browser", exact: true }).click();
    await expect(page.getByRole("region", { name: "Browser workspace" })).toBeVisible();
    const splitter = (await page
      .getByRole("separator", { name: "Resize current session sidebar", exact: true })
      .boundingBox())!;
    const toolControl = (await page
      .getByRole("button", { name: "VS Code", exact: true })
      .boundingBox())!;
    expect(splitter.y).toBeGreaterThanOrEqual(toolControl.y + toolControl.height);
    await page.getByRole("combobox", { name: "Message", exact: true }).click();
    await page.mouse.move(500, 220);
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(54);
    // The DOM canvas does not move; its actual native child view clears the rail overlay.
    const canvasBefore = await page.locator('[aria-label="Browser viewport"]').boundingBox();
    await rail.hover();
    await expect.poll(async () => (await rail.boundingBox())!.width).toBe(240);
    await expect
      .poll(async () =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.contentView.children.some((view) => {
            const bounds = view.getBounds();
            return bounds.x >= 240 && bounds.width > 0;
          }),
        ),
      )
      .toBe(true);
    expect(await page.locator('[aria-label="Browser viewport"]').boundingBox()).toEqual(
      canvasBefore,
    );
    await expect(
      rail
        .getByRole("button", { name: "Settings", exact: true })
        .locator('[data-slot="icon-button-label"]'),
    ).toBeVisible();
    const workerInput = page.getByRole("combobox", { name: "Message", exact: true });
    await workerInput.click();
    await workerInput.pressSequentially("Keep the Browser conversation draft");
    await rail.getByRole("button", { name: "Automations", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Automations", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await expect(workerInput).toHaveValue("Keep the Browser conversation draft");
    await expect(page.getByRole("button", { name: "Browser", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const touchMedia = await page.evaluate(() => matchMedia("(hover: none)").matches);
    test.info().annotations.push({ type: "touch-css-media", description: String(touchMedia) });
    await test.info().attach("touch-media", {
      body: JSON.stringify({ touchMedia }),
      contentType: "application/json",
    });
    if (touchMedia) {
      await workerInput.focus();
      await expect.poll(async () => (await rail.boundingBox())!.width).toBe(54);
      const reveal = rail.getByRole("button", { name: "Show navigation labels", exact: true });
      await expect(reveal).toBeVisible();
      const target = (await reveal.boundingBox())!;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }],
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(reveal).toBeFocused();
      await expect.poll(async () => (await rail.boundingBox())!.width).toBe(240);
      await expect(
        rail
          .getByRole("button", { name: "Settings", exact: true })
          .locator('[data-slot="icon-button-label"]'),
      ).toBeVisible();
    } else {
      test.info().annotations.push({
        type: "coverage-limit",
        description:
          "Desktop Electron did not expose coarse-pointer CSS media under touch emulation; physical touch not verified.",
      });
    }
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.detach();
    await scenario.prepare(page, "vscode", application);
    await expectTitlebarAlignment(application, page);
    expect(await workspaceControlBounds()).toEqual(browserControlBounds);
    const windows = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((native) => ({
        visible: native.isVisible(),
        focused: native.isFocused(),
      })),
    );
    expect(windows.every((native) => !native.visible && !native.focused)).toBe(true);
  } finally {
    await application.close();
    if (typeof cleanup === "function") await cleanup();
    await rm(temporary, { recursive: true, force: true });
  }
});
