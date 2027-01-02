import { expect, type Locator, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

const headlines: Record<string, string | RegExp> = {
  waiting: "Waiting for 2 working sessions",
  selected: "3 sessions wait for you to start",
  starting: "3 sessions wait for you to start",
  checking: "Checking 2 sessions",
  "add-all": "Checking 2 sessions",
  "add-selected": "Checking 2 sessions",
  "add-confirm": "Checking 2 sessions",
  rechecking: "Checking 2 sessions",
  history: "Nothing is waiting",
  "queue-settings": "Waiting for 2 working sessions",
  parallel: "Checking 2 sessions",
  reporting: "Checking 2 sessions",
  "reported-failure": "Check failed",
  repairing: "An agent is repairing the batch of 2 sessions",
  "repair-waiting": "An agent is repairing the batch of 2 sessions",
  "repair-session": "",
  "repair-idle": "The repair agent is idle",
  repaired: "Nothing is waiting",
  closing: "Waiting for 2 working sessions",
  "merge-now": "An agent is repairing the batch of 2 sessions",
  stopped: "The agent stopped the batch",
  asleep: "Waiting for the Mac to wake up",
  empty: "Nothing is waiting",
  paused: "Check fails on main",
  "fast-track-menu": "Waiting for 2 working sessions",
  "fast-track-confirm": "Waiting for 2 working sessions",
  "fast-track-history": "Nothing is waiting",
  settings: "Waiting for 2 working sessions",
  "landing-hold": "Waiting for 2 working sessions",
  "all-held": "3 sessions held",
};

/** A dialog fades in. */
const shown = async (dialog: Locator) => {
  await expect(dialog).toBeVisible();
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map(({ finished }) => finished)),
  );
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
      if (state === "repair-session") {
        await expect(view.getByRole("list", { name: "Background jobs" })).toContainText(
          "Failed tests on main alone",
        );
        await view.mouse.move(1, 1);
        await view.waitForFunction(() => document.fonts.status === "loaded");
        return;
      }
      const queue = view.getByRole("region", { name: "Merge queue", exact: true }).filter({
        has: view.getByRole("heading", { level: 1 }),
      });
      await expect(queue.getByRole("heading", { level: 1 })).toHaveText(headlines[state]!);
      if (state === "selected")
        for (const title of ["Sign in with a passkey", "Show plan usage in the sidebar"])
          await queue.getByRole("checkbox", { name: `Select ${title}`, exact: true }).check();
      if (state === "starting") {
        await queue.getByRole("button", { name: "Check and merge all", exact: true }).click();
        await expect(queue.getByRole("heading", { level: 1 })).toHaveText(
          "Starting a batch of 3 sessions",
        );
      }
      if (state.startsWith("add-")) {
        const next = queue.getByRole("region", { name: "Next batch", exact: true });
        if (state !== "add-all")
          for (const title of [
            "Keep the scroll position when a chat reopens",
            "Move drafts between projects",
          ])
            await next.getByRole("checkbox", { name: `Select ${title}`, exact: true }).check();
        if (state === "add-confirm") {
          await next.getByRole("button", { name: "Add 2 to current batch", exact: true }).click();
          await shown(view.getByRole("dialog", { name: "Add 2 sessions to the current batch" }));
        } else await next.scrollIntoViewIfNeeded();
      }
      if (state === "landing-hold")
        await expect(queue.getByText(/On hold: Waiting for the full check of main/)).toBeVisible();
      if (state === "merge-now") {
        await queue
          .getByRole("region", { name: "Current batch", exact: true })
          .getByRole("button", { name: "Merge now…", exact: true })
          .click();
        await shown(view.getByRole("dialog", { name: "Merge 2 sessions now" }));
      }
      if (state === "fast-track-menu" || state === "fast-track-confirm") {
        const id = state === "fast-track-menu" ? "retry" : "passkey";
        await view
          .locator(`.session-item[data-session-id="${id}"]`)
          .first()
          .click({ button: "right" });
        const menu = view.getByRole("dialog", { name: "Session actions" });
        await shown(menu);
        if (state === "fast-track-confirm") {
          await menu.getByRole("button", { name: "Fast Track", exact: true }).click();
          await shown(view.getByRole("dialog", { name: "Merge “Sign in with a passkey” now?" }));
        }
      }
      if (state === "checking")
        await queue.getByRole("button", { name: /^pnpm test:unit Running/ }).click();
      if (state === "parallel")
        await queue.getByRole("button", { name: /^pnpm test Running/ }).click();
      if (state === "rechecking") {
        await expect(
          queue.getByRole("button", { name: "Earlier checks and repairs" }),
        ).toHaveAttribute("aria-expanded", "false");
        await expect(
          queue.getByRole("button", { name: /^pnpm test Running.*Live log/ }),
        ).toBeVisible();
      }
      if (state === "queue-settings") {
        await queue.getByRole("button", { name: "Settings", exact: true }).click();
        await expect(view.getByRole("dialog", { name: "Merge queue settings" })).toBeVisible();
      }
      if (["repaired", "history", "fast-track-history"].includes(state))
        await queue.getByRole("button", { name: "History", exact: true }).click();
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
      // Row hover targets extend into the gutter. The pane itself must never scroll sideways.
      await expect
        .poll(() =>
          view
            .locator('[data-slot="merge-queue-view"]')
            .evaluate((element) => element.scrollWidth - element.clientWidth),
        )
        .toBe(0);
      await view.mouse.move(1, 1);
      await view.waitForFunction(() => document.fonts.status === "loaded");
      // On a phone the project drawer slides away. The pulse of a running dot never ends.
      await expect
        .poll(() =>
          view.evaluate(
            () =>
              document
                .getAnimations()
                .filter(
                  ({ effect, playState }) =>
                    playState === "running" && effect?.getComputedTiming().iterations !== Infinity,
                ).length,
          ),
        )
        .toBe(0);
    },
    region: () => view.locator("body"),
  };
}
