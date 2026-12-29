import { expect, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

/** A seeded backend has no agent that runs skills, so the active ones are made up. */
export function createEphemeralInstructionsScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "ephemeral-instructions",
    description:
      "A Project Chat with active skills, as the button in the message box and as the open list",
    states: ["closed", "open"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("ephemeral-instructions", paths.userData, theme);
      return close;
    },
    async prepare(_page, state, application) {
      view = await openRendererFixture(application!, url);
      const pill = view.getByRole("button", { name: "3 skills active" });
      await expect(pill).toBeVisible();
      if (state === "open") {
        await pill.click();
        const list = view.getByRole("list", { name: "Active skills and instructions" });
        await list.getByRole("button", { name: /^plain-language/ }).click();
        await expect(list.getByText("Explain it the way")).toBeVisible();
      }
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: () => view.locator('[data-slot="chat"]'),
  };
}
