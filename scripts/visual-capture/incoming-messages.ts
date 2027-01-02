import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation.ts";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { openRequestInspectorFixture } from "./request-inspector-fixture";
import type { VisualCaptureScenario } from "./scenarios";
import { expectOneCenterLine } from "./todo-recommendation.ts";

const timestamp = new Date(0).toISOString();
const sessionId = (index: number) => `${index + 3}f2a91c${index}-0000-4000-8000-000000000101`;
/** Sessions whose replies wait for Cake Chat. Any of them can be the one that starts its turn. */
const reporters = ["Checkout API review", "Release notes draft", "Search index audit"];
const runners = [
  "Profile the startup path",
  "Update the icon set",
  "Migrate the settings page",
  "Run only affected tests in the merge check",
  "Redesign the usage pages to fill the space",
  "Check the installer on a clean Mac",
];
const report = (title: string) =>
  `${title}: all callers of the price lookup now use the batch endpoint, the old single lookup is gone, and the tests for an empty basket, one currency and mixed currencies pass on both supported runtimes`;
const attention = "Choose how long old prices stay visible while new ones load";

/** The same chat in the browser app, which alone has the phone layout. */
export const browserIncomingMessagesScenario = {
  name: "browser-incoming-messages",
  description: "Background activity behind one pill above the message box, at phone size",
  states: ["default", "attention", "list"],
} as const;

