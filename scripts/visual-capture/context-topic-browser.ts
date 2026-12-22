import { expect, type Page } from "@playwright/test";
import { openRequestInspectorFixture } from "./request-inspector-fixture.ts";
import type { VisualCaptureScenario } from "./scenarios";

const selected = "Staged database cutover";
const dialogue = [
  {
    title: "Legacy cache retirement",
    user: "Can we turn off the legacy read cache after the June release?",
    reply: "Yes. Remove the flag only after a full week with no reads on the fallback path.",
  },
  {
    title: "Webhook signature rollout",
    user: "For webhook signatures, how should we handle customers with older clients?",
    reply:
      "Accept both header versions during the migration. Give integrators 30 days to switch before requiring the new header.",
  },
  {
    title: "Audit log retention",
    user: "Let’s decide how long to keep the raw audit events before export.",
    reply:
      "Keep 90 days online. Archive monthly partitions to cold storage and record the export receipt before expiring any partition.",
  },
  {
    title: "Build pipeline alerts",
    user: "Which build failures should page the on-call engineer?",
    reply:
      "Page only if the main-branch release is blocked. Post flaky pull-request failures in the build channel.",
  },
  {
    title: selected,
    user: "Walk me through the database cutover. We need a clear point to stop if the new replica falls behind.",
    reply:
      "Start with one read-only region and compare replica lag against the production primary. Pause if lag exceeds 20 seconds for two consecutive checks. Keep the old connection string available until the rollback window closes.",
  },
  {
    user: "The team in Dublin won’t be on call Friday. Can we move the first traffic shift to Monday?",
    reply:
      "Yes. Shift 5% of reads on Monday at 09:30 UTC. Keep writes on the primary until the team checks the failed-write and replica-lag dashboards together.",
  },
  {
    user: "Record the final rollback trigger so we don’t rely on the calendar during the rollout.",
    reply:
      "Rollback if replica lag stays over 20 seconds across two 30-second checks, or immediately if the write-error rate rises above 0.5%. The on-call lead owns the decision.",
  },
];

export function createContextTopicBrowserScenario(
  seed: VisualCaptureScenario["seed"],
  openProjectChat: (page: Page) => Promise<void>,
): VisualCaptureScenario {
  return {
    name: "context-topic-browser",
    description: "Project Chat Context inspector: available memories and their original dialogue",
    states: ["default", "opened", "resolved"],
    async seed(paths, theme) {
      await seed(paths, theme);
      let retiredId: string | undefined;
      let resolved = false;
      return openRequestInspectorFixture(paths, {
        script(body) {
          retiredId ??= body.match(
            /\\"id\\":\\"(topic-\d+)\\",\\"title\\":\\"Legacy cache retirement\\"/,
          )?.[1];
          const turnId = [...body.matchAll(/<cake-turn id=\\"([0-9a-f-]+)\\"\/>/g)].at(-1)?.[1];
          const turn = dialogue.findLast(({ user }) => body.includes(user));
          if (!turnId || !turn) return undefined;
          if (retiredId && !resolved && turn.title === "Build pipeline alerts") {
            resolved = true;
            return [
              {
                tool_calls: [
                  {
                    index: 0,
                    id: "retire-legacy-topic",
                    type: "function",
                    function: {
                      name: "topic_set_state",
                      arguments: JSON.stringify({ topicId: retiredId, state: "resolved" }),
                    },
                  },
                ],
              },
            ];
          }
          const prefix = {
            turnId,
            todoId: null,
            ...(turn.title ? { newTopic: true, topicTitle: turn.title } : {}),
          };
          return [
            {
              role: "assistant",
              content: `<cake-todo>${JSON.stringify(prefix)}</cake-todo>${turn.reply}`,
            },
          ];
        },
      });
    },
    async prepare(page, state) {
      await openProjectChat(page);
      const composer = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
      for (const turn of dialogue) {
        await composer.fill(turn.user);
        await page.getByRole("button", { name: "Send", exact: true }).click();
        await expect(page.getByText(turn.reply, { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      }
      await page.getByRole("button", { name: "Browse context", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Context", exact: true });
      const topic = dialog.getByRole("button", { name: `${selected} Current`, exact: true });
      await expect(topic).toBeVisible();
      if (state === "opened") {
        await topic.click();
        const history = dialog.getByRole("region", { name: "Topic history" });
        await expect(
          history.getByRole("heading", { name: "Project Chat", exact: true }),
        ).toBeVisible();
        await expect(history).toContainText("Pause if lag exceeds 20 seconds");
      } else if (state === "resolved") {
        await dialog.getByRole("button", { name: "Resolved", exact: true }).click();
        await expect(
          dialog.getByRole("button", { name: "Legacy cache retirement", exact: true }),
        ).toBeVisible();
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator('[data-slot="context-inspector"]'),
  };
}
