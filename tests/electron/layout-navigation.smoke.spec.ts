import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  chromium,
  devices,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { findVisualCaptureScenario, seedArtifact } from "../../scripts/visual-capture/scenarios";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { openAutomations, seedAutomationVisualFixture } from "../fixtures/automations";
import { windowState } from "../fixtures/window-state";
import { fixtureModelChange, writeFixtureModels } from "./fixtures/fixture-model";
import { expect, test } from "./fixtures/shared-cake";
import { openSessionById, openSettings, showSessions } from "./fixtures/workspace-navigation";
import { browserRail } from "../integration/fixtures/browser-navigation";

test.describe.configure({ mode: "parallel" });

const repository = resolve(import.meta.dirname, "../..");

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

test("narrow navigation overlays labels, keeps overflowing projects reachable and returns from dedicated application views", async ({
  openCake,
}) => {
  test.setTimeout(180_000);
  const scenario = findVisualCaptureScenario("chat-first-navigation")!;
  const { application, page } = await openCake({ seed: (paths) => scenario.seed(paths, "dark") });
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
  expect((await rail.getByRole("button", { name: "Settings", exact: true }).boundingBox())!.y).toBe(
    footerBefore.y,
  );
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
  const browserControlBounds = await workspaceControlBounds();
  // The outer group and terminal retain their anchors.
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
  expect(await page.locator('[aria-label="Browser viewport"]').boundingBox()).toEqual(canvasBefore);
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
});

