import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { CAKE_TITLE_BAR_HEIGHT } from "../../src/services/electron/Electron";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function expectSearchGap(search: Locator, header: Locator) {
  const searchBox = (await search.boundingBox())!;
  const headerBox = (await header.boundingBox())!;
  // Inset Workspace panes space their searches 12px below the pane header (c7c99e7f).
  expect(searchBox.y - (headerBox.y + headerBox.height)).toBe(12);
}

async function expectAlignedTabs(strip: Locator) {
  const geometry = await strip.evaluate((element) => {
    const header = element.closest('[data-slot="workspace-tab-strip"]')!.parentElement!;
    const box = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      header: box(header),
      strip: box(element),
      tabs: [...element.querySelectorAll("button")].map(box),
      icons: ![...element.querySelectorAll("button")].some((tab) => tab.innerText.includes("Chat")),
    };
  });
  // Companion tabs are content-sized pills in a 44px pane header (c7c99e7f), not an
  // equal-width segmented track: at least 14px header inset, centered both ways (1a5ce08d),
  // with 6px gaps, or 4px once the tabs collapse to icons (b5c47f9c).
  expect(geometry.header.height).toBe(44);
  expect(geometry.strip.x).toBeGreaterThanOrEqual(geometry.header.x + 14);
  expect(geometry.strip.x + geometry.strip.width / 2).toBeCloseTo(
    geometry.header.x + geometry.header.width / 2,
    0,
  );
  expect(geometry.tabs).toHaveLength(4);
  for (const [index, tab] of geometry.tabs.entries()) {
    expect(tab.height).toBe(28);
    expect(tab.y + tab.height / 2).toBeCloseTo(
      geometry.header.y + (geometry.header.height - 1) / 2,
      0,
    );
    if (index > 0) {
      const previous = geometry.tabs[index - 1]!;
      expect(tab.x - (previous.x + previous.width)).toBeCloseTo(geometry.icons ? 4 : 6, 1);
    }
  }
  expect(geometry.tabs.at(-1)!.x + geometry.tabs.at(-1)!.width).toBeLessThanOrEqual(
    geometry.header.x + geometry.header.width - 14,
  );
  return geometry.header;
}

