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
      const list = view.locator('[data-slot="session-waits"]');
      if (state === "collapsed")
        await expect(
          list.getByRole("button", { name: "Delegated" }).locator(".session-status"),
        ).toBeVisible();
      else {
        await expect(list.getByText("Waiting on you", { exact: true })).toHaveCount(2);
        for (const status of ["In merge queue", "Queue stopped"])
          await expect(list.getByText(status, { exact: true }).first()).toBeInViewport({
            ratio: 1,
          });
        await expect(list.getByText(/^On hold: /)).toBeVisible();
        await expect(list.getByText(/^Waiting for Remove duplicate Electron/)).toBeVisible();
        await expect(list.locator('[data-slot="merge-queue-indicator"]')).toHaveCount(4);
        await expect(list.locator('[data-slot="merge-queue-indicator"][data-running]')).toHaveCount(
          1,
        );
      }
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: () => view.locator('[data-slot="session-waits"]'),
  };
}
