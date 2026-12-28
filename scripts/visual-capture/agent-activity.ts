import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import {
  encodeCrossSessionMessage,
  formatCrossSessionReportText,
  type CrossSessionReportOutcome,
} from "../../src/contracts/conversations/cross-session-message";
import {
  asked,
  replied,
  reported,
  seedPermanentChat,
  toolCalled,
} from "../../tests/helpers/permanentChat";
import { researchOrigin } from "../../tests/fixtures/subagent-report";
import type { VisualCaptureScenario } from "./scenarios";

const states = ["default", "open", "report"] as const;

/** The same chat in the browser app, which alone has the phone layout. */
export const browserAgentActivityScenario = {
  name: "browser-agent-activity",
  description: "Agent traffic in one pill beside Needs attention, at phone size",
  states,
} as const;

const sessionReport = (
  index: number,
  title: string,
  outcome: CrossSessionReportOutcome,
  body: string,
) => {
  const sessionId = `${index}f2a91c0-0000-4000-8000-000000000101`;
  return asked(
    encodeCrossSessionMessage(formatCrossSessionReportText(sessionId, outcome, body), {
      version: 1,
      messageId: `10000000-0000-4000-8000-00000000000${index}`,
      threadId: `20000000-0000-4000-8000-00000000000${index}`,
      replyToMessageId: `30000000-0000-4000-8000-00000000000${index}`,
      sequence: 1,
      expectsResponse: false,
      sender: { sessionId, title, kind: "project-session" },
    }),
    index * 10,
  );
};

const subagentReport = (timestamp: number, task: string, body: string) =>
  reported(`Background subagent complete: ${task}\n\n${body}`, timestamp, {
    ...researchOrigin,
    task,
  });

const attachmentsTodo = "00000000-0000-4000-8000-000000000041";
const timingTodo = {
  id: "00000000-0000-4000-8000-000000000042",
  title: "Slow startup",
  description: "Startup waits for the font. Loading it later saves two seconds.",
  status: "",
  state: "open",
  needsAttention: true,
  attentionReason: "Read why startup is slow",
  revision: 0,
  associations: [],
};

/**
 * The user asked why startup is slow, then went on to duplicate attachments. The timing result
 * waits in Needs attention. The attachments result is in the chat, because it was under discussion.
 */
export function createAgentActivityScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "agent-activity",
    description:
      "A result on the discussed to-do in the chat, another one in Needs attention, and all agent traffic in one pill",
    states,
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      const file = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(file, "utf8"));
      application.data.cakeChatTodos = {
        selectedId: null,
        sequence: 0,
        deliveryToken: null,
        pending: [],
        items: [
          {
            ...timingTodo,
            id: attachmentsTodo,
            title: "Duplicate attachments",
            description: "The upload key misses the file size.",
            needsAttention: false,
            attentionReason: undefined,
          },
          timingTodo,
        ],
      };
      await writeFile(file, JSON.stringify(application));
      await seedPermanentChat(
        paths.cakeHome,
        [
          asked("Find out why startup is slow. Tell me what you find.", 1, {
            todoId: timingTodo.id,
          }),
          replied("I started an investigation.", 2),
          asked("Why are attachments duplicated?", 3, { todoId: attachmentsTodo }),
          replied("I don't know yet. A session compares the upload keys.", 4),
          subagentReport(
            5,
            "Find what startup waits for",
            "Startup waits for the font.\n\n- `loadFonts` blocks the first paint for two seconds.\n- The [startup trace](https://example.com/trace) shows the order.",
          ),
          replied(
            "Startup waits for the font. I put the finding in Needs attention under Slow startup.",
            6,
          ),
          sessionReport(1, "Compare the upload keys", "completed", "The key misses the file size."),
          ...toolCalled(
            "show-1",
            "cake",
            { command: "messages.show-result", input: { todoId: attachmentsTodo } },
            "shown: true",
            12,
            { details: { command: "messages.show-result", result: { shown: true } } },
          ),
          replied(
            "Two files with the same name get the same upload key, because the key misses the file size. Adding the size fixes it.",
            13,
          ),
          sessionReport(
            2,
            "Add the size to the upload key",
            "blocked",
            "Old uploads have no size. Should I read it from the file?",
          ),
          replied("I told the session to read the size from the file.", 21),
        ],
        { home: paths.home },
      );
      return close;
    },
    async prepare(page, state) {
      const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await expect(composer).toBeVisible({ timeout: 20_000 });
      const transcript = page.locator(".transcript");
      await expect(transcript.getByText(/^Two files with the same name/)).toBeVisible({
        timeout: 20_000,
      });
      await expect(transcript.locator('[data-slot="session-message"]')).toHaveCount(0);
      await expect(
        transcript.getByText(/Startup waits for the font|I told the session/),
      ).toHaveCount(0);
      await expect(transcript.getByRole("button", { name: /Work log/ })).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Open attention: Slow startup" }),
      ).toBeVisible();
      const pill = page.getByRole("button", { name: /^Agent activity/ });
      await expect(pill).toBeVisible();
      if (state !== "default") {
        await pill.click();
        const sheet = page.getByRole("region", { name: "Agent activity" });
        await expect(sheet.getByRole("listitem")).toHaveCount(5);
        if (state === "report") {
          const report = sheet.getByRole("button", {
            name: "Find what startup waits for",
          });
          await report.click();
          const link = sheet.getByRole("link", { name: "startup trace" });
          await link.scrollIntoViewIfNeeded();
          await expect(link).toBeVisible();
        }
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator("body"),
  };
}