for (const theme of ["dark", "light"] as const) {
  test(`workspace companion tabs align, fill and remain keyboard-accessible (${theme})`, async ({}, testInfo) => {
    test.setTimeout(120_000);
    const root = await mkdtemp(join(tmpdir(), "cake-companion-tabs-"));
    const paths = {
      cakeHome: join(root, "cake-home"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    await Promise.all([
      mkdir(paths.project, { recursive: true }),
      mkdir(paths.userData, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, theme }),
    );
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "Tab strip", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      }),
    );
    // The My Sessions tab needs a session to show.
    const sessions = cakeWorkspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    await mkdir(sessions, { recursive: true });
    await writeFile(
      join(sessions, "1970-01-01T00-00-00-000Z_mine.jsonl"),
      [
        { type: "session", version: 3, id: "mine", timestamp, cwd: paths.project },
        { type: "session_info", id: "title", parentId: null, timestamp, name: "Align the tabs" },
        {
          type: "message",
          id: "message",
          parentId: "title",
          timestamp,
          message: { role: "user", content: [{ type: "text", text: "Align" }], timestamp: 0 },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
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
        BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900),
      );
      // Startup may restore the global Cake Chat; explicitly select a project-backed workspace.
      await page
        .getByRole("button", { name: "Open Project Chat for Tab strip", exact: true })
        .click();
      const modeSelector = page.getByRole("group", { name: "Conversation workspace", exact: true });
      await expect(modeSelector).toBeVisible();
      const windowHeader = page.locator('[data-slot="workspace-native-header"]');
      await expect(page.locator('[data-slot="workspace-header"]')).toHaveCount(0);
      const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
      const workspaceHeader = workspace.locator("header");
      const workspaceTabs = workspace.getByRole("group", { name: "Workspace content" });
      const expectTopBarGeometry = async () => {
        const header = (await windowHeader.boundingBox())!;
        // The title bar is 34px in every mode (06eaa5e4), plus its 1px bottom rule.
        expect(header.height).toBe(CAKE_TITLE_BAR_HEIGHT + 1);
        // Mode buttons are 24px tall inside the slimmer pill tray (915f0e09).
        const modeButtons = await modeSelector.getByRole("button").all();
        for (const control of [
          ...modeButtons,
          ...(await page.locator('[data-slot="workspace-actions"] button').all()),
          page.locator('[data-slot="shell-workspace-toggle"]'),
        ]) {
          const box = (await control.boundingBox())!;
          expect(box.height).toBeGreaterThanOrEqual(modeButtons.includes(control) ? 24 : 28);
          expect(box.y).toBeGreaterThanOrEqual(header.y);
          expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height - 1);
        }
        const accessoryHeader = (await workspaceHeader.boundingBox())!;
        for (const tab of await workspaceTabs.getByRole("button").all()) {
          const box = (await tab.boundingBox())!;
          expect(box.height).toBeGreaterThanOrEqual(24);
          expect(box.y).toBeGreaterThanOrEqual(accessoryHeader.y);
          expect(box.y + box.height).toBeLessThanOrEqual(
            accessoryHeader.y + accessoryHeader.height - 1,
          );
        }
        // The Workspace is a soft inset pane (c7c99e7f): its 44px header sits inside the pane's
        // 1px border, directly below the title bar, rather than continuing the title bar.
        expect(accessoryHeader.y).toBe(header.y + header.height + 1);
        expect(accessoryHeader.height).toBe(44);
        const modes = (await modeSelector.boundingBox())!;
        // Title-bar modes are centered on the window, clear of its controls.
        const inset = (await page.locator('[data-slot="header-safe-inset"]').boundingBox())!;
        expect(modes.x).toBeGreaterThanOrEqual(inset.x + inset.width);
        const windowWidth = await page.evaluate(() => innerWidth);
        expect(Math.abs(modes.x + modes.width / 2 - windowWidth / 2)).toBeLessThanOrEqual(1);
        const actions = (await page.locator('[data-slot="workspace-actions"]').boundingBox())!;
        const toggle = (await page.locator('[data-slot="shell-workspace-toggle"]').boundingBox())!;
        expect(actions.x).toBeGreaterThan(modes.x + modes.width);
        expect(actions.x + actions.width).toBeLessThanOrEqual(toggle.x);
        // A divider separates the global Workspace toggle from session tools (3d30e85c).
        expect(toggle.x - (actions.x + actions.width)).toBeGreaterThan(4);
        expect(toggle.x - (actions.x + actions.width)).toBeLessThanOrEqual(24);
      };
      await expectTopBarGeometry();
      await workspaceTabs.getByRole("button", { name: /^To-dos/ }).click();
      await expectSearchGap(
        page.getByRole("searchbox", { name: "Search to-dos" }),
        workspaceHeader,
      );
      await workspaceTabs.getByRole("button", { name: /^(?:Project|All) Sessions/ }).click();
      await expectSearchGap(
        page.getByRole("searchbox", { name: "Search sessions" }),
        workspaceHeader,
      );
      const modes = modeSelector.getByRole("button");
      await expect(modes).toHaveCount(4);
      for (const [name, text] of [
        ["Main", "Chat"],
        ["VS Code", "Code"],
        ["Browser", "Browser"],
        ["Project Canvas", "Canvas"],
      ]) {
        const button = modeSelector.getByRole("button", { name, exact: true });
        await expect(button.getByText(text, { exact: true })).toBeVisible();
        await expect(button).toHaveCSS("border-width", "0px");
        // Mode glyphs use the inline role alongside the visible labels.
        await expect(button.locator("svg")).toHaveCSS("width", "12px");
        await expect(button.locator("svg")).toHaveCSS("height", "12px");
      }
      await expect(modeSelector).toHaveCSS("border-width", "0px");
      await expect(modeSelector).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(modeSelector.locator('button[aria-pressed="true"]')).toHaveCount(1);
      const tools = page.getByRole("group", { name: "Workspace tools", exact: true });
      await expect(tools).toHaveCSS("border-width", "0px");
      await expect(modeSelector.getByRole("button", { name: "Terminal", exact: true })).toHaveCount(
        0,
      );
      const terminal = tools.getByRole("button", { name: "Terminal", exact: true });
      const terminalBox = (await terminal.boundingBox())!;
      const modeBox = (await modeSelector.boundingBox())!;
      expect(terminalBox.x - (modeBox.x + modeBox.width)).toBeGreaterThanOrEqual(16);
      // Workspace tools use the 18px control glyph role (8abad550).
      await expect(terminal.locator("svg")).toHaveCSS("width", "18px");
      const main = modeSelector.getByRole("button", { name: "Main", exact: true });
      await expect(main).toHaveAttribute("aria-pressed", "true");
      const selectedBackground = await main.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      const selectedColor = await main.evaluate((element) => getComputedStyle(element).color);
      await expect(main).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(
        modeSelector.getByRole("button", { name: "Browser", exact: true }),
      ).not.toHaveCSS("background-color", selectedBackground);
      const restingShadow = await main.evaluate((button) => getComputedStyle(button).boxShadow);
      await modeSelector.getByRole("button", { name: "VS Code", exact: true }).focus();
      await page.keyboard.press("Shift+Tab");
      await expect(main).toBeFocused();
      // The keyboard ring must differ from the selected pill's existing shadow.
      await expect(main).not.toHaveCSS("box-shadow", restingShadow);
      await expect(main).toHaveAttribute("title", "Main");
      await page.screenshot({ path: testInfo.outputPath(`main-toolbar-${theme}.png`) });
      await page.keyboard.press("Shift+Tab");
      await page.mouse.move(1, 200);
      await modeSelector.screenshot({ path: testInfo.outputPath(`main-selector-${theme}.png`) });
      const paneToggle = page.locator('[data-slot="shell-workspace-toggle"]');
      const originalTogglePosition = await paneToggle.boundingBox();
      const originalPosition = await modeSelector.boundingBox();
      const expectStableSelector = async () => {
        const current = await modeSelector.boundingBox();
        expect(current).not.toBeNull();
        expect(current!.x).toBeCloseTo(originalPosition!.x, 0);
        expect(current!.y).toBeCloseTo(originalPosition!.y, 0);
        expect(current!.width).toBeCloseTo(originalPosition!.width, 0);
        expect(await paneToggle.boundingBox()).toEqual(originalTogglePosition);
      };
      await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
      await expectStableSelector();
      await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
      await expectStableSelector();
      await page.getByRole("button", { name: "Browser", exact: true }).click();
      await expect(page.getByRole("region", { name: "Browser workspace" })).toBeVisible();
      await expect(
        modeSelector.getByRole("button", { name: "Browser", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(main).toHaveAttribute("aria-pressed", "false");
      await expect(modeSelector.locator('button[aria-pressed="true"]')).toHaveCount(1);
      const browserMode = modeSelector.getByRole("button", { name: "Browser", exact: true });
      await page.mouse.move(1, 200);
      await expect(browserMode).toHaveCSS("background-color", selectedBackground);
      await expect(browserMode).toHaveCSS("color", selectedColor);
      await expect(main).not.toHaveCSS("background-color", selectedBackground);
      await expectStableSelector();
      const strip = page.getByRole("group", { name: "Companion content", exact: true });
      const companionHeader = strip.locator("..").locator("..");
      const chat = strip.getByRole("button", { name: "Chat", exact: true });
      const todos = strip.getByRole("button", { name: /^To-dos\b/ });
      const sessions = strip.getByRole("button", {
        name: /^(?:Project|All) Sessions\b/,
        exact: true,
      });
      const mine = strip.getByRole("button", { name: /^My Sessions\b/, exact: true });
      // The strip chooses its compact stage on the next layout measurement after a resize.
      const checkAlignment = () =>
        expect(async () => {
          const header = await expectAlignedTabs(strip);
          const surface = (await page.locator('[data-slot="workspace-surface"]').boundingBox())!;
          expect(header.y).toBe(surface.y + 1);
          expect(header.height).toBe(44);
        }).toPass({ timeout: 3000 });
      await checkAlignment();
      await expect(chat).toHaveAttribute("aria-pressed", "true");
      const input = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
      await input.fill("Keep this companion draft");
      await expect(input).toHaveValue("Keep this companion draft");
      // Plain Tab intentionally focuses the composer; Shift+Tab keeps native traversal.
      await mine.click();
      await expect(mine).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Shift+Tab");
      await expect(sessions).toBeFocused();
      await expect(sessions).not.toHaveCSS("box-shadow", "none");
      await page.keyboard.press("Enter");
      await expect(sessions).toHaveAttribute("aria-pressed", "true");
      await expect(chat).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press("Shift+Tab");
      await expect(todos).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(chat).toBeFocused();
      await page.keyboard.press("Space");
      await expect(chat).toHaveAttribute("aria-pressed", "true");
      await sessions.click();
      await expect(sessions).toHaveAttribute("aria-pressed", "true");
      await expectSearchGap(
        page.getByRole("searchbox", { name: "Search sessions" }),
        companionHeader,
      );
      await page.screenshot({ path: testInfo.outputPath(`browser-sessions-${theme}.png`) });
      await chat.click();
      await expect(input).toHaveValue("Keep this companion draft");
      const resize = page.getByRole("separator", { name: "Resize current session sidebar" });
      for (const key of ["Home", "End"]) {
        await resize.press(key);
        await checkAlignment();
      }
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 900),
      );
      await checkAlignment();
      await page.getByRole("button", { name: "VS Code", exact: true }).click();
      await expect(page.getByRole("region", { name: "VS Code workspace" })).toBeVisible();
      await expectAlignedTabs(strip);
      await mine.click();
      await expect(mine).toHaveAttribute("aria-pressed", "true");
      await chat.click();
      await expect(input).toHaveValue("Keep this companion draft");

      // Compare again at this fixed narrower window size.
      const narrowPosition = await modeSelector.boundingBox();
      const narrowTogglePosition = await paneToggle.boundingBox();
      const expectStableNarrowSelector = async () => {
        const current = await modeSelector.boundingBox();
        expect(current!.x).toBeCloseTo(narrowPosition!.x, 0);
        expect(current!.y).toBeCloseTo(narrowPosition!.y, 0);
        expect(current!.width).toBeCloseTo(narrowPosition!.width, 0);
        expect(await paneToggle.boundingBox()).toEqual(narrowTogglePosition);
      };
      const toggle = page.locator('[data-slot="shell-workspace-toggle"]');
      await page.mouse.move(500, 700);
      const neutralColor = await toggle.evaluate((element) => getComputedStyle(element).color);
      const toggleBounds = await toggle.boundingBox();
      const expectNeutralFixedToggle = async () => {
        await page.mouse.move(500, 700);
        await expect(toggle).toHaveCSS("color", neutralColor);
        await expect(toggle).not.toHaveAttribute("aria-pressed");
        await expect(toggle.locator("svg path")).toHaveAttribute("d", "M15 4v16");
        expect(await toggle.boundingBox()).toEqual(toggleBounds);
      };
      const companion = page.getByRole("complementary", {
        name: "Current conversation companion",
        exact: true,
      });
      for (const mode of ["browser", "vscode"]) {
        if (mode === "browser")
          await page.getByRole("button", { name: "Browser", exact: true }).click();
        else await page.getByRole("button", { name: "VS Code", exact: true }).click();
        const workspace = page.getByRole("region", {
          name: mode === "browser" ? "Browser workspace" : "VS Code workspace",
          exact: true,
        });
        await expect(workspace).toBeVisible();
        await expect(toggle).toHaveCount(1);
        await expect(
          page.locator('[data-slot="header-chat-toggle"], [data-slot="header-sidebar-toggle"]'),
        ).toHaveCount(0);
        for (const tab of [chat, sessions, mine]) {
          await tab.click();
          if (tab !== chat) {
            await expectSearchGap(
              page.getByRole("searchbox", { name: "Search sessions" }),
              companionHeader,
            );
          }
          await expect(toggle).toHaveAttribute("aria-expanded", "true");
          await expectNeutralFixedToggle();
          await toggle.click();
          await expect(companion).toBeHidden();
          await expect(workspace).toBeVisible();
          await expect(toggle).toBeVisible();
          await expect(toggle).toHaveAccessibleName("Open Workspace");
          await expect(toggle).toHaveAttribute("aria-expanded", "false");
          await expectNeutralFixedToggle();
          await expectStableNarrowSelector();
          // Restore from the retained right-hand control using the keyboard too.
          await toggle.focus();
          await toggle.press("Enter");
          await expect(companion).toBeVisible();
          await expectNeutralFixedToggle();
          await expect(tab).toHaveAttribute("aria-pressed", "true");
          await expectStableNarrowSelector();
          await expect(workspace).toBeVisible();
        }
      }
      await toggle.click();
      await page.screenshot({ path: testInfo.outputPath(`collapsed-${theme}.png`) });
      await page.getByRole("button", { name: "Main", exact: true }).click();
      await expect(input).toBeVisible();
      await expectStableNarrowSelector();
      const accessory = page.getByRole("complementary", { name: "Workspace", exact: true });
      await expect(accessory).toBeVisible();
      await expectTopBarGeometry();
      await workspaceTabs.getByRole("button", { name: /^(?:Project|All) Sessions/ }).click();
      await expectSearchGap(
        page.getByRole("searchbox", { name: "Search sessions" }),
        workspaceHeader,
      );
      await page.screenshot({ path: testInfo.outputPath(`narrow-main-sessions-${theme}.png`) });
      await toggle.click();
      await expect(accessory).toBeHidden();
      await expectNeutralFixedToggle();
      await expectStableNarrowSelector();
      await expect(input).toBeVisible();
      await expect(input).toHaveValue("Keep this companion draft");
      await toggle.click();
      await expect(accessory).toBeVisible();
      await expectNeutralFixedToggle();
      await page.getByRole("button", { name: "Browser", exact: true }).click();
      // Every tool-mode entry reveals Chat, Browser included (cd6b35a1).
      await expect(companion).toBeVisible();
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(companion).toBeHidden();
      await toggle.click();
      await expect(companion).toBeVisible();
      await toggle.click();
      await expect(companion).toBeHidden();
      await page.getByRole("button", { name: "VS Code", exact: true }).click();
      await expect(
        page.getByRole("region", { name: "VS Code workspace", exact: true }),
      ).toBeVisible();
      await expect(companion).toBeVisible();
      await expectStableNarrowSelector();
      await chat.click();
      await expect(input).toHaveValue("Keep this companion draft");
      await page.getByRole("button", { name: "Main", exact: true }).click();
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setContentSize(760, 900),
      );
      const accessoryResize = page.getByRole("separator", {
        name: "Resize Workspace",
        exact: true,
      });
      await accessoryResize.press("End");
      const headerBox = (await windowHeader.boundingBox())!;
      expect((await accessoryResize.boundingBox())!.y).toBe(headerBox.y + headerBox.height);
      for (const name of ["Browser", "VS Code", "Main"]) {
        await modeSelector.getByRole("button", { name, exact: true }).click();
        await expect(modeSelector.getByRole("button", { name, exact: true })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
      }
      const actions = page.locator('[data-slot="workspace-actions"]');
      const actionBox = (await actions.boundingBox())!;
      const modesBox = (await modeSelector.boundingBox())!;
      const toggleBox = (await toggle.boundingBox())!;
      expect(actionBox.x).toBeGreaterThan(modesBox.x + modesBox.width);
      expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(toggleBox.x);
      // Keyboard focus scrolls every utility into view instead of clipping targets.
      for (const button of await actions.getByRole("button").all()) {
        await button.focus();
        await expect(button).toBeInViewport({ ratio: 1 });
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(actionBox.x - 1);
        expect(box.x + box.width).toBeLessThanOrEqual(actionBox.x + actionBox.width + 1);
      }
      await page.mouse.move(300, 700);
      await page.screenshot({ path: testInfo.outputPath(`compact-header-${theme}.png`) });
    } finally {
      await application.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
