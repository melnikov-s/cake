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
    "After you send the message, but before you see the reply. The model answering you picks the topic before it does anything else.",
};
const followUp = {
  user: "No, I mean we only care about topics that are still open, right?",
  reply: "Right. A closed topic stays searchable, but it takes no new messages.",
};

/** The reported conversation: a tracked subject, then a new one with a follow-up. */
export function createTopicHeadingsScenario(
  seed: VisualCaptureScenario["seed"],
  openProjectChat: (page: Page) => Promise<void>,
): VisualCaptureScenario {
  let hold = false;
  return {
    name: "topic-headings",
    description: "Project Chat headings of a to-do, a topic and its follow-up",
    states: ["default", "navigator", "replying"],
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
          const setSubject = (id: string, input: object) => [
            call(id, "cake", { command: "memory.set-subject", input }),
          ];
          if (body.includes(followUp.user)) return [say(followUp.reply)];
          if (body.includes(memory.user)) {
            if (!body.includes("call-topic-1"))
              return setSubject("call-topic-1", { newTopic: memory.title });
            if (hold) return "hold";
            return body.includes("look-up-topics")
              ? [say(memory.reply)]
              : [
                  say(memory.preface),
                  call("look-up-topics", "cake", {
                    command: "memory.search",
                    input: { query: "topic memory" },
                  }),
                ];
          }
          if (!body.includes(link.user)) return undefined;
          if (body.includes("track-link")) return [say(link.reply)];
          return body.includes("call-link-1")
            ? [
                call("track-link", "cake", {
                  command: "todos.promote-topic",
                  input: { title: link.title },
                }),
              ]
            : setSubject("call-link-1", { newTopic: link.title });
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
      const navigator = page.getByRole("navigation", { name: "Scroll Navigator" }).last();
      await expect(navigator.getByRole("button")).toHaveCount(2);
      if (state === "navigator" || state === "replying")
        await navigator.getByRole("button").last().hover();
      else await page.mouse.move(1, 1);
      await page.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (page) => page.locator('[data-slot="chat"]').last(),
  };
}