for (const theme of ["light", "dark"] as const) {
  test(`session home button returns directly home with keyboard access and stable layout (${theme})`, async ({
    openCake,
  }) => {
    test.setTimeout(90_000);
    const sessionId = "session-home-fixture";
    const { application, page } = await openCake({
      seed: async ({ cakeHome, project, userData }) => {
        const timestamp = new Date(0).toISOString();
        const sessionDirectory = cakeWorkspaceSessionDirectory(
          project,
          join(cakeHome, "pi", "sessions"),
        );
        await mkdir(sessionDirectory, { recursive: true });
        await writeFile(
          join(userData, "window-state.json"),
          windowState({ project, sessionId, theme }),
        );
        await writeFile(
          join(cakeHome, "state", "application.json"),
          JSON.stringify({
            version: 7,
            data: {
              ...defaultApplicationState(),
              projects: [
                {
                  path: project,
                  name: "Home fixture",
                  addedAt: timestamp,
                  lastOpenedAt: timestamp,
                },
              ],
            },
          }),
        );
        await writeFile(
          join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
          [
            { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
            // The runtime, and its injected context, starts only with a saved model (81eb383b).
            fixtureModelChange(timestamp),
            {
              type: "session_info",
              id: "title",
              parentId: "model",
              timestamp,
              name: "Session navigation: clearer breadcrumbs and parent-home navigation",
            },
          ]
            .map((entry) => JSON.stringify(entry))
            .join("\n") + "\n",
        );
        // Never prompted: opening the Session only starts its runtime.
        await writeFixtureModels(cakeHome, { baseUrl: "http://127.0.0.1:1/v1" });
      },
    });
    await application.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 900),
      theme === "light" ? 1200 : 900,
    );
    const back = page.getByRole("button", {
      name: "Back to Project Chat for Home fixture",
      exact: true,
    });
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Open Project Chat for Home fixture", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
    ).toBeVisible();
    await expect(back).toHaveCount(0);
    const sessions = await showSessions(page);
    await sessions
      .locator(`[data-session-id="${sessionId}"]`)
      .getByRole("button", { name: /^Session navigation/ })
      .click();
    await expect(back).toBeVisible({ timeout: 20_000 });
    const breadcrumb = page.getByRole("navigation", { name: "Conversation identity" });
    await expect(breadcrumb).toContainText("Session navigation");
    const currentTitle = breadcrumb.locator('[aria-current="page"]');
    await expect(currentTitle).toHaveCSS("font-weight", "500");
    await expect(breadcrumb.getByRole("button", { name: "Cake Chat", exact: true })).toHaveCount(0);
    const projectButton = breadcrumb.getByRole("button", { name: "Home fixture", exact: true });
    await expect(projectButton).toHaveCSS("font-weight", "400");
    await expect(projectButton.locator('[data-slot="avatar"] img')).toHaveAttribute(
      "src",
      (await page
        .getByRole("button", { name: "Open Project Chat for Home fixture", exact: true })
        .locator('[data-slot="avatar"] img')
        .getAttribute("src"))!,
    );
    const titleContrast = await currentTitle.evaluate((element) => {
      const foreground = getComputedStyle(element).color;
      const background = getComputedStyle(document.body).backgroundColor;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      const luminance = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const fg = luminance(foreground);
      const bg = luminance(background);
      return {
        foreground,
        primaryForeground: getComputedStyle(document.body).color,
        contrast: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
      };
    });
    expect(titleContrast.foreground).toBe(titleContrast.primaryForeground);
    expect(titleContrast.contrast).toBeGreaterThanOrEqual(4.5);
    await expect(page.locator('[data-slot="context-group"]').first()).toBeVisible();
    await mkdir(join(repository, ".visual-captures"), { recursive: true });
    const header = page.locator('[data-slot="workspace-native-header"]');
    await expect(header.getByRole("navigation", { name: "Session home" })).toBeVisible();
    await header.screenshot({
      path: join(repository, `.visual-captures/session-title-${theme}.png`),
    });
    await page.screenshot({
      path: join(repository, `.visual-captures/session-chat-home-${theme}.png`),
    });
    const button = (await back.boundingBox())!;
    const identityBounds = (await breadcrumb.boundingBox())!;
    await expect(back).toHaveCount(1);
    // Back stays in the title bar; the path heads the chat below it.
    expect(identityBounds.y).toBeGreaterThan(button.y + button.height);
    const transcript = page.locator(".transcript").first();
    expect((await transcript.boundingBox())!.y).toBeGreaterThan(button.y + button.height);
    const layoutWithAndWithoutButton = await back.evaluate((element) => {
      const nav = element.closest("nav")!;
      const workspace = document.querySelector('[data-slot="workspace"]')!;
      const measure = () =>
        [
          workspace,
          workspace.querySelector(".transcript")!,
          workspace.querySelector('[role="combobox"]')!,
        ].map((node) => node.getBoundingClientRect().toJSON());
      const visible = measure();
      const previousDisplay = nav.style.display;
      try {
        nav.style.display = "none";
        return { visible, hidden: measure() };
      } finally {
        nav.style.display = previousDisplay;
      }
    });
    expect(layoutWithAndWithoutButton.hidden).toEqual(layoutWithAndWithoutButton.visible);
    expect(button.width).toBe(28);
    expect(button.height).toBe(28);
    expect(
      await back.evaluate((element) => parseFloat(getComputedStyle(element).borderRadius)),
    ).toBeGreaterThanOrEqual(button.width / 2);
    await back.hover();
    await expect(
      page.getByRole("tooltip", { name: "Back to Project Chat for Home fixture", exact: true }),
    ).toBeVisible();
    await page.mouse.move(600, 500);
    // The direct Home action remains in keyboard order alongside the title-bar controls.
    await header.locator('[data-slot="workspace-actions"] button:enabled').nth(1).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(back).toBeFocused();
    expect(await back.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      "none",
    );
    await page.screenshot({
      path: join(repository, `.visual-captures/session-chat-home-${theme}-focused.png`),
    });
    // Keep the target reachable when the Workspace becomes a narrow overlay.
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setMinimumSize(360, 600);
      window.setContentSize(480, 900);
    });
    expect(await page.evaluate(() => innerWidth)).toBe(480);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
    await expect(currentTitle).toHaveCSS("white-space", "nowrap");
    // Breadcrumbs ellipsize instead of scrolling (012a7135).
    await expect(breadcrumb).toHaveCSS("overflow-x", "hidden");
    await expect(back).toHaveCount(1);
    await expect(back).toBeVisible();
    const narrow = (await back.boundingBox())!;
    const workspace = page.locator('[data-slot="workspace"]');
    const narrowWorkspace = await workspace.boundingBox();
    expect((await transcript.boundingBox())!.y).toBeGreaterThan(narrow.y + narrow.height);
    const narrowTitle = (await breadcrumb.boundingBox())!;
    expect(narrowTitle.y).toBeGreaterThan(narrow.y + narrow.height);
    expect(narrow.x + narrow.width).toBeLessThan(480);
    expect(
      await back.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
        );
      }),
    ).toBe(true);
    await back.focus();
    await expect(back).toBeFocused();
    await page.screenshot({
      path: join(repository, `.visual-captures/session-chat-home-${theme}-narrow.png`),
    });
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
    ).toBeVisible();
    await expect(back).toHaveCount(0);
    expect(await workspace.boundingBox()).toEqual(narrowWorkspace);
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Open Cake Chat", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible();
    const global = page.getByRole("navigation", { name: "Conversation identity" });
    await expect(global.getByRole("button")).toHaveText(["Cake Chat"]);
    await expect(global.getByRole("button", { name: "Cake Chat", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      page.getByRole("button", { name: /^Back to (Project Chat|Cake Chat)/ }),
    ).toHaveCount(0);
    const windows = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        focused: window.isFocused(),
      })),
    );
    expect(windows.every((window) => !window.visible && !window.focused)).toBe(true);
  });
}

