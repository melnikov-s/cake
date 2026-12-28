import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { build } from "esbuild";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { createSessionOutcomesScenario } from "../../scripts/visual-capture/session-outcomes";
import { toolCallRowsScenario } from "../../scripts/visual-capture/tool-call-rows";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { store, windowStateDocument } from "../fixtures/window-state";
import { asked, seedPermanentChat } from "../helpers/permanentChat";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { wheelIntoView } from "./fixtures/pointer";
import { rendererFixturePlugin } from "./fixtures/renderer-fixture-build";
import { expect, test } from "./fixtures/shared-cake";
import { withSystemClipboard } from "./clipboard-harness";
import { openAgentActivity } from "./fixtures/agent-activity";

test.describe.configure({ mode: "parallel" });

const repository = resolve(import.meta.dirname, "../..");

for (const theme of ["dark", "light"] as const) {
  for (const count of [1, 2, 10]) {
    test(`inset attention: non-dismissive collapse, bounded list and existing actions (${theme}, ${count})`, async ({
      openCake,
    }) => {
      const items = Array.from({ length: count }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index + 11).padStart(12, "0")}`,
        title: `Review finding ${index + 1}`,
        attentionReason:
          index === count - 1
            ? "Review the detailed findings and choose the next step. ".repeat(4).trim()
            : "Choose the next step",
        description: "Findings ready",
        status: "",
        revision: 0,
        state: "open",
        needsAttention: true,
        attentionSequence: index + 1,
        associations: [],
      }));
      const {
        application: app,
        page,
        paths,
      } = await openCake({
        seed: async ({ cakeHome, userData }) => {
          await writeFile(
            join(cakeHome, "state", "application.json"),
            JSON.stringify({
              version: 10,
              data: {
                ...defaultApplicationState(),
                ...fixtureDefaultPreset(),
                cakeChatTodos: { ...emptyProjectTodos(), items },
              },
            }),
          );
          await writeFile(
            join(userData, "window-state.json"),
            windowStateDocument({ settingsStore: store({}, { appearance: store({ theme }) }) }),
          );
          const server = await startFixtureModelServer({
            assistant: () => fixtureTextReply("Here are the findings."),
          });
          await writeFixtureModels(cakeHome, { baseUrl: server.baseUrl });
          await seedPermanentChat(cakeHome, [
            asked("Keep the conversation primary while the sessions work.", 1),
          ]);
          return () => server.close();
        },
      });
      const file = join(paths.cakeHome, "state", "application.json");
      const composer = page.getByRole("combobox", { name: "Message Cake Chat" });
      await expect(composer).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await composer.fill("Keep this unsent draft");
      const strip = page.locator(
        '[data-slot="inset-disclosure-trigger"][data-section="attention"]',
      );
      const trigger = page.getByRole("button", { name: /^Needs attention,/ });
      const panel = page
        .locator(".workbench-composer")
        .getByRole("region", { name: "Needs attention" });
      await expect(panel).toHaveCount(0);
      const saved = async () => JSON.parse(await readFile(file, "utf8")).data.cakeChatTodos.items;
      if (count === 1) {
        const tooltip = page.getByRole("tooltip");
        await expect(strip).toHaveAccessibleName(`Open attention: ${items[0]!.title}`);
        await expect(strip).not.toHaveAttribute("aria-expanded");
        const clear = page.getByRole("button", { name: `Clear attention: ${items[0]!.title}` });
        await expect(clear).toBeVisible();
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        await page.waitForFunction(() => document.fonts.status === "loaded");
        await mkdir(join(repository, ".visual-captures/inset-composer"), { recursive: true });
        const capture = (name: string) =>
          page.screenshot({
            animations: "disabled",
            path: join(
              repository,
              `.visual-captures/inset-composer/app-${theme}-single-${name}.png`,
            ),
          });
        await page.mouse.move(1, 1);
        await capture("resting");
        await strip.hover();
        await expect(tooltip).toContainText("Review the detailed findings");
        await capture("tooltip");
        await page.mouse.move(1, 1);
        await expect(tooltip).toHaveCount(0);
        await clear.focus();
        await clear.press("Shift+Tab");
        await expect(strip).toBeFocused();
        await expect(tooltip).toContainText("Review the detailed findings");
        await strip.press("Escape");
        await expect(tooltip).toHaveCount(0);
      } else {
        await expect(trigger).toHaveAttribute("aria-expanded", "false");
        await trigger.click();
        await expect(panel).toBeVisible();
        await expect(panel.getByRole("listitem")).toHaveCount(count);
        await panel
          .getByRole("button", { name: /^Open attention:/ })
          .first()
          .press("Escape");
        await expect(trigger).toBeFocused();
        await expect(panel).toHaveCount(0);
        expect(
          (await saved()).every((item: { needsAttention: boolean }) => item.needsAttention),
        ).toBe(true);
        await trigger.press("Enter");
        await composer.focus();
        await composer.press("Escape");
        await expect(composer).toBeFocused();
        await expect(panel).toBeVisible();
        // Below 700px the startup Workspace accessory (0d0e27f9) overlays the conversation; close
        // it to work in the composer, as a user must.
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        await composer.click();
        await expect(composer).toBeFocused();
        for (const width of [1280, 640]) {
          await page.setViewportSize({ width, height: width === 640 ? 480 : 800 });
          const geometry = await panel.evaluate((element) => {
            const style = getComputedStyle(element);
            const input = document
              .querySelector('[data-slot="composer-input"]')!
              .getBoundingClientRect();
            return {
              height: element.getBoundingClientRect().height,
              bound: Math.min(224, innerHeight * 0.3),
              overflow: style.overflowY,
              fits: element.scrollWidth <= element.clientWidth,
              composerVisible: input.top >= 0 && input.bottom <= innerHeight,
            };
          });
          expect(geometry.height).toBeLessThanOrEqual(geometry.bound + 1);
          expect(geometry.overflow).toBe("auto");
          expect(geometry.fits).toBe(true);
          expect(geometry.composerVisible).toBe(true);
          if (count === 10) {
            await panel.hover();
            await page.mouse.wheel(0, 500);
            await expect
              .poll(() => panel.evaluate((element) => element.scrollTop))
              .toBeGreaterThan(0);
          }
          await mkdir(join(repository, ".visual-captures/inset-composer"), { recursive: true });
          await page.screenshot({
            path: join(
              repository,
              `.visual-captures/inset-composer/app-${theme}-${width}-${count}-attention.png`,
            ),
          });
        }
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      for (const item of items.slice(1).reverse()) {
        const clear = panel.getByRole("button", { name: `Clear attention: ${item.title}` });
        const open = panel.getByRole("button", { name: `Open attention: ${item.title}` });
        if (count === 2) {
          await composer.focus();
          await page.mouse.move(900, 450);
          await expect(clear).toHaveCSS("opacity", "0");
          await open.hover();
          await expect(clear).toHaveCSS("opacity", "1");
          await open.focus();
          await page.mouse.move(900, 450);
          await expect(clear).toHaveCSS("opacity", "1");
          await clear.focus();
          await clear.press("Shift+Tab");
          await expect(open).toBeFocused();
          await open.press("Tab");
          await expect(composer).toBeFocused();
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Emulation.setTouchEmulationEnabled", {
            enabled: true,
            maxTouchPoints: 1,
          });
          await expect(clear).toHaveCSS("opacity", "1");
          const bounds = (await clear.boundingBox())!;
          expect(bounds.height).toBeGreaterThanOrEqual(44);
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }],
          });
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
          await cdp.detach();
        } else {
          await clear.focus();
          const row = (await clear.boundingBox())!;
          const bounds = (await panel.boundingBox())!;
          expect(row.y).toBeGreaterThanOrEqual(bounds.y);
          expect(row.y + row.height).toBeLessThanOrEqual(bounds.y + bounds.height);
          await clear.press("Enter");
        }
        await expect(clear).toHaveCount(0);
      }
      // The list closes at one item, and the strip opens that item directly.
      await expect(panel).toHaveCount(0);
      await expect(strip).toHaveAccessibleName(`Open attention: ${items[0]!.title}`);
      if (theme === "dark") await strip.click();
      else {
        await strip.focus();
        await strip.press("Enter");
      }
      await expect(panel).toHaveCount(0);
      await expect(strip).toHaveCount(0);
      await expect(composer).toHaveValue("Keep this unsent draft");
      await composer.click();
      await composer.pressSequentially(" plus typing");
      await expect(composer).toHaveValue("Keep this unsent draft plus typing");
      expect(
        (await saved()).map((item: { needsAttention: boolean; state: string }) => [
          item.needsAttention,
          item.state,
        ]),
      ).toEqual(items.map(() => [false, "open"]));
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
        ),
      ).toBe(true);
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`session links reveal on their own card or row hover and keyboard focus (${theme})`, async ({
    openCake,
  }, testInfo) => {
    const scenario = createSessionOutcomesScenario();
    const { application: app, page } = await openCake({
      seed: (paths) => scenario.seed(paths, theme),
    });
    // Exclude transcript entrance motion from the hover layout measurements.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 1000),
    );
    await scenario.prepare(page, "default");
    // What still needs the user stays in the chat, and each of its rows reveals only its own link.
    const kept = page
      .locator(".transcript")
      .getByRole("status", { name: "Session results" })
      .locator('[data-slot="session-system-update"]');
    await expect(kept).toHaveCount(2);
    const keptLinks = kept.getByRole("link", { name: "Open session", exact: true });
    for (let index = 0; index < 2; index++) {
      await kept.nth(index).hover();
      for (let other = 0; other < 2; other++)
        await expect(keptLinks.nth(other)).toHaveCSS("opacity", index === other ? "1" : "0");
    }
    const activity = await openAgentActivity(page);
    const batch = activity.getByRole("status", { name: "Session results" });
    const card = batch.locator('[data-slot="session-message-card"]');
    // Open source sits in the shared message action bar, which owns the hover reveal.
    const sourceActions = batch
      .locator('[data-slot="session-message"]')
      .locator('[data-slot="message-action-toolbar"]');
    const sourceLink = sourceActions.getByRole("link", { name: "Open source" });
    const disclosure = card.getByRole("button", { name: "Worker findings stay readable" });
    const rows = batch.locator('[data-slot="session-system-update"]');
    const rowLinks = rows.getByRole("link", { name: "Open session", exact: true });
    await expect(rows).toHaveCount(2);
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    // A collapsed card is one compact row whose source action stays inline and visible
    // (1a4dacc9); expanded cards reveal the shared action bar on their own hover.
    await expect(sourceActions).toHaveAttribute("data-placement", "inline");
    await expect(sourceActions).toHaveCSS("opacity", "1");
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(sourceActions).not.toHaveAttribute("data-placement", "inline");
    // Return focus to the composer so only hover or focus inside the card reveals actions.
    await page.getByRole("combobox", { name: "Message Cake Chat", exact: true }).focus();
    await page.mouse.move(1, 1);

    for (const link of [sourceActions, ...(await rowLinks.all())]) {
      await expect(link).toHaveCSS("opacity", "0");
    }
    const cardBounds = await card.boundingBox();
    const rowBounds = await rows.nth(1).boundingBox();
    const sourceBounds = await sourceLink.boundingBox();
    const rowLinkBounds = await rowLinks.nth(1).boundingBox();
    await batch.screenshot({ path: testInfo.outputPath(`links-rest-${theme}.png`) });

    await card.hover();
    await expect(sourceActions).toHaveCSS("opacity", "1");
    for (const link of await rowLinks.all()) await expect(link).toHaveCSS("opacity", "0");
    expect(await card.boundingBox()).toEqual(cardBounds);
    expect(await sourceLink.boundingBox()).toEqual(sourceBounds);
    await batch.screenshot({ path: testInfo.outputPath(`links-card-hover-${theme}.png`) });

    // Every system-update variant has its own hover scope, including merged/resolved.
    for (let index = 0; index < 2; index++) {
      await rows.nth(index).hover();
      await expect(sourceActions).toHaveCSS("opacity", "0");
      for (let other = 0; other < 2; other++) {
        await expect(rowLinks.nth(other)).toHaveCSS("opacity", index === other ? "1" : "0");
      }
    }
    await rows.nth(1).hover({ position: { x: 1, y: 18 } });
    await expect(rowLinks.nth(1)).toHaveCSS("opacity", "1");
    expect(await rows.nth(1).boundingBox()).toEqual(rowBounds);
    expect(await rowLinks.nth(1).boundingBox()).toEqual(rowLinkBounds);
    await batch.screenshot({ path: testInfo.outputPath(`links-row-hover-${theme}.png`) });

    await page.mouse.move(1, 1);
    await disclosure.focus();
    await expect(sourceActions).toHaveCSS("opacity", "1");
    // Cake reserves plain Tab for the composer; Shift+Tab retains control traversal.
    await sourceLink.focus();
    await expect(sourceLink).toBeFocused();
    await expect(sourceActions).toHaveCSS("opacity", "1");
    // In the expanded card the link is the action bar's last control; Shift+Tab reaches the
    // preceding action (Copy), keeping the bar revealed.
    await sourceLink.press("Shift+Tab");
    await expect(sourceLink).not.toBeFocused();
    await expect(sourceActions.locator(":focus")).toHaveCount(1);
    await expect(sourceActions).toHaveCSS("opacity", "1");
    await sourceLink.focus();
    await sourceLink.press("Enter");
    await expect(page.getByRole("heading", { name: "Original findings" })).toBeVisible();

    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).first().click();
    await openAgentActivity(page);
    // An update names its linked Session by the current title.
    const rowTitle = rows.nth(1).getByRole("link", {
      name: "Successful report source",
    });
    await rowTitle.focus();
    await expect(rowLinks.nth(1)).toHaveCSS("opacity", "1");
    await rowLinks.nth(1).focus();
    await expect(rowLinks.nth(1)).toBeFocused();
    await expect(rowLinks.nth(1)).toHaveCSS("opacity", "1");
    await rowLinks.nth(1).press("Shift+Tab");
    await expect(rowTitle).toBeFocused();
    await rowLinks.nth(1).focus();
    await rowLinks.nth(1).press("Enter");
    await expect(page.locator('[data-slot="chat-header"] [aria-current="page"]')).toHaveText(
      "Successful report source",
    );

    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).first().click();
    await openAgentActivity(page);
    await page.getByRole("combobox", { name: "Message Cake Chat", exact: true }).focus();
    await page.mouse.move(1, 1);
    await expect(sourceActions).toHaveCSS("opacity", "0");
    await expect(rowLinks.nth(1)).toHaveCSS("opacity", "0");
    // Pointer activation still navigates without toggling the card.
    await sourceLink.click();
    await expect(page.getByRole("heading", { name: "Original findings" })).toBeVisible();
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  });
}

async function dragText(page: Page, target: Locator) {
  // The virtualized transcript keeps measuring rows after scrolling (fc455223). Drag only once
  // the row has stopped moving, or the press lands on whatever row slid under the pointer.
  await expect
    .poll(() =>
      target.evaluate(async (element) => {
        const tops: number[] = [];
        for (let frame = 0; frame < 4; frame++) {
          tops.push(element.getBoundingClientRect().top);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return tops.every((top) => top === tops[0]);
      }),
    )
    .toBe(true);
  const points = await target.evaluate((element) => {
    const node = element.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, end: rect.right - 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(points.x, points.y);
  await page.mouse.down();
  await page.mouse.move(points.end, points.y, { steps: 12 });
  await page.mouse.up();
}

for (const { theme, width } of [
  { theme: "light", width: 1280 },
  { theme: "dark", width: 1280 },
  { theme: "light", width: 1000 },
  { theme: "dark", width: 1000 },
] as const) {
  test(`tool rows preserve spacing, truncation, selection and activation in ${theme} at ${width}px`, async ({
    openCake,
  }) => {
    test.setTimeout(90_000);
    const { application: app, page } = await openCake({
      seed: (paths) => toolCallRowsScenario.seed(paths, theme),
    });
    await page.setViewportSize({ width, height: 900 });
    await toolCallRowsScenario.prepare(page);
    const row = (id: string) => page.locator(`[data-part-id="tool-${id}"]`);
    // Reach rows with the wheel as a reader does; a programmatic scroll-into-view is not
    // reader input, so the following transcript can move the row back mid-drag.
    const transcript = page.locator(".transcript");
    const home = row("home");
    const disclosure = home.locator("[aria-expanded]");
    const path = home.getByRole("button", { name: "~/.pi/agent/example.md", exact: true });
    const prefix = row("prefix").getByRole("button", {
      name: `${homedir()}-other/example.md`,
      exact: true,
    });
    await expect(prefix).toBeVisible();
    // Sub-second tools show no time.
    await expect(home.getByLabel("elapsed time")).toHaveCount(0);
    await expect(row("prefix").getByLabel("elapsed time")).toHaveCount(0);
    await expect(row("project").getByLabel("elapsed time")).toHaveCount(0);
    await expect(row("bash").getByLabel("elapsed time")).toHaveText("1s");

    const dotLabelSpacing = (target: Locator) =>
      target.evaluate((element) => {
        const dot = element.querySelector('[aria-hidden="true"]')!;
        const label = dot.nextElementSibling!;
        return label.getBoundingClientRect().left - dot.getBoundingClientRect().right;
      });
    const referenceSpacing = await page
      .getByText("Reasoning details not exposed", { exact: true })
      .evaluate(
        (label) =>
          label.getBoundingClientRect().left -
          label.previousElementSibling!.getBoundingClientRect().right,
      );
    expect(referenceSpacing).toBe(8);
    for (const id of [
      "home",
      "long-home",
      "prefix",
      "project",
      "bash",
      "custom",
      "todos.create",
      "todos.update",
    ]) {
      const trigger = row(id).locator("[aria-expanded]");
      await trigger.scrollIntoViewIfNeeded();
      expect(await dotLabelSpacing(trigger), id).toBe(referenceSpacing);
      const title = trigger.locator("span.truncate");
      expect(await title.evaluate((element) => element.clientWidth), id).toBeGreaterThan(0);
    }
    const subagent = row("subagents.start");
    await expect(subagent.locator('[data-slot="subagent-call"]')).toHaveAttribute(
      "data-status",
      "failed-to-start",
    );
    expect(await dotLabelSpacing(subagent)).toBe(referenceSpacing);
    expect(await dotLabelSpacing(subagent.locator('[data-slot="subagent-call"]'))).toBe(
      referenceSpacing,
    );
    expect(await dotLabelSpacing(page.locator('[data-slot="activity-group"] > summary'))).toBe(
      referenceSpacing,
    );

    // A long home path must shrink before the disclosure: otherwise its text
    // disappears and the path crowds/overlaps the non-shrinking status dot.
    const longHome = row("long-home");
    const longTrigger = longHome.locator("[aria-expanded]");
    // Rows use display: contents; their trigger is what the reader sees.
    await wheelIntoView(page, transcript, longTrigger);
    const longPath = longHome.getByRole("button", { name: /^~\/\.pi\/agent\/cake-docs\// });
    const longTriggerBounds = await longTrigger.boundingBox();
    const longPathBounds = await longPath.boundingBox();
    expect(longPathBounds!.x - (longTriggerBounds!.x + longTriggerBounds!.width)).toBe(
      referenceSpacing,
    );
    expect(
      await longTrigger
        .locator("span.truncate")
        .evaluate((element) => element.clientWidth >= element.scrollWidth),
    ).toBe(true);
    expect(
      await longPath
        .locator("span")
        .evaluate((element) => element.clientWidth < element.scrollWidth),
    ).toBe(true);
    await wheelIntoView(page, transcript, disclosure);
    const disclosureBounds = await disclosure.boundingBox();
    const pathBounds = await path.boundingBox();
    expect(pathBounds!.x - (disclosureBounds!.x + disclosureBounds!.width)).toBe(referenceSpacing);

    await dragText(page, path.locator("span"));
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toBe("~/.pi/agent/example.md");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    // Selecting a path does not open it in the native editor: Main mode stays current.
    await expect(page.getByRole("button", { name: "Main", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await withSystemClipboard(app, async () => {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+c" : "Control+c");
      expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(
        "~/.pi/agent/example.md",
      );
    });

    // Dragging across the next row's text replaces this selection, as it does for a reader.
    const command = row("bash").locator("[aria-expanded]");
    const preview = command.locator('[data-slot="tool-command-preview"]');
    await wheelIntoView(page, transcript, command);
    const labelBounds = (await command.getByText("bash", { exact: true }).boundingBox())!;
    const previewBounds = (await preview.boundingBox())!;
    expect(previewBounds.x).toBeCloseTo(labelBounds.x, 0);
    expect(previewBounds.y).toBeGreaterThanOrEqual(labelBounds.y + labelBounds.height);
    await expect(command.locator("svg")).toBeVisible();
    await dragText(page, preview);
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toContain("tool calls are selectable");
    await expect(command).toHaveAttribute("aria-expanded", "false");
    await withSystemClipboard(app, async () => {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+c" : "Control+c");
      expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain(
        "tool calls are selectable",
      );
    });

    // Keyboard activation remains available even while text is selected: the press that
    // started the drag focused the row.
    await expect(command).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(command).toHaveAttribute("aria-expanded", "true");
    await expect(row("bash").locator('[data-slot="tool-details"]')).toBeVisible();
    // Clicking blank transcript space clears the text selection; then a click collapses the row.
    const commandBounds = (await command.boundingBox())!;
    const transcriptBounds = (await transcript.boundingBox())!;
    await page.mouse.click(transcriptBounds.x + 8, commandBounds.y + commandBounds.height / 2);
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("");
    await command.click();
    await expect(command).toHaveAttribute("aria-expanded", "false");
    await wheelIntoView(page, transcript, disclosure);
    await home.hover();
    await withSystemClipboard(app, async () => {
      await home
        .getByRole("button", {
          name: `Copy ${join(homedir(), ".pi/agent/example.md")}`,
          exact: true,
        })
        .click();
      await expect
        .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
        .toBe(join(homedir(), ".pi/agent/example.md"));
    });
    const projectLink = row("project").getByRole("button", { name: "example.ts", exact: true });
    await projectLink.click();
    // Mode buttons are always shown since 582d0fc7; the project file opens VS Code mode.
    await expect(page.getByRole("button", { name: "VS Code", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  });
}

const navigationTitle = "Improve project navigation across all ongoing projects and conversations";

async function titleAppearance(title: Locator) {
  return title.evaluate(async (element) => {
    // Let hover transitions actually start and finish before comparing geometry.
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    const row = element.closest("[data-todo-id]")!;
    await Promise.all(row.getAnimations({ subtree: true }).map((animation) => animation.finished));
    const style = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    return {
      color: style.color,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing,
      rects: Array.from(range.getClientRects(), ({ x, y, width, height }) => ({
        x,
        y,
        width,
        height,
      })),
    };
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`to-do titles keep their hovered contrast and geometry at rest in ${theme} mode`, async ({
    openCake,
  }) => {
    const scenario = findVisualCaptureScenario("project-chat-todos")!;
    const { application: app, page } = await openCake({
      seed: async (paths) => {
        const dispose = await scenario.seed(paths, theme);
        const applicationPath = join(paths.cakeHome, "state", "application.json");
        const application = JSON.parse(await readFile(applicationPath, "utf8"));
        application.data.projects[0].todos.items.find(
          (item: { title: string }) => item.title === "Improve project navigation",
        ).title = navigationTitle;
        await writeFile(applicationPath, JSON.stringify(application));
        return dispose;
      },
    });
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: theme });
    await scenario.prepare(page, "done", app);
    const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
    const associated = panel.getByRole("button", { name: "Startup investigation", exact: true });
    await expect(
      panel.getByRole("button", { name: "Startup investigation", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(associated.locator("..")).toHaveAttribute("data-associated", "true");
    // To-do focus is persistent view focus, not actual navigation selection.
    await expect(associated).not.toHaveAttribute("aria-current");
    await expect(associated.locator("..")).toHaveAttribute("data-view-focused", "true");
    await expect(associated.locator("..")).toHaveClass(/ring-accent/);

    for (const [name, done] of [
      ["Startup investigation", false],
      [navigationTitle, false],
      ["Discuss the next milestone", true],
    ] as const) {
      const action = panel.getByRole("button", { name, exact: true });
      const title = action.getByText(name, { exact: true });
      const row = action.locator("..");
      await page.mouse.move(1, 1);
      const resting = await titleAppearance(title);
      expect(resting.fontWeight).toBe("500");
      const background = await row.evaluate((element) => getComputedStyle(element).backgroundColor);
      await action.hover();
      const hovered = await titleAppearance(title);
      if (!done) {
        // The existing row hover foreground is the requested resting title contrast.
        const foreground = await row.evaluate((element) => getComputedStyle(element).color);
        expect.soft(resting.color).toBe(foreground);
      } else {
        // Done titles stay muted even when the description uses popover foreground.
        await expect(title).toHaveClass(/\btext-muted-foreground\b/);
        expect(resting.color).not.toBe(
          await row.evaluate((element) => getComputedStyle(element).color),
        );
      }
      expect.soft(hovered).toEqual(resting);
      expect(await row.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
        background,
      );
      // Hovering leading controls must not move or recolor the title either.
      await row
        .getByRole("button", { name: `Change label for ${name}. Current label: Unlabelled` })
        .hover();
      expect(await titleAppearance(title)).toEqual(resting);
      await row
        .getByRole("button", { name: `Attach to-do as context: ${name}`, exact: true })
        .hover();
      expect(await titleAppearance(title)).toEqual(resting);
      await page.mouse.move(1, 1);
      expect(await titleAppearance(title)).toEqual(resting);
    }

    // Deselecting context retains the same typography and contrast.
    const title = associated.getByText("Startup investigation", { exact: true });
    await page.mouse.move(1, 1);
    const selected = await titleAppearance(title);
    const selectionBar = page.locator('[data-slot="selection-bar"]');
    await selectionBar.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(
      panel.getByRole("button", { name: "Startup investigation", exact: true }),
    ).toHaveAttribute("aria-pressed", "false");
    await expect(associated.locator("..")).not.toHaveAttribute("data-associated");
    await page.mouse.move(1, 1);
    // All messages returns the row from Current to its underlying section.
    // Position changes, but typography and rendered text dimensions stay identical.
    await expect(selectionBar).toHaveCount(0);
    const { rects: selectedRects, ...selectedTypography } = selected;
    const { rects: unfocusedRects, ...unfocusedTypography } = await titleAppearance(title);
    expect(unfocusedTypography).toEqual(selectedTypography);
    expect(unfocusedRects.map(({ width, height }) => ({ width, height }))).toEqual(
      selectedRects.map(({ width, height }) => ({ width, height })),
    );

    // The status indicator precedes the title; completion and attachment use fixed right-hand slots.
    for (const width of [1500, 600]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [name, done] of [
        ["Startup investigation", false],
        [navigationTitle, false],
        ["Discuss the next milestone", true],
      ] as const) {
        const action = panel.getByRole("button", { name, exact: true });
        const row = action.locator("..");
        const completion = row.getByRole("button", {
          name: `${done ? "Reopen" : "Mark done"}: ${name}`,
          exact: true,
        });
        const attach = row.getByRole("button", {
          name: `Attach to-do as context: ${name}`,
          exact: true,
        });
        const status = row.locator('[data-slot="nav-trailing"] [role="img"]').first();
        await expect(attach).toBeVisible();
        await expect(attach.locator("svg")).toHaveAttribute("aria-hidden", "true");
        await expect(attach.locator("svg")).toHaveCSS("width", "12px");
        await expect(attach.locator("svg")).toHaveCSS("height", "12px");
        await expect(row.locator("button button")).toHaveCount(0);
        // Responsive pane transitions must settle before comparing independently read bounds.
        await expect(async () => {
          const completionBox = (await completion.boundingBox())!;
          const attachBox = (await attach.boundingBox())!;
          const titleBox = (await action.boundingBox())!;
          const statusBox = (await status.boundingBox())!;
          expect(statusBox.x + statusBox.width).toBeLessThan(titleBox.x);
          expect(completionBox.x + completionBox.width).toBeLessThanOrEqual(attachBox.x + 4);
          const rowBox = (await row.boundingBox())!;
          const actionsBox = (await row.locator('[data-slot="todo-actions"]').boundingBox())!;
          const layout = await row.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              tracks: style.gridTemplateColumns,
              rowWidth: element.clientWidth,
              scrollWidth: element.scrollWidth,
              viewport: innerWidth,
            };
          });
          expect(
            actionsBox.x + actionsBox.width,
            `${width}px: ${name} action group stays inside the row (${JSON.stringify(layout)})`,
          ).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.1);
          // Actions float over the end of the title (b51e457ad), so the title keeps the row's width.
          expect(titleBox.x + titleBox.width).toBeGreaterThan(actionsBox.x);
          expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
          expect(attachBox.width).toBeGreaterThanOrEqual(24);
          expect(attachBox.height).toBeGreaterThanOrEqual(24);
          const alignment = await action.evaluate((element) => {
            const row = element.parentElement!;
            const style = getComputedStyle(element);
            const titleLeft = element.getBoundingClientRect().left;
            const titleCenter =
              element.getBoundingClientRect().top +
              parseFloat(style.paddingTop) +
              parseFloat(style.lineHeight) / 2;
            const icons = Array.from(
              row.querySelectorAll(
                '[data-slot="nav-trailing"] [role="img"], [data-slot="todo-actions"] svg',
              ),
            );
            return {
              iconCenters: icons.map((icon) => {
                const box = icon.getBoundingClientRect();
                return box.top + box.height / 2;
              }),
              titleCenter,
              titleLeft,
              bodyLefts: Array.from(
                row.querySelectorAll(":scope > p"),
                (content) => content.getBoundingClientRect().left,
              ),
              lineHeight: parseFloat(style.lineHeight),
              actionCount: row.querySelectorAll('[data-slot="todo-actions"] button').length,
            };
          });
          // The leading status plus every row action, including Focus (3977f22d).
          expect(alignment.actionCount).toBeGreaterThanOrEqual(3);
          expect(alignment.iconCenters).toHaveLength(1 + alignment.actionCount);
          for (const center of alignment.iconCenters)
            expect(
              Math.abs(center - alignment.titleCenter),
              `${width}px ${name}: icon centers ${JSON.stringify(alignment.iconCenters)} vs title ${alignment.titleCenter}`,
            ).toBeLessThan(0.5);
          for (const left of alignment.bodyLefts)
            expect(Math.abs(left - alignment.titleLeft)).toBeLessThan(0.5);
          if (name === navigationTitle && width === 1500)
            expect(titleBox.height).toBeGreaterThan(alignment.lineHeight);
          expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
            true,
          );
        }).toPass({ timeout: 3500 });
      }
    }
  });
}

test("user messages with long attachment names and unbroken text stay inside the chat column", async ({
  openCake,
}) => {
  const { application, paths } = await openCake({ seed: async () => undefined });
  await build({
    entryPoints: [join(import.meta.dirname, "user-message-overflow-fixture.tsx")],
    outfile: join(paths.root, "fixture.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    target: "es2022",
    loader: { ".css": "empty", ".svg": "text", ".png": "dataurl" },
    plugins: [rendererFixturePlugin],
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
  });
  const assets = join(repository, "out/renderer/assets");
  const css = (await readdir(assets)).find(
    (name) => name.startsWith("index-") && name.endsWith(".css"),
  )!;
  const document = join(paths.root, "fixture.html");
  await writeFile(
    document,
    `<!doctype html><html class="dark"><head><link rel="stylesheet" href="${pathToFileURL(join(assets, css))}"></head><body><div id="root"></div><script type="module" src="./fixture.js"></script></body></html>`,
  );
  // The fixture needs only Chromium, so it gets a window of its own beside Cake's.
  const opened = application.waitForEvent("window");
  await application.evaluate(({ BrowserWindow }, document) => {
    void new BrowserWindow({ show: false, width: 900, height: 2400 }).loadFile(document);
  }, document);
  const page = await opened;
  await expect(page.locator('[data-slot="message"]')).toHaveCount(4);
  for (const column of ["desktop", "phone"]) {
    await page.getByTestId(column).screenshot({ path: test.info().outputPath(`${column}.png`) });
    const problems = await page.getByTestId(column).evaluate((section) => {
      const bounds = section.getBoundingClientRect();
      const right = bounds.right - parseFloat(getComputedStyle(section).paddingRight);
      const found: string[] = [];
      const describe = (element: Element) =>
        `${element.tagName.toLowerCase()}[${element.getAttribute("data-slot") ?? element.className.toString().slice(0, 40)}] "${element.textContent?.slice(0, 40)}"`;
      for (const message of section.querySelectorAll('[data-slot="message"]')) {
        for (const element of [message, ...message.querySelectorAll("*")]) {
          if (!(element instanceof HTMLElement) || element.offsetParent === null) continue;
          // Screen-reader text is clipped on purpose.
          if (element.classList.contains("sr-only")) continue;
          const rect = element.getBoundingClientRect();
          if (rect.right > right + 0.5)
            found.push(`${describe(element)} ends at ${rect.right}, column at ${right}`);
          const style = getComputedStyle(element);
          const clips = style.overflowX !== "visible" || style.textOverflow === "ellipsis";
          if (clips && element.scrollWidth > element.clientWidth + 1)
            found.push(
              `${describe(element)} clips ${element.scrollWidth - element.clientWidth}px of content`,
            );
        }
      }
      return found;
    });
    expect(problems, column).toEqual([]);
  }
});
