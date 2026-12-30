import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { dialogue, seedPermanentChat } from "../helpers/permanentChat";
import { seedIdleModel } from "./fixtures/fixture-model";

const repository = resolve(import.meta.dirname, "../..");
const turns = 90;

test("a subject's older messages load while scrolling up, without moving the text", async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-subject-paging-"));
  const home = join(root, "home");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  await Promise.all([home, userData].map((path) => mkdir(path, { recursive: true })));
  await seedIdleModel(cakeHome);
  await seedPermanentChat(
    cakeHome,
    dialogue(
      Array.from({ length: turns * 2 }, (_, index) =>
        index % 2 ? `Schedule answer ${(index - 1) / 2}` : `Schedule question ${index / 2}`,
      ),
      [{ topic: "Release schedule" }],
    ),
    { home },
  );
  const app = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      HOME: home,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_HOME: cakeHome,
      CAKE_ELECTRON_USER_DATA: userData,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await page.getByRole("button", { name: "Browse context", exact: true }).first().click();
    const context = page.getByRole("dialog", { name: "Context", exact: true });
    await context.getByRole("button", { name: "Topics", exact: true }).click();
    await context.getByRole("button", { name: /Release schedule/ }).click();
    const messages = context.locator("[data-subject-message]");
    const heading = context.getByRole("heading", { name: "Release schedule" });
    const scroller = heading.locator('xpath=ancestor::*[contains(@class, "overflow-auto")]');
    // The newest page starts on screen, so one more loads above it, and no further ones.
    await expect(messages).toHaveCount(60);
    // test-time: measurement — Observe a quiet window after paging to catch an unintended second fetch.
    await page.waitForTimeout(500);
    await expect(messages).toHaveCount(60);
    await expect(messages.nth(30)).toBeInViewport();
    await expect(heading).toBeInViewport();
    await expect(context.getByRole("button", { name: "Show older messages" })).toHaveCount(0);
    await context.screenshot({ path: info.outputPath("subject-opened.png") });

    for (const loaded of [90, 120, 150, 180]) {
      const moved = await scroller.evaluate(async (element) => {
        const count = () => element.querySelectorAll("[data-subject-message]").length;
        const before = count();
        const row = element.querySelector("[data-subject-message]")!;
        element.scrollTop = 0;
        const y = row.getBoundingClientRect().y;
        for (let frame = 0; frame < 300 && count() === before; frame++)
          await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)));
        return row.getBoundingClientRect().y - y;
      });
      expect(Math.abs(moved)).toBeLessThanOrEqual(1);
      await expect(messages).toHaveCount(loaded);
      // test-time: measurement — Observe a quiet window after paging to catch an unintended second fetch.
      await page.waitForTimeout(200);
      await expect(messages).toHaveCount(loaded);
    }
    await expect(context.locator('[data-slot="history-edge"]')).toHaveCount(0);
    await scroller.hover();
    await page.mouse.wheel(0, -20_000);
    await expect(context.getByText("Schedule question 0", { exact: true })).toBeInViewport();
    await context.screenshot({ path: info.outputPath("subject-first-message.png") });
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
