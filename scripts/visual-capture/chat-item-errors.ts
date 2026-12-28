import { expect, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

/** Cake's own projections never produce such items, so no seeded backend shows them. */
export function createChatItemErrorsScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "chat-item-errors",
    description: "A chat with items that could not be shown, one with its details open",
    states: ["default"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("chat-item-errors", paths.userData, theme);
      return close;
    },
    async prepare(_page, _state, application) {
      view = await openRendererFixture(application!, url);
      const errors = view.locator('[data-slot="transcript-item-error"]');
      await expect(errors).toHaveCount(2);
      const repeated = errors.filter({ hasText: "RepeatedItemIdError" });
      await repeated.getByText("Details", { exact: true }).click();
      await expect(repeated.getByText("RepeatedItemIdError")).toBeVisible();
      await expect(view.getByText("The last answer still shows.")).toBeVisible();
      await expect(view.getByRole("combobox", { name: /^Message/ })).toBeVisible();
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: () => view.locator('[data-slot="chat"]'),
  };
}
