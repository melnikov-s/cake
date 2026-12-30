import { expect, type Page } from "@playwright/test";
import { MIN_WORKSPACE_PANEL_WIDTH } from "../../src/renderer/lib/workspace-panel-geometry";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

/**
 * A running merge batch takes everything that waits, so no seeded backend shows each status at
 * once. The real list and Stores therefore render here over made-up backend updates.
 */
export function createSessionWaitsScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "session-waits",
    description: "What each delegated session waits for, in place of its last activity time",
    states: ["default", "narrow", "collapsed"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("session-waits", paths.userData, theme);
      return close;
    },
    async prepare(_page, state, application) {
      const width = state === "narrow" ? MIN_WORKSPACE_PANEL_WIDTH : 340;
      view = await openRendererFixture(
        application!,
        `${url}&width=${width}${state === "collapsed" ? "&collapsed" : ""}`,
      );
      // Let selection reveal the held row in the initial window before resizing for capture.
      if (state === "collapsed") await view.setViewportSize({ width, height: 640 });
      const list = view.locator('[data-slot="session-waits"]');
      if (state === "collapsed")
        await expect(
          list.getByRole("button", { name: "Delegated" }).locator(".session-status"),
        ).toBeVisible();
      else {
        const held = list.locator('.session-item[data-session-id="held"]');
        await expect(held).toHaveAttribute("data-navigation-active", "true");
        // scrollIntoView rounds the scroll offset, but row heights can be fractional.
        // Wait for content-visibility:auto rows above the selection to take their real height.
        await view.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        await expect(held).toBeInViewport({ ratio: 0.99 });
        const idle = list.locator('.session-item[data-session-id="idle"]');
        await idle.scrollIntoViewIfNeeded();
        await expect(idle).toBeInViewport({ ratio: 0.99 });
        await view.setViewportSize({ width, height: 1020 });
        await expect(list.getByText("Waiting on you", { exact: true })).toHaveCount(2);
        for (const status of ["In merge queue", "Queue stopped"])
          await expect(list.getByText(status, { exact: true }).first()).toBeInViewport({
            ratio: 1,
          });
        await expect(list.getByText("On hold", { exact: true })).toBeVisible();
        await expect(list.getByText(/^Waiting for the open merge queue/)).toBeVisible();
        await expect(list.locator('[data-slot="background-job-reason"]')).toHaveCount(2);
        await expect(list.getByText(/^Waiting for Remove duplicate Electron/)).toBeVisible();
        await expect(list.locator('[data-slot="merge-queue-indicator"]')).toHaveCount(4);
        await expect(list.locator('[data-slot="merge-queue-indicator"][data-running]')).toHaveCount(
          1,
        );
      }
      await view.waitForFunction(() => document.fonts.status === "loaded");
      if (state === "collapsed") return;

      // In particular, being present in the DOM doesn't mean the counts haven't wrapped
      // into a clipped line or that there's room for more than the worktree icon.
      const rows = list.locator('.session-item:not([data-session-id="mine"])');
      await expect(rows).toHaveCount(12);
      const clipped = await rows.evaluateAll((items) =>
        items.flatMap((item) => {
          const rect = (selector: string) => item.querySelector(selector)!.getBoundingClientRect();
          const line = rect('[data-slot="session-description"]');
          const stats = rect('[data-slot="contribution-stats"]');
          const name = rect('[data-slot="session-worktree"] > .truncate');
          const detail = item
            .querySelector('[data-slot="session-detail"]')
            ?.getBoundingClientRect();
          return stats.top >= line.top &&
            stats.bottom <= line.bottom &&
            stats.left >= line.left &&
            stats.right <= name.left &&
            name.width > 24 &&
            name.right <= line.right &&
            (!detail ||
              (detail.top >= line.bottom && detail.bottom <= item.getBoundingClientRect().bottom))
            ? []
            : [item.getAttribute("data-session-id")];
        }),
      );
      expect(clipped).toEqual([]);
      await expect(list.locator('[data-slot="session-detail"]')).toHaveCount(3);
    },
    region: () => view.locator('[data-slot="session-waits"]'),
  };
}
