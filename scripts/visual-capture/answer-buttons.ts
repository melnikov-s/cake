import { expect } from "@playwright/test";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat";
import { openRequestInspectorFixture } from "./request-inspector-fixture";
import type { VisualCaptureScenario } from "./scenarios";

const texts = [
  "What is the state of the sidebar fix?",
  "The fix is on main, and the sidebar keeps its width after a window resize. Is this to-do finished?\n\n<cake-action>Close the to-do</cake-action>",
  "Why did the export fail last night?",
  "The export stops at the first row without a price. I can skip those rows and list them at the end. Should I build that? <cake-action>Build the export fix</cake-action> <cake-action>Show me an example first</cake-action>\n\nThe failed file is still there, and nobody has to export again before Monday.",
  "And the slow search?",
  "The search reads every note on each key press. An index makes it about ten times faster and adds 4 MB to the app.\n\nHow should I continue?\n\n- <cake-action>Add the index</cake-action>\n- <cake-action>Measure on a phone first</cake-action>\n- <cake-action>Search only titles</cake-action>",
];

const busyPrompt = "Check first whether the notes are backed up.";

export const createAnswerButtonsScenario = (
  base: VisualCaptureScenario,
  open: VisualCaptureScenario["prepare"],
): VisualCaptureScenario => ({
  name: "answer-buttons",
  description:
    "Answers an agent offers at the end of its messages, before and after a click, and waiting in the queue",
  states: ["default", "answered", "queued"],
  async seed(paths, theme) {
    await base.seed(paths, theme);
    await seedPermanentChat(paths.cakeHome, dialogue(texts), { project: paths.project });
    return openRequestInspectorFixture(paths, {
      script: (body) =>
        body.includes(busyPrompt)
          ? "hold"
          : [{ role: "assistant", content: "I’ll add the index and tell you when it is ready." }],
    });
  },
  async prepare(page, state) {
    await open(page, state);
    const answer = page.getByRole("button", { name: "Add the index", exact: true });
    await expect(answer).toBeVisible();
    if (state === "queued") {
      await page.getByRole("combobox", { name: /^Message/ }).fill(busyPrompt);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
      await answer.click();
      const queue = page.getByRole("list", { name: "Queued prompts" });
      await expect(
        queue.getByRole("button", { name: "View queued message: Add the index", exact: true }),
      ).toBeVisible();
      await expect(queue.getByRole("status")).toHaveCount(0);
      await expect(queue.getByRole("button", { name: /attachment/ })).toHaveCount(0);
    }
    if (state === "answered") {
      await answer.click();
      await expect(page.getByText(/^I’ll add the index and tell you/)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Add the index", exact: true, pressed: true }),
      ).toBeDisabled();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="chat"]').first(),
});
