import { expect, type Page } from "@playwright/test";
import { openRequestInspectorFixture } from "./request-inspector-fixture.ts";
import type { VisualCaptureScenario } from "./scenarios";

const link = {
  user: "Can the cloud marker above the composer be a link? I want to open that session’s web page and share it with colleagues.",
  title: "Link cloud sessions to their web page",
  reply: "Yes. The marker keeps its look and opens the page. I’m tracking it as a to-do.",
};
const memory = {
  user: "Okay, couple of questions about how we’re doing our memory stuff. Like, how are we determining, and at what point are we determining, what belongs to what topic?",
  title: "How messages get topics",
  preface: "I’ll look up our earlier discussion of this first.",
  reply:
    "After you send the message, but before you see the reply. The model answering you picks the topic as the first thing it writes.",
};
const followUp = {
  user: "No, I mean we only care about topics that are still open, right?",
  reply: "Right. A closed topic stays searchable, but it takes no new messages.",
};

/** The reported conversation: a tracked subject, then a new one whose reply left out its label. */
export function createTopicHeadingsScenario(
  seed: VisualCaptureScenario["seed"],
  openProjectChat: (page: Page) => Promise<void>,
): VisualCaptureScenario {
  let hold = false;
  return {
    name: "topic-headings",
    description: "Project Chat topic headings after a reply that left out its topic label",
    states: ["default", "navigator", "replying", "closed"],
    async seed(paths, theme) {
      await seed(paths, theme);
      hold = false;
      return openRequestInspectorFixture(paths, {
        script(body) {
          const say = (content: string) => ({ role: "assistant", content });
          const call = (id: string, name: string, args: object) => ({
            tool_calls: [
              {
                index: 0,
                id,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
          // The small naming call has no turn marker of its own.
          const turnId = [...body.matchAll(/<cake-turn id=\\"([0-9a-f-]+)\\"\/>/g)].at(-1)?.[1];
          if (!turnId)
            return body.includes("subject of this chat message") ||
              body.includes("which subject this chat message")
              ? [say(JSON.stringify({ subjectId: null, title: memory.title }))]
              : undefined;
          const label = (fields: object = {}) =>
            `<cake-todo>${JSON.stringify({ turnId, todoId: null, ...fields })}</cake-todo>`;
          if (body.includes(followUp.user)) return [say(label() + followUp.reply)];
          if (body.includes(memory.user)) {
            if (hold) return "hold";
            return body.includes("look-up-topics")
              ? [say(memory.reply)]
              : [
                  say(memory.preface),
                  call("look-up-topics", "topics_search", { query: "topic memory" }),
                ];
          }
          return body.includes("track-link")
            ? [say(link.reply)]
            : [
                say(label({ newTopic: true, topicTitle: link.title })),
                call("track-link", "cake", {
                  command: "todos.promote-topic",
                  input: { turnId, target: { title: link.title } },
                }),
              ];
        },
      });
    },
    async prepare(page, state) {
      await openProjectChat(page);
      const composer = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
      const send = async (text: string) => {
        await composer.fill(text);
        await page.getByRole("button", { name: "Send", exact: true }).click();
      };
      const idle = () =>
        expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await send(link.user);
      await expect(page.getByText(link.reply, { exact: true })).toBeVisible();
      await idle();
      hold = state === "replying";
      await send(memory.user);
      if (state === "replying") {
        await expect(page.getByText("Working…", { exact: true })).toBeVisible();
      } else {
        await expect(page.getByText(memory.reply, { exact: true })).toBeVisible();
        await idle();
        await send(followUp.user);
        await expect(page.getByText(followUp.reply, { exact: true })).toBeVisible();
        await idle();
      }
      const chat = page.locator('[data-slot="chat"]').last();
      const navigator = page.getByRole("navigation", { name: "Scroll Navigator" }).last();
      await expect(navigator.getByRole("button")).toHaveCount(2);
      if (state === "closed") {
        const close = `Close topic: ${memory.title}`;
        await chat.getByRole("button", { name: close, exact: true }).click();
        await expect(chat.getByText("Closed", { exact: true })).toBeVisible();
      }
      if (state === "navigator" || state === "replying")
        await navigator.getByRole("button").last().hover();
      else await page.mouse.move(1, 1);
      // Naming runs after the reply, so let its heading settle.
      await page.waitForTimeout(1_500);
      await page.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (page) => page.locator('[data-slot="chat"]').last(),
  };
}
