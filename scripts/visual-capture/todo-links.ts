import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat";
import type { VisualCaptureScenario } from "./scenarios";

const todo = (last: string) => `cake://todo/00000000-0000-4000-8000-0000000000${last}`;

const reply = [
  `The fix waits for your review in [Startup investigation](${todo("11")}). We already settled [the next milestone](${todo("13")}).`,
  `I also made [Shorten the release notes](${todo("14")}). Nobody has worked on [the new to-do](${todo("14")}) yet.`,
  "An unknown kind of Cake link, such as [the release checklist](cake://task/release-checklist), is plain text.",
  `[A deleted to-do](${todo("99")}) and [an unsafe link](javascript:alert%281%29) are different cases.`,
].join("\n\n");

export const createTodoLinksScenario = (todos: VisualCaptureScenario): VisualCaptureScenario => ({
  name: "todo-links",
  description:
    "To-do links in a Project Chat reply, with and without messages to open, beside links that open nothing",
  states: ["default", "open", "done", "missing"],
  async seed(paths, theme) {
    await todos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    for (const project of saved.data.projects)
      project.todos.items.push({
        id: "00000000-0000-4000-8000-000000000014",
        title: "Shorten the release notes",
        description: "",
        status: "",
        state: "open",
        revision: 0,
        associations: [],
      });
    await writeFile(file, JSON.stringify(saved));
    await seedPermanentChat(paths.cakeHome, dialogue(["What is left to do?", reply]), {
      project: paths.project,
    });
  },
  async prepare(page, state) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    // A pointer left on the rail opens it over the reply.
    await page.mouse.move(900, 400);
    await expect(page.getByRole("link", { name: "Startup investigation" })).toBeVisible();
    await expect(page.locator('[data-slot="todo-reference"]:not([href])')).toHaveCount(2);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "open")
      await page.getByRole("link", { name: "Startup investigation", exact: true }).click();
    if (state === "done")
      await page.getByRole("link", { name: "the next milestone", exact: true }).click();
    if (state === "missing")
      await page.getByRole("link", { name: "A deleted to-do", exact: true }).click();
    if (state === "open" || state === "done")
      await expect(page.getByRole("button", { name: "All messages", exact: true })).toBeVisible();
    if (state === "missing")
      await expect(page.getByText("This to-do no longer exists.", { exact: true })).toBeVisible();
    await page.mouse.move(1, 1);
  },
  // Opening a to-do replaces the reply with that to-do's own messages.
  region: (page, state) =>
    state === "open" || state === "done"
      ? page.locator("body")
      : page
          .locator('[data-slot="message-content"]')
          .filter({ has: page.getByRole("link", { name: "Startup investigation" }) }),
});