const railSelector = '[data-slot="depth-rails"] > span';
const avatarSelector = '[data-slot="session-leading"] [data-slot="avatar"]';

async function centerX(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.x + box!.width / 2;
}

for (const theme of ["light", "dark"] as const) {
  test(`Sessions guides align with ancestor icons without interfering with the rows (${theme})`, async ({
    openCake,
  }) => {
    const scenario = findVisualCaptureScenario("chat-first-navigation")!;
    const { application: app, page } = await openCake({
      seed: (paths) => scenario.seed(paths, theme),
    });
    await scenario.prepare(page, "panel-sessions", app);
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    const row = (id: string) =>
      workspace.locator(`[data-slot="conversation-navigator-row"][data-session-id="${id}"]`);
    const parent = row("visual-navigation-layout");
    const child = row("visual-navigation-keyboard");
    const grandchild = row("10000000-0000-4000-8000-000000000103");
    const resize = page.getByRole("separator", { name: "Resize Workspace", exact: true });

    async function assertGuides(row: Locator, ancestors: Locator[]) {
      const guides = row.locator(railSelector);
      await expect(guides).toHaveCount(ancestors.length);
      for (const [index, ancestor] of ancestors.entries()) {
        const guide = guides.nth(index);
        await expect(guide).toHaveCSS("border-left-width", "1px");
        const box = await guide.boundingBox();
        expect(box).not.toBeNull();
        expect(
          Math.abs(box!.x + 0.5 - (await centerX(ancestor.locator(avatarSelector)))),
        ).toBeLessThanOrEqual(1);
      }
    }

    for (const key of ["Home", "End"]) {
      await resize.focus();
      await page.keyboard.press(key);
      await assertGuides(parent, []);
      await assertGuides(row("visual-navigation-icons"), []);
      await assertGuides(child, [parent]);
      await assertGuides(grandchild, [parent, child]);
    }

    const title = child.locator(".session-title");
    const initialTitle = await title.boundingBox();
    expect(initialTitle!.width).toBeGreaterThan(60);
    const initialFill = await child.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await title.hover();
    await expect(child).not.toHaveCSS("background-color", initialFill);
    expect(await title.boundingBox()).toEqual(initialTitle);
    await child.locator(".session-row > button").click();
    await expect(child).toHaveAttribute("data-navigation-active", "true");

    await child.getByRole("button", { name: /^Change session labels/ }).click();
    await expect(page.getByRole("group", { name: "Session labels" })).toBeVisible();
    await page.keyboard.press("Escape");
    await parent.getByRole("button", { name: "Collapse UI Layout Refactor" }).click();
    await expect(child).toBeHidden();
    await expect(grandchild).toBeHidden();
    await parent.getByRole("button", { name: "Expand UI Layout Refactor" }).click();
    await assertGuides(child, [parent]);
    await assertGuides(grandchild, [parent, child]);
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`project labels and fixed Workspace toggle (${theme})`, async ({ openCake }) => {
    test.setTimeout(90_000);
    const name = "Cake with a long project name for checking the title bar at narrow window widths";
    const { application, page } = await openCake({
      seed: async (paths) => {
        await writeFile(
          join(paths.userData, "window-state.json"),
          windowState({ project: paths.project, theme }),
        );
        await writeFile(
          join(paths.cakeHome, "state", "application.json"),
          JSON.stringify({
            schemaVersion: 1,
            projects: [
              {
                path: paths.project,
                name,
                addedAt: new Date(0).toISOString(),
                lastOpenedAt: new Date(0).toISOString(),
              },
            ],
          }),
        );
      },
    });
    const window = await application.browserWindow(page);
    await window.evaluate((native) => {
      native.setMinimumSize(320, 320);
      native.setContentSize(960, 784);
    });
    const projectRailButton = page.getByRole("button", {
      name: `Open Project Chat for ${name}`,
      exact: true,
    });
    await projectRailButton.click();
    await expect(
      page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
    ).toBeVisible();
    const header = page.locator('[data-slot="workspace-native-header"]');
    const identity = page.getByRole("navigation", { name: "Conversation identity" });
    await expect(identity.getByRole("button")).toHaveText([name]);
    await expect(page.locator('[data-slot="workspace-header"]')).toHaveCount(0);
    const projectButton = identity.getByRole("button", { name, exact: true });
    const artwork = projectButton.locator('[data-slot="avatar"]');
    await expect(artwork).toHaveAttribute("aria-hidden", "true");
    const source = await projectRailButton.locator('[data-slot="avatar"] img').getAttribute("src");
    await expect(artwork.locator("img")).toHaveAttribute("src", source!);
    await expect(projectButton).toHaveCSS("-webkit-app-region", "no-drag");
    await expect(projectButton).toHaveAttribute("aria-current", "page");
    const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
    await expect(rail.getByRole("button", { name: /^(Open|Close) Workspace$/ })).toHaveCount(0);
    const toggle = page.locator('[data-slot="shell-workspace-toggle"]');
    await expect(toggle).toHaveCount(1);
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    const output = resolve(repository, ".visual-captures");
    await mkdir(output, { recursive: true });
    for (const width of [960, 680]) {
      await window.evaluate((native, width) => native.setContentSize(width, 784), width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await expect(workspace).toBeVisible();
      await expect
        .poll(() =>
          projectButton.evaluate((button) => {
            const header = document.querySelector('[data-slot="workspace-native-header"]')!;
            const column = button.closest('[data-slot="chat-header"]')!.getBoundingClientRect();
            const safeInset = header
              .querySelector('[data-slot="header-safe-inset"]')!
              .getBoundingClientRect();
            const modes = header
              .querySelector('[data-slot="workspace-mode"]')!
              .getBoundingClientRect();
            const actions = header
              .querySelector('[data-slot="workspace-actions"]')!
              .getBoundingClientRect();
            const controls = document
              .querySelector('[data-slot="window-controls-drag-region"]')!
              .getBoundingClientRect();
            const shell = document
              .querySelector('[data-slot="shell-workspace-controls"]')!
              .getBoundingClientRect();
            const artwork = button.querySelector('[data-slot="avatar"]')!.getBoundingClientRect();
            const label = button.lastElementChild!;
            const bounds = button.getBoundingClientRect();
            return {
              separated:
                controls.right <= safeInset.right &&
                safeInset.right <= modes.left &&
                modes.right <= actions.left &&
                actions.right <= shell.left,
              modesCentered: Math.abs(modes.left + modes.width / 2 - innerWidth / 2) <= 1,
              belowTitleBar: column.top >= header.getBoundingClientRect().bottom,
              insideChat: bounds.left >= column.left && bounds.right <= column.right,
              avatarFits: artwork.left >= bounds.left && artwork.right <= bounds.right,
              hasEllipsis:
                getComputedStyle(label).textOverflow === "ellipsis" &&
                label.scrollWidth > label.clientWidth,
            };
          }),
        )
        .toMatchObject({
          separated: true,
          modesCentered: true,
          belowTitleBar: true,
          insideChat: true,
          avatarFits: true,
          ...(width === 680 && { hasEllipsis: true }),
        });
      // Below 700px the open Workspace covers the chat and its header.
      if (width > 700) await projectButton.click({ trial: true });
      const initial = (await toggle.boundingBox())!;
      expect(initial.x + initial.width).toBe(width - 8);
      expect(initial.y).toBeLessThan(40);
      const assertPosition = async () => {
        const current = (await toggle.boundingBox())!;
        expect(current).toEqual(initial);
      };
      await page.screenshot({ path: join(output, `shell-labels-${theme}-${width}-open.png`) });
      await toggle.click();
      await expect(workspace).toHaveCount(0);
      await expect(toggle).toHaveAccessibleName("Open Workspace");
      await assertPosition();
      await projectButton.click({ trial: true });
      await page.screenshot({ path: join(output, `shell-labels-${theme}-${width}-closed.png`) });
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(workspace).toBeVisible();
      await expect(toggle).toHaveAccessibleName("Close Workspace");
      await assertPosition();
      await expect(toggle).toHaveCSS("-webkit-app-region", "no-drag");
      console.log(`${theme} ${width}: open/closed/reopened toggle ${JSON.stringify(initial)}`);
    }
    // The narrow layout removes Workspace's grid track; restore it before interaction.
    await window.evaluate((native) => native.setContentSize(960, 784));
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(960);
    await workspace.getByRole("button", { name: /^(?:Project|All) Sessions,/ }).click();
    await expect(workspace.getByRole("button", { name, exact: true })).toBeVisible();
    await expect(workspace.getByRole("button", { name: "Project Chat", exact: true })).toHaveCount(
      0,
    );
    const windows = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((native) => ({
        visible: native.isVisible(),
        focused: native.isFocused(),
      })),
    );
    expect(windows.every((native) => !native.visible && !native.focused)).toBe(true);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`hover replaces the unread dot with Resolve without opening the session (${theme})`, async ({
    openCake,
  }) => {
    const { page } = await openCake({
      seed: async ({ cakeHome, project, userData }) => {
        const sessionDirectory = cakeWorkspaceSessionDirectory(
          project,
          join(cakeHome, "pi", "sessions"),
        );
        const timestamp = new Date(0).toISOString();
        await mkdir(sessionDirectory, { recursive: true });
        await writeFile(
          join(userData, "window-state.json"),
          windowState({ project, sessionId: "selected", theme }),
        );
        await writeFile(
          join(cakeHome, "state", "application.json"),
          JSON.stringify({
            version: 7,
            data: {
              ...defaultApplicationState(),
              projects: [
                { path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp },
              ],
              unreadSessionIds: ["completed-first", "completed-second"],
            },
          }),
        );
        for (const sessionId of ["selected", "completed-first", "completed-second"]) {
          await writeFile(
            join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
            [
              { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
              {
                type: "message",
                id: `${sessionId}-user`,
                parentId: null,
                timestamp,
                message: {
                  role: "user",
                  content: [{ type: "text", text: sessionId }],
                  timestamp: 0,
                },
              },
            ]
              .map((entry) => JSON.stringify(entry))
              .join("\n") + "\n",
          );
        }
      },
    });
    // Launch starts in global Cake Chat (40566199); open the seeded Session explicitly.
    const sidebar = await openSessionById(page, "selected");
    const selected = sidebar.locator('.session-item[data-session-id="selected"]');
    await expect(selected).toHaveAttribute("data-navigation-active", "true");
    for (const sessionId of ["completed-first", "completed-second"]) {
      const row = sidebar.locator(`.session-item[data-session-id="${sessionId}"]`);
      const dot = row.getByRole("img", { name: "Ready, unread" });
      const action = row.getByRole("button", { name: /^Resolve / });
      await page.mouse.move(0, 0);
      await expect(dot).toBeVisible();
      await expect(action).toHaveCSS("opacity", "0");
      const atRest = (await dot.boundingBox())!;
      const title = row.locator(".session-title");
      const titleAtRest = await title.boundingBox();
      await title.hover();
      await expect(action).toHaveCSS("opacity", "1");
      await expect(dot.locator("..")).toHaveCSS("opacity", "0");
      const reveal = (await action.boundingBox())!;
      expect(reveal.x + reveal.width / 2).toBeCloseTo(atRest.x + atRest.width / 2, 0);
      expect(reveal.y + reveal.height / 2).toBeCloseTo(atRest.y + atRest.height / 2, 0);
      expect(await title.boundingBox()).toEqual(titleAtRest);
      await expect(row).toHaveAttribute("data-navigation-active", "false");
      await page.mouse.move(0, 0);
      await expect(action).toHaveCSS("opacity", "0");
      await expect(dot.locator("..")).toHaveCSS("opacity", "1");
      // The same replacement is available to keyboard users without navigation.
      await action.focus();
      await expect(action).toHaveCSS("opacity", "1");
      await expect(dot.locator("..")).toHaveCSS("opacity", "0");
      await row.hover();
      await action.click();
      await expect(row).toHaveCount(0);
      await expect(selected).toHaveAttribute("data-navigation-active", "true");
    }
  });
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

for (const theme of ["light", "dark"] as const) {
  test(`recursive Sessions rows keep compact geometry during hover, selection and disclosure (${theme})`, async ({
    openCake,
  }) => {
    test.setTimeout(120_000);
    const scenario = findVisualCaptureScenario("chat-first-navigation")!;
    const { application: app, page } = await openCake({
      seed: (paths) => scenario.seed(paths, theme),
    });
    await scenario.prepare(page, "sessions-unread", app);
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    const parent = workspace.locator(
      '[data-slot="conversation-navigator-row"][data-session-id="visual-navigation-layout"]',
    );
    const child = workspace.locator(
      '[data-slot="conversation-navigator-row"][data-session-id="visual-navigation-keyboard"]',
    );
    const header = workspace
      .locator('[data-slot="conversation-navigator-row"][data-relationship="home"]')
      .filter({ has: page.getByRole("button", { name: "cake", exact: true }) });
    // Nothing is delegated here, so the project shows the switch without a Delegated heading.
    const group = workspace.getByRole("region", { name: "cake", exact: true });
    const toggle = group.getByRole("switch", { name: /^Auto-merge:/ });
    const headerStatus = header.locator('[data-slot="own-activity"]');
    const sessionStatus = parent.locator('[data-slot="own-activity"]');
    const headerDot = headerStatus.getByRole("img", { name: "Running", exact: true });
    const sessionDot = sessionStatus.getByRole("img", { name: "Running", exact: true });
    const resize = page.getByRole("separator", { name: "Resize Workspace", exact: true });
    const measurements = [];
    const centerX = (box: { x: number; width: number }) => box.x + box.width / 2;
    for (const width of ["normal", "narrow"] as const) {
      if (width === "narrow") {
        await resize.focus();
        await page.keyboard.press("Home");
        await resize.blur();
      }
      await expect(headerDot).toBeVisible();
      await expect(sessionDot).toBeVisible();
      const track = await bounds(headerStatus);
      const nestedTrack = await bounds(sessionStatus);
      const control = await bounds(toggle);
      const title = await bounds(header.getByRole("button", { name: "cake", exact: true }));
      expect(title.width).toBeGreaterThanOrEqual(64);
      await expect(group.getByRole("heading", { name: "Delegated" })).toHaveCount(0);
      const headerCenter = centerX(await bounds(headerDot));
      const sessionCenter = centerX(await bounds(sessionDot));
      expect(track.width).toBe(24);
      expect(nestedTrack.width).toBe(track.width);
      expect(Math.abs(centerX(track) - headerCenter)).toBeLessThan(0.5);
      expect(Math.abs(headerCenter - sessionCenter)).toBeLessThan(0.5);
      const groupBox = await bounds(group);
      expect(control.x + control.width).toBeLessThanOrEqual(groupBox.x + groupBox.width);
      measurements.push({ width: (await bounds(workspace)).width, headerCenter, sessionCenter });
      if (theme === "light") {
        await test.info().attach(`sessions-status-${width}`, {
          body: await workspace.screenshot({ animations: "disabled" }),
          contentType: "image/png",
        });
      }
    }
    expect(measurements[0]!.width).toBeGreaterThan(measurements[1]!.width);

    for (const key of ["Home", "End"]) {
      await resize.focus();
      await page.keyboard.press(key);
      const width = (await bounds(workspace)).width;
      const tabs = workspace.getByRole("group", { name: "Workspace content" });
      const todos = tabs.getByRole("button", { name: /^To-dos / });
      const sessions = tabs.getByRole("button", { name: /^(?:Project|All) Sessions,/ });
      const todoBox = await bounds(todos);
      const sessionBox = await bounds(sessions);
      // Workspace tabs are content-sized pills of one height, not equal grid cells (c7c99e7f).
      expect(todoBox.height).toBe(sessionBox.height);
      expect(todoBox.height).toBeLessThanOrEqual(32);
      await expect(sessions.getByRole("img", { name: "1 unread", exact: true })).toBeVisible();
      for (const tab of [todos, sessions]) {
        const box = await bounds(tab);
        const spans = await tab.locator("span").all();
        for (const span of spans) {
          const content = await bounds(span);
          expect(content.x).toBeGreaterThanOrEqual(box.x);
          expect(content.x + content.width).toBeLessThanOrEqual(box.x + box.width);
          expect(content.y).toBeGreaterThanOrEqual(box.y);
          expect(content.y + content.height).toBeLessThanOrEqual(box.y + box.height);
        }
      }
      measurements.push({ width, todoBox, sessionBox });
      for (const row of [parent, child]) {
        const title = row.locator(".session-title");
        const action = row.locator(".session-row > button");
        await page.mouse.move(1, 1);
        const initial = await bounds(title);
        const rowBox = await bounds(row);
        expect(rowBox.height).toBeGreaterThanOrEqual(44);
        // Two 20px lines (title; 14px description at its 1.43 line height, 044b644b1) plus
        // 6px padding and a 2px gap. Rows already measured 54px when this bound was added.
        expect(rowBox.height).toBeLessThanOrEqual(54);
        expect(initial.width).toBeGreaterThan(60);
        expect(initial.x + initial.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
        await title.hover();
        expect(await bounds(title)).toEqual(initial);
        await action.click();
        await expect(row).toHaveAttribute("data-navigation-active", "true");
        measurements.push({ width, titleWidth: initial.width, height: rowBox.height });
      }
      await parent
        .getByRole("button", { name: "Collapse UI Layout Refactor", exact: true })
        .click();
      await expect(child).toBeHidden();
      await expect(parent.getByRole("img", { name: "Running", exact: true })).toBeVisible();
      await expect(parent.getByLabel(/running descendants/)).toHaveCount(0);
      await parent.getByRole("button", { name: "Expand UI Layout Refactor", exact: true }).click();
      await expect(child).toBeVisible();
    }
    await test.info().attach("session-row-geometry", {
      body: JSON.stringify(measurements),
      contentType: "application/json",
    });
  });
}

const captures = join(repository, ".visual-captures");
const nativeMac = process.platform === "darwin";
/** The header's ordinary inset: the most room it may leave when nothing needs clearing. */
const ORDINARY_INSET = 20;
const TRAFFIC_LIGHTS_WIDTH = 2 * 23 + 14;

/** Where the header's first item starts, against the window controls and the rail beside it. */
async function headerGeometry(page: Page) {
  return page.locator('[data-slot="workspace"]').evaluate((workspace) => {
    const header = workspace.querySelector(':scope > [data-slot="workspace-header"]')!;
    const title = header.querySelector("strong")!.getBoundingClientRect();
    const leading = [
      ...header.querySelectorAll("button"),
      ...workspace.querySelectorAll('nav[aria-label="Session home"] button'),
    ]
      .map((element) => element.getBoundingClientRect())
      .filter((bounds) => bounds.top < title.bottom && bounds.left < title.right);
    return {
      start: Math.min(title.left, ...leading.map((bounds) => bounds.left)),
      titleLeft: title.left,
      titleWidth: title.width,
      leadingRight: Math.max(0, ...leading.map((bounds) => bounds.right)),
      buttonsRight: Math.max(
        0,
        ...[...header.querySelectorAll("button")].map(
          (button) => button.getBoundingClientRect().right,
        ),
      ),
      workspaceRight: workspace.getBoundingClientRect().right,
      headerLeft: header.getBoundingClientRect().left,
      controlsRight: document
        .querySelector('[data-slot="window-controls-drag-region"]')!
        .getBoundingClientRect().right,
    };
  });
}

async function expectHeaderClear(page: Page, state: string, controls: { right: number }) {
  await expect(
    page.locator('[data-slot="workspace"] > [data-slot="workspace-header"]'),
  ).toBeVisible();
  const geometry = await headerGeometry(page);
  const detail = `${state}: ${JSON.stringify(geometry)}`;
  expect.soft(geometry.titleWidth, detail).toBeGreaterThan(0);
  expect
    .soft(geometry.start, `clears the window buttons, ${detail}`)
    .toBeGreaterThanOrEqual(Math.max(controls.right, geometry.controlsRight));
  expect
    .soft(geometry.titleLeft, `clears its leading control, ${detail}`)
    .toBeGreaterThanOrEqual(geometry.leadingRight);
  expect
    .soft(geometry.buttonsRight, `keeps its buttons in view, ${detail}`)
    .toBeLessThanOrEqual(geometry.workspaceRight);
  expect
    .soft(
      geometry.start - Math.max(geometry.headerLeft, geometry.controlsRight, controls.right),
      `leaves no needless gap, ${detail}`,
    )
    .toBeLessThanOrEqual(ORDINARY_INSET);
}

const railOf = (page: Page) =>
  page.getByRole("navigation", { name: "Projects and global utilities" });

async function openArtifacts(page: Page) {
  await (await browserRail(page)).getByRole("button", { name: "Artifacts", exact: true }).click();
  await expect(page.getByRole("strong").filter({ hasText: /^All artifacts$/ })).toBeVisible();
  await page.mouse.move(640, 450);
}

test("surface headers clear the window buttons in every rail state without a needless gap", async ({
  openCake,
}) => {
  test.setTimeout(180_000);
  await mkdir(captures, { recursive: true });
  const { application: app, page } = await openCake({
    seed: async (paths) => {
      const closeFixture = await seedAutomationVisualFixture(paths, "light");
      for (const [index, title] of ["Release checklist", "Queue wait times by worktree"].entries())
        await seedArtifact(
          paths,
          {
            protocol: "cake.artifact/v1",
            id: `surface-header-${index}`,
            sessionId: "surface-header-session",
            revision: 1,
            kind: "markdown",
            title,
            payload: { markdown: `# ${title}` },
            fallback: { markdown: title },
          },
          new Date(Date.UTC(2026, 0, 2 - index)).toISOString(),
        );
      return closeFixture;
    },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const resize = async (width: number) => {
      await app.evaluate(({ BrowserWindow }, width) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setMinimumSize(400, 400);
        window.setContentSize(width, 800);
      }, width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    };
    await resize(1100);
    const lights = await app.evaluate(({ BrowserWindow }) =>
      process.platform === "darwin"
        ? BrowserWindow.getAllWindows()[0]!.getWindowButtonPosition()
        : null,
    );
    if (nativeMac) expect(lights).not.toBeNull();
    const controls = { right: lights ? lights.x + TRAFFIC_LIGHTS_WIDTH : 0 };
    const none = { right: 0 };

    const back = page.getByRole("button", { name: "Back to chat", exact: true });
    const revealRail = async () => {
      if (await back.isVisible()) await back.click();
      // Approach from the page so an auto-hidden rail's reveal edge sees the pointer enter.
      await page.mouse.move(640, 450);
      await page.mouse.move(1, 300);
    };

    for (const rail of ["compact", "full", "auto-hidden"] as const) {
      await revealRail();
      await openSettings(page);
      await expectHeaderClear(page, `Settings, ${rail}`, controls);
      await page.getByRole("button", { name: /^Appearance/ }).click();
      if (rail === "auto-hidden")
        await page.getByRole("switch", { name: "Auto-hide", exact: true }).click();
      else
        await page
          .getByLabel("Layout", { exact: true })
          .selectOption(rail === "compact" ? "slim" : "full");

      await revealRail();
      await openArtifacts(page);
      const width = { compact: 54, full: 240, "auto-hidden": 0 }[rail];
      await expect.poll(async () => (await railOf(page).boundingBox())?.width ?? 0).toBe(width);
      await page.screenshot({
        path: join(captures, `surface-header-artifacts-${rail}.png`),
        animations: "disabled",
      });
      for (const windowWidth of [1100, 760, 600]) {
        await resize(windowWidth);
        await expectHeaderClear(page, `All artifacts, ${rail}, ${windowWidth}px`, controls);
      }
      await resize(1100);

      await revealRail();
      await openAutomations(page);
      await expectHeaderClear(page, `Automations, ${rail}`, controls);
      const overview = page.getByRole("button", { name: "All automations", exact: true });
      if (await overview.isVisible()) await overview.click();
      await page.getByRole("button", { name: "History", exact: true }).click();
      await page
        .getByRole("region", { name: "Automation run history" })
        .getByRole("row")
        .filter({ hasText: "Review child replies" })
        .getByRole("button", { name: /^Open run/ })
        .first()
        .click();
      await expect(page.locator('[data-slot="automation-session"]')).toBeVisible();
      const home = page.getByRole("navigation", { name: "Session home" }).getByRole("button");
      await expect(home).toBeVisible();
      await page.mouse.move(640, 450);
      await page.screenshot({
        path: join(captures, `surface-header-automation-run-${rail}.png`),
        animations: "disabled",
      });
      await expectHeaderClear(page, `Automation run, ${rail}`, controls);
    }

    // Chromium cannot emulate fullscreen here, so apply the value its media rule sets.
    await revealRail();
    await openArtifacts(page);
    await page.locator("main").evaluate((shell) => {
      shell.style.setProperty("--window-controls-width", "0px");
    });
    await expectHeaderClear(page, "All artifacts, auto-hidden, no window buttons", none);
    await page.locator("main").evaluate((shell) => {
      shell.style.removeProperty("--window-controls-width");
    });

    // The browser version has no window buttons, so only the ordinary inset remains.
    await revealRail();
    await openSettings(page);
    await page.getByRole("button", { name: /^Appearance/ }).click();
    await page.getByRole("switch", { name: "Auto-hide", exact: true }).click();
    await page.getByLabel("Layout", { exact: true }).selectOption("slim");
    await page.getByRole("button", { name: "Network & privacy", exact: true }).click();
    const sharing = page.getByRole("switch", { name: "Enable browser sharing" });
    await expect(sharing).toBeEnabled();
    await page.getByLabel("Browser sharing port", { exact: true }).fill("0");
    await sharing.click();
    await expect(sharing).toBeChecked();
    const status = page.locator("#setting-browser-sharing").getByRole("status");
    await expect(status).toContainText("http://127.0.0.1:");
    const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(await status.innerText())![0];
    browser = await chromium.launch({ channel: "chromium-headless-shell" });
    for (const [name, options] of [
      [
        "browser",
        { viewport: { width: 1100, height: 800 }, userAgent: devices["Desktop Safari"].userAgent },
      ],
      ["phone", devices["Galaxy S24"]],
    ] as const) {
      const context = await browser.newContext(options);
      const remote = await context.newPage();
      await remote.goto(url);
      await openArtifacts(remote);
      // On a phone the menu button of the project drawer can take that corner.
      const corner = async () => {
        const [menu] = await remote.locator('[data-slot="shell-navigation-toggle"]').all();
        const bounds = await menu?.boundingBox();
        return bounds ? { right: bounds.x + bounds.width } : none;
      };
      await expectHeaderClear(remote, `All artifacts, ${name}`, await corner());
      await remote.screenshot({
        path: join(captures, `surface-header-artifacts-${name}.png`),
        animations: "disabled",
      });
      await (
        await browserRail(remote)
      )
        .getByRole("button", { name: "Settings", exact: true })
        .click();
      await expectHeaderClear(remote, `Settings, ${name}`, await corner());
      await context.close();
    }

    const windows = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.isVisible() || window.isFocused()),
    );
    expect(windows).not.toContain(true);
  } finally {
    await browser?.close();
  }
});
