import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { parseVisualCaptureArguments } from "../../scripts/visual-capture/arguments";
import { captureVisual } from "../../scripts/visual-capture/capture";
import { createSessionOutcomesScenario } from "../../scripts/visual-capture/session-outcomes";
import { withSystemClipboard } from "./clipboard-harness";
import { closeAgentActivity, openAgentActivity } from "./fixtures/agent-activity";

for (const [scenario, state] of [
  ["incoming-report-recap", "fullscreen"],
  ["session-messages", "default"],
  ["session-messages", "project"],
  ["project-chat-source-cards", "expanded"],
] as const) {
  test(`${scenario} retains its ${state} visual workflow`, async () => {
    const outputRoot = await mkdtemp(join(tmpdir(), "cake-message-scenario-"));
    try {
      await captureVisual(
        parseVisualCaptureArguments([
          scenario,
          "--state",
          state,
          "--output",
          join(outputRoot, "message.png"),
          "--no-build",
        ]),
      );
    } finally {
      await rm(outputRoot, { recursive: true, force: true });
    }
  });
}

const repository = resolve(import.meta.dirname, "../..");
for (const theme of ["dark", "light"] as const)
  test(`incoming cards share one summary row with live task sections (${theme})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "cake-incoming-cards-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    const scenario = findVisualCaptureScenario("incoming-task-sections");
    if (!scenario) throw new Error("Missing incoming task fixture");
    await scenario.seed(paths, theme);
    const app = await electron.launch({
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
    try {
      const page = await app.firstWindow();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setContentSize(1800, 1100),
      );
      await scenario.prepare(page, "dropdowns");
      const report = page.getByRole("article", { name: "Subagent complete", exact: true });
      const source = page
        .locator('[data-slot="session-message"]')
        .filter({ has: page.getByRole("button", { name: "Fix the flaky build", exact: true }) });
      const batch = page.locator('[data-slot="session-message"]').filter({
        has: page.getByRole("button", { name: "Draft the release notes", exact: true }),
      });
      const toggle = (card: typeof source) => card.locator('[data-slot="response-disclosure"]');
      const sourceToggle = toggle(source);
      const skin = await sourceToggle.getAttribute("class");
      for (const [card, title] of [
        [report, "Planner workflow update"],
        [source, "Fix the flaky build"],
        [batch, "Draft the release notes"],
      ] as const) {
        await expect(toggle(card)).toHaveCount(1);
        await expect(toggle(card)).toHaveAttribute("class", skin ?? "");
        await expect(toggle(card)).toHaveAttribute("aria-expanded", "false");
        await expect(toggle(card)).toHaveAttribute("aria-label", title);
      }
      await sourceToggle.focus();
      await sourceToggle.press("Enter");
      await expect(source.getByRole("heading", { name: "Build fixed" })).toBeVisible();
      await expect(source.locator('[data-streamdown="code-block-body"]')).toContainText(
        "const ready = true;",
      );
      const titleLink = source.getByRole("link", { name: "Open source", exact: true });
      await expect(titleLink).toHaveAttribute(
        "href",
        "cake://session/3d4e5f6a-7b8c-4d9e-8f01-2a3b4c5d6e71?message=build-result",
      );
      const actions = source.locator('[data-slot="message-actions"]');
      const toolbar = actions.locator('[data-slot="message-action-toolbar"]');
      const copy = actions.getByRole("button", { name: "Copy message", exact: true });
      const fullscreen = actions.getByRole("button", { name: /^View message fullscreen:/ });
      // One shared group: Copy, Open source, Reply, then the fullscreen reader.
      await expect(toolbar.locator("button, a")).toHaveCount(4);
      await expect(toolbar.locator("a")).toHaveAttribute("aria-label", "Open source");
      await expect(
        actions.getByRole("button", { name: "Reply to message", exact: true }),
      ).toBeAttached();
      const geometry = await source.evaluate((element) => {
        const box = (selector: string) =>
          element.querySelector(selector)!.getBoundingClientRect().toJSON();
        return {
          card: box('[data-slot="session-message-card"]'),
          actions: box('[data-slot="message-actions"]'),
          header: box('[data-slot="response-header"]'),
          badges: box('[data-slot="session-message-badges"]'),
          fullscreen: box(".fullscreen-trigger"),
        };
      });
      // The shared action bar keeps its footer row below the card. While a tall open card's end
      // is out of view, its toolbar waits in the card's header or beside it, never over the text.
      expect(geometry.actions.y).toBeGreaterThanOrEqual(geometry.card.bottom);
      const { card: box, fullscreen: button, header, badges } = geometry;
      expect(
        (button.top >= header.top &&
          button.bottom <= header.bottom &&
          button.left >= header.right &&
          button.right <= badges.left) ||
          button.bottom <= box.top ||
          button.top >= box.bottom ||
          button.right <= box.left ||
          button.left >= box.right,
      ).toBe(true);
      await sourceToggle.evaluate((button) => button.blur());
      await page.mouse.move(1, 1);
      await expect(toolbar).toHaveCSS("opacity", "0");
      await source.hover();
      await expect(toolbar).toHaveCSS("opacity", "1");
      await page.mouse.move(1, 1);
      await expect(toolbar).toHaveCSS("opacity", "0");
      await copy.focus();
      await expect(copy).toBeFocused();
      await expect(toolbar).toHaveCSS("opacity", "1");
      await withSystemClipboard(app, async () => {
        await copy.press("Enter");
        await expect(
          actions.getByRole("button", { name: "Copied message", exact: true }),
        ).toBeVisible();
        expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain(
          "const ready = true;",
        );
      });
      await fullscreen.focus();
      await expect(toolbar).toHaveCSS("opacity", "1");
      await fullscreen.press("Enter");
      const reader = page.getByRole("dialog", { name: "Fix the flaky build", exact: true });
      await expect(reader.getByRole("heading", { name: "Build fixed" })).toBeVisible();
      await reader.getByRole("button", { name: /^Exit fullscreen/ }).press("Escape");
      await expect(reader).toHaveCount(0);
      await expect(fullscreen).toBeFocused();
      await expect(sourceToggle).toHaveAttribute("aria-expanded", "true");
      // Both the arrow and empty header area toggle; title navigation is separate.
      await sourceToggle.click({ position: { x: 12, y: 16 } });
      await expect(sourceToggle).toHaveAttribute("aria-expanded", "false");
      const headerBox = (await sourceToggle.boundingBox())!;
      await sourceToggle.click({ position: { x: headerBox.width - 8, y: 16 } });
      await expect(sourceToggle).toHaveAttribute("aria-expanded", "true");
      await titleLink.focus();
      await expect(source.locator('[data-slot="response-header"] a')).toHaveCount(0);
      await titleLink.press("Shift+Tab");
      await expect(copy).toBeFocused();
      await sourceToggle.focus();
      await sourceToggle.press("Enter");
      const rail = page
        .getByRole("button", { name: "Show in To-do: Fix the flaky build", exact: true })
        .last();
      // A done to-do's heading offers its trailing Reopen action (81947630).
      const doneStatus = rail
        .locator("..")
        .getByRole("button", { name: "Reopen: Fix the flaky build", exact: true });
      // The heading is in the conversation, which the open sheet covers.
      await closeAgentActivity(page);
      await rail.click();
      // To-dos live in the shared Workspace accessory since chat-first navigation (582d0fc7).
      const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
      // Showing a to-do reveals it without focusing it; Focus is a row action (3977f22d).
      await expect(
        panel.getByRole("button", { name: "Fix the flaky build", exact: true }),
      ).toHaveAttribute("aria-pressed", "false");
      // Row actions appear under the pointer.
      await panel.getByRole("button", { name: "Fix the flaky build", exact: true }).hover();
      await panel.getByRole("button", { name: "Mark done: Fix the flaky build" }).click();
      await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
      await expect(doneStatus).toBeVisible();
      await openAgentActivity(page);
      await toggle(batch).click();
      await expect(batch.getByText(/Draft ready for review/).last()).toBeVisible();
      await toggle(batch).click();
      await toggle(report).hover();
      // The report may already be expanded after navigating the other cards.
      // Establish a collapsed start before exercising its keyboard interaction.
      if ((await toggle(report).getAttribute("aria-expanded")) === "true")
        await toggle(report).press("Enter");
      await expect(toggle(report)).toHaveAttribute("aria-expanded", "false");
      await toggle(report).press("Enter");
      await expect(toggle(report)).toHaveAttribute("aria-expanded", "true");
      await expect(report.getByRole("button", { name: "Assignment details" })).toBeVisible();
      await toggle(report).press("Enter");
      await expect(toggle(report)).toHaveAttribute("aria-expanded", "false");
      await page.reload();
      await page.getByRole("button", { name: "Cake Chat", exact: true }).first().click();
      await expect(doneStatus).toBeVisible();
      await openAgentActivity(page);
      await expect(report).toBeVisible();
      await expect(sourceToggle).toHaveAttribute("aria-expanded", "false");
      const titleLinkAfterReload = source.getByRole("link", {
        name: "Open source",
        exact: true,
      });
      await titleLinkAfterReload.focus();
      await titleLinkAfterReload.press("Enter");
      await expect(page.getByRole("heading", { name: "Build fixed" })).toBeVisible();
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
        ),
      ).toBe(true);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

test("session outcome rows fit their transcript at narrow and wide window widths", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-session-outcomes-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const scenario = createSessionOutcomesScenario();
  await scenario.seed(paths, "dark");
  const app = await electron.launch({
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
  try {
    const page = await app.firstWindow();
    await scenario.prepare(page, "default");
    // Merged work is activity; what still needs the user stays in the chat. Both must fit.
    await openAgentActivity(page);
    const rows = page
      .getByRole("status", { name: "Session results" })
      .locator('[data-slot="session-system-update"]');
    await expect(rows).toHaveCount(4);
    for (const width of [600, 1100]) {
      await app.evaluate(
        ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]?.setContentSize(width, 1000),
        width,
      );
      await expect
        .poll(() =>
          rows.evaluateAll((elements) => elements.every((el) => el.scrollWidth <= el.clientWidth)),
        )
        .toBe(true);
    }
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
