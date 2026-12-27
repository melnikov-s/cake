import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat.ts";
import { store } from "../../tests/fixtures/window-state.ts";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos.ts";
import { openRequestInspectorFixture } from "./request-inspector-fixture.ts";
import type { VisualCaptureScenario } from "./scenarios";

const todoId = "00000000-0000-4000-8000-000000000011";
const sections = [
  ["Which release should the notes cover?", "Only 2.4. The older fixes are already published."],
  ["Why is startup slow?", "The session list loads twice. A session is fixing that now."],
  ["When should we publish the notes?", "With the next release, after the startup fix lands."],
  ["What should the tooltip say?", "Use the same wording as the button."],
] as const;

/** The chat as it opens after the user was away: only its first section was seen before. */
export function createScrollNavigatorStatesScenario(
  base: VisualCaptureScenario,
  openProjectChat: (page: Page) => Promise<void>,
): VisualCaptureScenario {
  return {
    name: "scroll-navigator-states",
    description: "Scroll Navigator marks: seen, a running session, unseen and the current section",
    states: ["default"],
    async seed(paths, theme) {
      await base.seed(paths, theme);
      const { chatId, ids } = await seedPermanentChat(
        paths.cakeHome,
        dialogue(
          sections.flatMap(([question, answer]) => [
            question,
            [answer, ...Array.from({ length: 14 }, (_, i) => `Point ${i + 1}. ${answer}`)].join(
              "\n\n",
            ),
          ]),
          [
            { topic: "Release notes scope" },
            todoId,
            { topic: "Release note timing" },
            { topic: "Workspace tooltip" },
          ],
        ),
        { project: paths.project },
      );
      const file = join(paths.userData, "window-state.json");
      const saved = JSON.parse(await readFile(file, "utf8"));
      saved.data.children.cakeChatCollectionStore = store(
        {},
        {
          registry: store(
            { targets: [chatId] },
            {
              sessions: [
                {
                  key: chatId,
                  ...store(
                    {},
                    { projectChatScrollNavigator: store({ known: ids.slice(0, 2), unseen: [] }) },
                  ),
                },
              ],
            },
          ),
        },
      );
      await writeFile(file, JSON.stringify(saved));
      const close = await openRequestInspectorFixture(paths, { script: () => "hold" });
      const applicationFile = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(applicationFile, "utf8"));
      application.data.projects[0].todos = {
        ...emptyProjectTodos(),
        items: [
          {
            id: todoId,
            title: "Fix the slow startup",
            description: "",
            status: "",
            state: "open",
            revision: 0,
            associations: [
              { kind: "session", sessionId: "visual-assistant-markdown-code", title: "Startup" },
            ],
          },
        ],
      };
      await writeFile(applicationFile, JSON.stringify(application));
      return close;
    },
    async prepare(page) {
      await base.prepare(page, "default");
      await page.getByRole("button", { name: "Model configuration", exact: true }).click();
      const changeModel = page.getByRole("button", { name: "Change model", exact: true });
      const search = page.getByLabel("Search presets and models");
      await expect(changeModel.or(search)).toBeVisible();
      if (await changeModel.isVisible()) await changeModel.click();
      await search.fill("Inspection fixture");
      await page
        .getByRole("button", { name: /Inspection fixture/ })
        .first()
        .click();
      await page
        .getByRole("combobox", { name: "Message", exact: true })
        .fill("Fix the slow startup.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText("Working…", { exact: true }).first()).toBeVisible();
      await openProjectChat(page);
      const marks = page
        .getByRole("navigation", { name: "Scroll Navigator" })
        .last()
        .locator("[data-scroll-navigator-mark]");
      await expect(marks).toHaveCount(4);
      for (const [index, state] of [
        "Seen",
        "Working. New messages",
        "New messages",
        "Seen",
      ].entries())
        await expect(marks.nth(index)).toHaveAccessibleDescription(state);
      await expect(marks.last()).toHaveAttribute("aria-current", "location");
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator('[data-slot="chat"]').last(),
  };
}
