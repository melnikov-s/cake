import { expect, type Page } from "@playwright/test";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat.ts";
import type { VisualCaptureScenario } from "./scenarios";

const exchanges = [
  ["Which release should the notes cover?", "Only 2.4. The older fixes are already published.", 9],
  ["Why is startup slow?", "The session list loads twice, once for each window.", 9],
  ["Can we load it once and share it?", "Yes. The second window can wait for the first load.", 9],
  ["When should we publish the notes?", "With the next release, after the startup fix lands.", 9],
  ["What should the tooltip say?", "Use the same wording as the button.", 0],
] as const;

/** Where the message that Up selects lands, in a Project Chat with pinned headings. */
export function createMessageStopsScenario(
  base: VisualCaptureScenario,
  openProjectChat: (page: Page) => Promise<void>,
): VisualCaptureScenario {
  return {
    name: "message-stops",
    description: "The question that the Up key selects: the newest one, or one in a long chat",
    states: ["newest", "middle"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      await seedPermanentChat(
        paths.cakeHome,
        dialogue(
          exchanges.flatMap(([question, answer, points]) => [
            question,
            [answer, ...Array.from({ length: points }, (_, i) => `Point ${i + 1}. ${answer}`)].join(
              "\n\n",
            ),
          ]),
          [
            { topic: "Release notes scope" },
            { topic: "Slow startup" },
            undefined,
            { topic: "Release note timing" },
            { topic: "Workspace tooltip" },
          ],
        ),
        { project: paths.project },
      );
      return close;
    },
    async prepare(page, state) {
      await openProjectChat(page);
      const composer = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
      const pane = page.locator('[data-slot="chat"]').filter({ has: composer });
      await expect(pane.getByText(exchanges.at(-1)![1], { exact: true })).toBeVisible();
      await composer.click();
      const steps = state === "newest" ? 1 : 3;
      for (let step = 0; step < steps; step++) await page.keyboard.press("ArrowUp");
      const selected = pane.locator('[data-slot="transcript-item"][aria-current="true"]');
      const question = selected.getByText(exchanges.at(-steps)![0], { exact: true });
      await expect(question).toBeInViewport({ ratio: 0.9 });
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator('[data-slot="chat"]').last(),
  };
}
