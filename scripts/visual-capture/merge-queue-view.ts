import { expect, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

const headlines: Record<string, string | RegExp> = {
  waiting: /^Next batch starts in/,
  selected: "3 sessions wait for you to start",
  checking: "Checking 2 sessions",
  parallel: "Checking 2 sessions",
  repairing: "An agent is repairing the batch of 2 sessions",
  repaired: "Nothing is waiting",
  closing: /^Next batch starts in/,
  stopped: "Stopped",
  slept: "Stopped",
  empty: "Nothing is waiting",
  settings: /^Next batch starts in/,
  minimum: "Waiting for 1 more session",
  "landing-hold": /^Next batch starts in/,
  "all-held": "3 sessions held",
};

/**
 * The merge queue in place of the chat. No seeded backend holds a check, a stop and repairs still
 * at a chosen moment, so the real app renders here over made-up backend updates.
 */
export function createMergeQueueViewScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "merge-queue-view",
    description: "The merge queue in the main pane, its row in the sidebar and its settings",
    states: Object.keys(headlines),
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("merge-queue-view", paths.userData, theme);
      return close;
    },
    async prepare(page, state, application) {
      const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      view = await openRendererFixture(
        application!,
        `${url}&state=${state}${size.width <= 620 ? "&browser" : ""}`,
      );
      await view.setViewportSize(size);
      const queue = view.getByRole("region", { name: "Merge queue", exact: true }).filter({
        has: view.getByRole("heading", { level: 1 }),
      });
      await expect(queue.getByRole("heading", { level: 1 })).toHaveText(headlines[state]!);
      if (state === "selected")
        for (const title of ["Sign in with a passkey", "Show plan usage in the sidebar"])
          await queue.getByRole("checkbox", { name: `Select ${title}`, exact: true }).check();
      if (state === "landing-hold")
        await expect(queue.getByText(/On hold: Waiting for the full check of main/)).toBeVisible();
      if (state === "checking")
        await queue.getByRole("button", { name: "Show live output", exact: true }).click();
      if (state === "parallel")
        await queue
          .getByRole("button", { name: "Show live output of pnpm test", exact: true })
          .click();
      if (state === "repaired")
        await queue
          .getByRole("region", { name: "History", exact: true })
          .getByRole("button")
          .first()
          .click();
      if (state === "settings")
        await view
          .getByRole("dialog", { name: "Cake settings", exact: true })
          .getByRole("heading", { name: "Merge queue", exact: true })
          .evaluate((element) => element.scrollIntoView({ block: "start" }));
      await view.mouse.move(1, 1);
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: () => view.locator("body"),
  };
}
