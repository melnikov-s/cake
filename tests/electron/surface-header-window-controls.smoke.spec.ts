import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, devices, expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { seedArtifact } from "../../scripts/visual-capture/scenarios";
import { openAutomations, seedAutomationVisualFixture } from "../fixtures/automations";
import { openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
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
      geometry.start - Math.max(geometry.headerLeft, geometry.controlsRight),
      `leaves no needless gap, ${detail}`,
    )
    .toBeLessThanOrEqual(ORDINARY_INSET);
}

const railOf = (page: Page) =>
  page.getByRole("navigation", { name: "Projects and global utilities" });

async function openArtifacts(page: Page) {
  await railOf(page).getByRole("button", { name: "Artifacts", exact: true }).click();
  await expect(page.getByRole("strong").filter({ hasText: /^All artifacts$/ })).toBeVisible();
  await page.mouse.move(640, 450);
}

test("surface headers clear the window buttons in every rail state without a needless gap", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-surface-header-"));
  const paths = {
    cakeHome: join(temporary, "cake-home"),
    project: join(temporary, "project"),
    userData: join(temporary, "user-data"),
  };
  await mkdir(captures, { recursive: true });
  const closeFixture = await seedAutomationVisualFixture(paths, "light");
  let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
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
    application = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: paths.userData,
        CAKE_HOME: paths.cakeHome,
        PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const app = application;
    const page = await app.firstWindow();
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
      await expectHeaderClear(remote, `All artifacts, ${name}`, none);
      await remote.screenshot({
        path: join(captures, `surface-header-artifacts-${name}.png`),
        animations: "disabled",
      });
      await openSettings(remote);
      await expectHeaderClear(remote, `Settings, ${name}`, none);
      await context.close();
    }

    const windows = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.isVisible() || window.isFocused()),
    );
    expect(windows).not.toContain(true);
  } finally {
    await browser?.close();
    await application?.close();
    await closeFixture();
    await rm(temporary, { recursive: true, force: true });
  }
});
