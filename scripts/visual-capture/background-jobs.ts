import { expect, type Page } from "@playwright/test";
import { buildRendererFixture, openRendererFixture } from "./renderer-fixture-page";
import type { VisualCaptureScenario } from "./scenarios";

/**
 * Jobs that have run for an hour or wait in a queue. No seeded backend has these, so the whole app
 * renders over made-up backend updates.
 */
export function createBackgroundJobsScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "background-jobs",
    description:
      "What a session left running: in its chat, above the message box and in the sidebar",
    states: [
      "default",
      "output",
      "command",
      "queued",
      "sidebar",
      "phone",
      "phone-output",
      "phone-command",
    ],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      url = await buildRendererFixture("background-jobs", paths.userData, theme);
      return close;
    },
    async prepare(_page, state, application) {
      const phone = state.startsWith("phone");
      const command = state.endsWith("command");
      const session = command ? "checks" : state === "queued" ? "queued" : undefined;
      view = await openRendererFixture(
        application!,
        `${url}${phone ? "&phone" : ""}${session ? `&session=${session}` : ""}`,
      );
      await view.setViewportSize(
        phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      );
      const jobs = view.locator('[data-slot="background-job"]');
      const activity = view.getByRole("button", { name: /^\d+ (working|queued)/ });
      await expect(jobs).toHaveCount(session ? 1 : 2);
      await expect(activity).toBeVisible();
      if (!phone)
        await view
          .getByRole("button", { name: /^Project Sessions/ })
          .first()
          .click();
      if (command) {
        await jobs.first().getByRole("button").click();
        await expect(jobs.locator("pre")).toContainText("for check in typecheck");
        await expect(jobs.getByText("No output yet")).toBeInViewport();
      }
      if (state.endsWith("output")) {
        // The activity list brings back jobs that the reader scrolled away from.
        await view.getByText("The change is in place").hover();
        await view.mouse.wheel(0, -2_000);
        await activity.click();
        await view
          .getByRole("button", { name: /^Show background job:/ })
          .first()
          .click();
        await jobs.first().getByRole("button").click();
        const code = view.getByRole("group", { name: /^Output of/ }).locator("pre");
        await expect(code).toContainText("[613/1184]");
        await expect(code).toContainText("\n![last screen](./shots/undo.png)\n");
        await expect
          .poll(() =>
            code.evaluate(
              ({ scrollHeight, clientHeight, scrollTop }) =>
                scrollHeight > clientHeight && scrollHeight - clientHeight - scrollTop < 2,
            ),
          )
          .toBe(true);
        await expect
          .poll(async () => {
            const last = (await jobs.last().boundingBox())!;
            return last.y + last.height <= (await activity.boundingBox())!.y;
          })
          .toBe(true);
      }
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (_page, state) =>
      state === "sidebar" ? view.locator('[aria-label="Workspace"]').first() : view.locator("body"),
  };
}
