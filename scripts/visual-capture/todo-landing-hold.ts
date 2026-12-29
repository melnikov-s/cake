import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import type { VisualCaptureScenario } from "./scenarios";

const sessionId = "visual-todo-waiting";
const label = "On hold: Waiting for the full check of main";

/** Finished work of a real backend, whose merge Project Chat holds. */
export function createTodoLandingHoldScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "todo-landing-hold",
    description: "A to-do whose finished session waits for Project Chat to release its merge",
    states: ["default"],
    async seed(paths, theme) {
      await base.seed(paths, theme);
      const recovery = join(
        paths.cakeHome,
        "state",
        "recovery-intents",
        `${createHash("sha256").update(sessionId).digest("hex")}.json`,
      );
      const intent = JSON.parse(await readFile(recovery, "utf8"));
      delete intent.data.issue;
      intent.data.state = "complete";
      await writeFile(recovery, JSON.stringify(intent));
      await writeFile(
        join(paths.cakeHome, "state", "session-families.json"),
        JSON.stringify({
          version: 12,
          data: {
            families: [],
            turns: [],
            spawnedSessions: [
              {
                sessionId,
                title: "Navigation session",
                projectPath: paths.project,
                workingDirectory: paths.project,
                requester: {
                  kind: "cake-chat",
                  sessionId: projectChatSessionId(paths.project),
                  title: "Project Chat",
                },
                landingHold: { reason: "Waiting for the full check of main" },
                reportDelivered: true,
                handoffSettled: true,
              },
            ],
          },
        }),
      );
    },
    async prepare(page) {
      await base.prepare(page, "open");
      const row = page.locator('[data-todo-id="00000000-0000-4000-8000-000000000012"]');
      await expect(row.getByText(label, { exact: true })).toBeVisible();
      await row.getByRole("button", { name: /^Show 1 link for / }).click();
      await expect(row.getByLabel("Merge status for Navigation session")).toHaveText(label);
      await page.mouse.move(1, 1);
    },
    region: (page) => page.getByRole("complementary", { name: "Workspace", exact: true }),
  };
}
