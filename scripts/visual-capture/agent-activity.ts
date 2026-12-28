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
  description: "Routine agent traffic in one pill above the message box, at phone size",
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

/** A restored chat: two answers to the user, one blocked session and everything else routine. */
export function createAgentActivityScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "agent-activity",
    description:
      "Reports, session results and quiet recaps in one pill above the message box, with a blocked session left in the chat",
    states,
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      await seedPermanentChat(
        paths.cakeHome,
        [
          asked("Speed up the checkout page. Start with the price lookup.", 1),
          replied(
            "I started two sessions: one batches the price lookup, the other checks every caller. I'll tell you when the page is faster.",
            2,
          ),
          subagentReport(
            3,
            "Find every caller of the price lookup",
            "Six files call it, all of them in the basket.\n\n- `loadPrices` runs once per row.\n- The [checkout notes](https://example.com/checkout) describe the batch endpoint.",
          ),
          ...toolCalled("quiet-1", "cake", { command: "messages.quiet" }, "quiet: true", 4, {
            details: { command: "messages.quiet", result: { quiet: true } },
          }),
          replied(
            "The caller audit is done. The batching session has the list and is still working.",
            5,
          ),
          sessionReport(
            1,
            "Batch the price lookup",
            "completed",
            "All six callers use the batch endpoint. The tests pass.",
          ),
          ...toolCalled("quiet-2", "cake", { command: "messages.quiet" }, "quiet: true", 12, {
            details: { command: "messages.quiet", result: { quiet: true } },
          }),
          replied("Batching is finished. I asked for a review before it lands.", 13),
          sessionReport(
            2,
            "Keep old prices visible",
            "blocked",
            "Old prices can stay for one second or until the new ones arrive. Which one should it be?",
          ),
          replied(
            "The checkout page now loads prices in one request. One decision is left: should old prices stay for one second, or until the new ones arrive?",
            21,
          ),
          sessionReport(
            3,
            "Review the batched lookup",
            "completed",
            "No findings. The change is ready.",
          ),
        ],
        { home: paths.home },
      );
      return close;
    },
    async prepare(page, state) {
      const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await expect(composer).toBeVisible({ timeout: 20_000 });
      const transcript = page.locator(".transcript");
      await expect(transcript.getByText(/^The checkout page now loads prices/)).toBeVisible({
        timeout: 20_000,
      });
      // Only the blocked session is a card in the chat.
      await expect(transcript.locator('[data-slot="session-message"]')).toHaveCount(1);
      await expect(
        transcript.getByText(/The caller audit is done|Batching is finished/),
      ).toHaveCount(0);
      await expect(transcript.getByRole("button", { name: /Work log/ })).toHaveCount(0);
      const pill = page.getByRole("button", { name: /^Agent activity: Review the batched lookup/ });
      await expect(pill).toBeVisible();
      if (state !== "default") {
        await pill.click();
        const sheet = page.getByRole("region", { name: "Agent activity" });
        await expect(sheet.getByRole("listitem")).toHaveCount(5);
        if (state === "report") {
          const report = sheet.getByRole("button", {
            name: "Find every caller of the price lookup",
          });
          await report.click();
          const link = sheet.getByRole("link", { name: "checkout notes" });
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
