import { expect, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

/** The step has to last for as long as the picture takes, so the backend's updates are made up. */
export function createStopOptionsScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "stop-options",
    description: "What a hold on Stop offers, the wait for the step to end, and a paused queue",
    states: [
      "options",
      "empty",
      "waiting",
      "paused",
      "incoming",
      "phone-options",
      "phone-waiting",
      "phone-paused",
    ],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("stop-options", paths.userData, theme);
      return close;
    },
    async prepare(_page, state, application) {
      const phone = state.startsWith("phone-");
      const shows = state.replace("phone-", "");
      const queue = shows === "options" || shows === "paused" ? "own" : shows;
      view = await openRendererFixture(
        application!,
        `${url}${phone ? "&phone" : ""}&queue=${queue}`,
      );
      await view.setViewportSize(
        phone ? { width: 390, height: 844 } : { width: 1000, height: 720 },
      );
      const stop = view.getByRole("button", { name: "Stop", exact: true });
      await stop.click({ delay: 550 });
      const option = (name: string) => view.getByRole("menuitem", { name, exact: true });
      await expect(option("Stop after this step")).toBeVisible();
      if (shows === "empty") {
        await option("Pause queue").hover();
        await expect(view.getByRole("tooltip")).toHaveText("No messages waiting");
      } else if (shows === "waiting") {
        await option("Stop after this step").click();
        await expect(view.getByText("Stops after this step")).toBeVisible();
      } else if (shows !== "options") {
        await option("Pause queue").click();
        await expect(view.getByRole("button", { name: "Resume queue" })).toBeVisible();
      }
      await expect(stop).toBeInViewport();
      if (shows !== "empty") await view.mouse.move(1, 1);
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: () => view.locator("body"),
  };
}
