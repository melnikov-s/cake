import { expect, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

const names: Record<string, string> = {
  updating: "Updating Cake, building",
  failed: "Update failed",
};

/**
 * The Update button of the title bar. Only a Cake that its launcher started from a checkout with
 * newer commits offers an update, so the real app renders here over made-up update states.
 */
export function createSourceUpdateScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "source-update",
    description:
      "The Update button at the right end of the title bar; up to 620 px wide it is the phone's icon",
    states: ["default", "workspace-closed", "hover", "updating", "failed", "library"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("source-update", paths.userData, theme);
      return close;
    },
    async prepare(page, state, application) {
      const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      const phone = size.width <= 620;
      view = await openRendererFixture(
        application!,
        `${url}&state=${state}${phone ? "&browser" : ""}`,
      );
      await view.setViewportSize(size);
      const button = view.getByRole("button", {
        name: names[state] ?? "Update Cake, 3 new commits",
        exact: true,
      });
      await expect(button).toBeVisible();
      if (state === "library")
        await view
          .getByRole("navigation", { name: "Projects and global utilities" })
          .getByRole("button", { name: "Artifacts", exact: true })
          .click();
      await view.waitForFunction(() => document.fonts.status === "loaded");
      if (!phone) {
        const header = view.locator(
          state === "library"
            ? '[data-slot="workspace-header"]'
            : '[data-slot="workspace-native-header"]',
        );
        const beside =
          state === "library"
            ? view.getByRole("button", { name: "Close all artifacts" })
            : header.getByRole("group", { name: "Conversation workspace" });
        await expect(header).toHaveCSS("-webkit-app-region", "drag");
        await expect(button).toHaveCSS("-webkit-app-region", "no-drag");
        await expect(button).toHaveText("Update");
        const box = (await button.boundingBox())!;
        const left = (await beside.boundingBox())!;
        const bar = (await header.boundingBox())!;
        // The same place and size in every state and on every page.
        expect({ right: size.width - box.x - box.width, width: box.width }).toEqual({
          right: 40,
          width: 80,
        });
        expect(left.x + left.width).toBeLessThanOrEqual(box.x);
        expect(Math.abs(box.y + box.height / 2 - (bar.y + (bar.height - 1) / 2))).toBeLessThan(1);
        const inside = await button.evaluate((element) => ({
          overflow: element.scrollWidth - element.clientWidth,
        }));
        expect(inside.overflow).toBe(0);
        if (state !== "library") {
          const toggle = (await view
            .locator('[data-slot="shell-workspace-toggle"]')
            .boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(toggle.x);
        }
      }
      // Fails when something else would take the click. It clicks nothing.
      await button.click({ trial: true });
      if (state === "hover") {
        await button.hover();
        await expect(view.getByRole("tooltip")).toBeVisible();
      } else await view.mouse.move(size.width / 2, size.height / 2);
    },
    region: () => view.locator("body"),
  };
}