/** Real queued replies of launched sessions, held behind a turn that never ends. */
export function createIncomingMessagesScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "incoming-messages",
    description:
      "Background activity behind one pill above the message box: messages and a schedule while nothing works, running work below a to-do that needs the user, and the open list",
    states: ["default", "attention", "list"],
    async seed(paths, theme) {
      await base.seed(paths, theme);
      const close = await openRequestInspectorFixture(paths, { holdResponse: true });
      const directory = cakeWorkspaceSessionDirectory(
        paths.project,
        join(paths.cakeHome, "pi", "sessions"),
      );
      const launched = [...reporters, ...runners].map((title, index) => ({
        title,
        sessionId: sessionId(index),
      }));
      for (const session of launched)
        await writeFile(
          join(directory, `1970-01-01T00-00-00-000Z_${session.sessionId}.jsonl`),
          `${[
            { type: "session", version: 3, id: session.sessionId, timestamp, cwd: paths.project },
            {
              type: "model_change",
              id: "model",
              parentId: null,
              timestamp,
              provider: "inspection-fixture",
              modelId: "inspection-fixture",
            },
            {
              type: "message",
              id: "user",
              parentId: "model",
              timestamp,
              message: { role: "user", content: session.title, timestamp: 0 },
            },
            {
              type: "session_info",
              id: "info",
              parentId: "user",
              timestamp,
              name: session.title,
            },
          ]
            .map((entry) => JSON.stringify(entry))
            .join("\n")}\n`,
        );
      await writeFile(
        join(paths.cakeHome, "state", "session-families.json"),
        JSON.stringify({
          version: 7,
          data: {
            families: [],
            spawnedSessions: launched.map((session, index) => ({
              sessionId: session.sessionId,
              projectPath: paths.project,
              workingDirectory: paths.project,
              requester: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat", title: "Cake Chat" },
              reportDelivered: true,
              handoffSettled: true,
              reportPolicy: "digest",
              launchedAt: new Date(index * 60_000).toISOString(),
            })),
            turns: launched.slice(0, reporters.length).map((session) => ({
              sessionId: session.sessionId,
              senderSessionId: CAKE_CHAT_SESSION_ID,
              turnId: session.sessionId,
              requestMessageId: session.sessionId,
              threadId: session.sessionId,
              resultDelivery: "reply",
              reported: false,
              outcome: "complete",
              report: { outcome: "completed", text: report(session.title) },
            })),
          },
        }),
      );
      await writeFile(
        join(paths.cakeHome, "state", "scheduled-messages.json"),
        JSON.stringify({
          version: 1,
          data: [
            {
              id: "6f0e3c43-9d0a-4f4e-8a55-0d5a3b7c2a11",
              targetSessionId: CAKE_CHAT_SESSION_ID,
              text: "Read the check results and report what failed.",
              sendAt: new Date(Date.now() + 40 * 60_000).toISOString(),
              createdAt: new Date().toISOString(),
              createdBySessionId: CAKE_CHAT_SESSION_ID,
            },
          ],
        }),
      );
      const file = join(paths.cakeHome, "state", "application.json");
      const { data } = JSON.parse(await readFile(file, "utf8"));
      const item = {
        id: "00000000-0000-4000-8000-000000000031",
        title: attention,
        description: "",
        status: "",
        state: "open",
        needsAttention: true,
        attentionReason: "The new prices can take a second to arrive.",
        revision: 0,
        associations: [],
      };
      const cakeChatTodos = {
        selectedId: null,
        sequence: 0,
        deliveryToken: null,
        pending: [],
        items: [item],
      };
      await writeFile(
        file,
        JSON.stringify({
          version: 9,
          data: { ...defaultApplicationState(), ...data, cakeChatTodos },
        }),
      );
      return close;
    },
    async prepare(page, state, application) {
      const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await expect(composer).toBeVisible({ timeout: 20_000 });
      const idle = page.getByRole("button", { name: "2 messages, 1 scheduled" });
      await expect(idle).toBeVisible({ timeout: 30_000 });
      await expect(idle.getByText("1", { exact: true })).toBeVisible();
      if (state !== "default") {
        const { width, height } = await page.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
        }));
        const resize = async (width: number, height: number) => {
          if (application)
            await application.evaluate(
              ({ BrowserWindow }, size) =>
                BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height),
              { width, height },
            );
          else await page.setViewportSize({ width, height });
          await page.waitForFunction((width) => innerWidth === width, width);
        };
        // Navigate at desktop size, whatever size is captured.
        await resize(1280, 900);
        for (const title of runners) {
          await (application ? page : await browserRail(page))
            .getByRole("button", { name: "Search sessions", exact: true })
            .first()
            .click();
          await page.keyboard.type(title);
          await page
            .getByRole("option", { name: new RegExp(title) })
            .first()
            .click();
          const input = page.getByRole("combobox", { name: "Message", exact: true });
          // The previous session's message box looks the same until this one opens.
          await expect(page.locator(".transcript").getByText(title, { exact: true })).toBeVisible({
            timeout: 20_000,
          });
          await input.fill("Continue.");
          await page.getByRole("button", { name: "Send", exact: true }).click();
          await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
        }
        await (application ? page : await browserRail(page))
          .getByRole("button", { name: "Open Cake Chat", exact: true })
          .click();
        const activity = page.getByRole("button", { name: "6 working, 2 messages, 1 scheduled" });
        await expect(activity).toBeVisible({ timeout: 20_000 });
        await resize(width, height);
        await expect(activity.getByText("6", { exact: true })).toBeVisible();
        await expect(activity.getByText("1", { exact: true })).toBeVisible();
        await expect(
          page.getByRole("button", { name: `Open attention: ${attention}` }),
        ).toBeVisible();
        await expectOneCenterLine(page);
        if (state === "list") {
          await activity.click();
          const list = page.getByRole("region", { name: "Background activity" });
          await expect(list.getByRole("button", { name: /^Open session:/ })).toHaveCount(3);
          await expect(
            list.getByRole("list", { name: "Waiting messages" }).getByRole("listitem"),
          ).toHaveCount(2);
          await expect(
            list.getByRole("list", { name: "Scheduled messages" }).getByRole("listitem"),
          ).toHaveCount(1);
          const edges = await page.locator(".workbench-composer form").evaluate((form) => {
            const box = form.getBoundingClientRect();
            const dock = form.closest('[data-slot="composer-dock"]')!;
            const sheet = dock.querySelector('[data-slot="inset-sheet"]')!.getBoundingClientRect();
            return {
              left: Math.abs(sheet.left - box.left) <= 1,
              right: Math.abs(sheet.right - box.right) <= 1,
              above: sheet.bottom <= box.top,
              inside: sheet.top >= 0,
            };
          });
          expect(edges).toEqual({ left: true, right: true, above: true, inside: true });
        }
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator("body"),
  };
}
