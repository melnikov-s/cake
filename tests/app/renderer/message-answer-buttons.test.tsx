/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { promptText } from "../../../src/services/pi/runtime/user-message-transport";
import {
  originalUserPart,
  renderConversationSession,
  type ConversationSessionProfile,
} from "./conversation-session-workflow-fixture";

afterEach(cleanup);

const question = "Is this to-do finished?";
const text = `The fix is on main. ${question} <cake-action>Close the to-do</cake-action> <cake-action>Reopen the fix</cake-action>\n\nThe release notes are unchanged.`;

function agentMessage(text: string, status: "complete" | "streaming" = "complete"): UiPart {
  return { id: "answer-text-0", entryId: "answer", kind: "text", role: "assistant", text, status };
}

function open(text: string, profile: ConversationSessionProfile = "project-chat") {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const view = renderConversationSession(profile, { sessionChats: { prompt } }, [
    originalUserPart,
    agentMessage(text),
  ]);
  view.publish({ streaming: false });
  return { ...view, prompt, [Symbol.dispose]: () => view[Symbol.dispose]() };
}

const words = (element: Element) => element.textContent!.replace(/\s+/g, " ").trim();
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;
const answers = () => screen.findByRole("group", { name: "Answers" });
const message = () =>
  document.querySelector<HTMLElement>('[data-part-id="answer-text-0"] [data-slot="message"]')!;

it.each(["project-chat", "project"] as const)(
  "sends a clicked answer once as an annotation on the question in a %s",
  async (profile) => {
    using view = open(text, profile);
    view.composer.draftStore.setText("Half a thought");
    const button = within(await answers()).getByRole("button", { name: "Close the to-do" });
    await view.user.dblClick(button);

    await waitFor(() => expect(view.prompt).toHaveBeenCalledOnce());
    const input = view.prompt.mock.calls[0]![0];
    expect(input).toMatchObject({
      text: "",
      attachments: [
        {
          kind: "annotation",
          annotations: [
            {
              messageId: "answer-text-0",
              entryId: "answer",
              selectedText: question,
              contextBefore: "The fix is on main. ",
              comment: "Close the to-do",
            },
          ],
        },
      ],
    });
    expect(view.composer.draftStore.text).toBe("Half a thought");
    const row = within(await answers());
    expect(disabled(row.getByRole("button", { name: "Close the to-do", pressed: true }))).toBe(
      true,
    );
    expect(disabled(row.getByRole("button", { name: "Reopen the fix", pressed: false }))).toBe(
      true,
    );

    // The transcript that Pi saved says the same after a reload.
    const saved = projectSessionEntries([
      {
        type: "message",
        id: "sent",
        parentId: "answer",
        timestamp: "2026-12-28T10:00:00.000Z",
        message: {
          role: "user",
          content: promptText(input.text, [...input.attachments]),
          timestamp: 3,
        },
      },
    ]);
    view.publish({ parts: [originalUserPart, agentMessage(text), ...saved] });
    within(await answers()).getByRole("button", { name: "Close the to-do", pressed: true });
    const sent = document.querySelector<HTMLElement>(
      '[data-part-id="entry-sent-text"] [data-slot="message"]',
    )!;
    within(sent).getByText(question);
    expect(words(sent.querySelector('[data-slot="message-content"]')!)).toBe("Close the to-do");
    expect(screen.queryByText("Annotations")).toBeNull();
  },
);

it("queues an answer while the agent works and marks it at once", async () => {
  using view = open(text);
  view.publish({ streaming: true });
  const button = within(await answers()).getByRole("button", { name: "Close the to-do" });
  await view.user.dblClick(button);
  within(await answers()).getByRole("button", { name: "Close the to-do", pressed: true });
  expect(view.prompt).toHaveBeenCalledOnce();
});

it("offers the answers again when sending failed", async () => {
  using view = open(text);
  view.composer.draftStore.setText("Half a thought");
  view.prompt.mockRejectedValueOnce(new Error("The agent did not start"));
  const answer = async () =>
    within(await answers()).getByRole("button", { name: "Close the to-do" });
  await view.user.click(await answer());
  await waitFor(() => expect(view.composer.error).toContain("The agent did not start"));
  await waitFor(async () => expect(disabled(await answer())).toBe(false));
  expect((await answer()).getAttribute("aria-pressed")).toBeNull();
  expect(view.composer.draftStore.text).toBe("Half a thought");
  expect(view.composer.draftStore.submissionAttachments).toEqual([]);

  await view.user.click(await answer());
  within(await answers()).getByRole("button", { name: "Close the to-do", pressed: true });
  expect(view.prompt).toHaveBeenCalledTimes(2);
});

it("puts one row after the whole message and leaves the tags out of its text", async () => {
  using _view = open(text);
  const row = await answers();
  const content = message().querySelector('[data-slot="message-content"]')!;
  expect(words(content)).toBe(`The fix is on main. ${question}The release notes are unchanged.`);
  expect(content.compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getAllByRole("group", { name: "Answers" })).toHaveLength(1);
});

it("keeps the answers through other messages and drops them after another annotation", async () => {
  using view = open(text);
  const later: UiPart = {
    id: "later",
    entryId: "later",
    kind: "text",
    role: "user",
    text: "Thanks",
    status: "complete",
  };
  view.publish({ parts: [originalUserPart, agentMessage(text), later] });
  const button = within(await answers()).getByRole("button", { name: "Close the to-do" });
  expect(disabled(button)).toBe(false);
  view.publish({
    parts: [
      originalUserPart,
      agentMessage(text),
      later,
      {
        id: "annotated",
        kind: "annotation",
        annotations: [
          {
            id: "30000000-0000-4000-8000-000000000001",
            messageId: "answer-text-0",
            entryId: "answer",
            selectedText: "The fix",
            startOffset: 0,
            endOffset: 7,
            contextBefore: "",
            contextAfter: "",
            comment: "Which one?",
          },
        ],
      },
    ],
  });
  await waitFor(() => expect(screen.queryByRole("group", { name: "Answers" })).toBeNull());
});

it.each([
  ["code", "Write `<cake-action>Close</cake-action>` after the question?"],
  ["a code block", "Is this it?\n\n```md\n<cake-action>Close</cake-action>\n```"],
  ["a quote", "The page asks:\n\n> Shall I? <cake-action>Close</cake-action>"],
])("offers nothing for a tag in %s", async (_place, quoted) => {
  using _view = open(quoted);
  await waitFor(() => expect(words(message())).toContain("Close"));
  expect(screen.queryByRole("group", { name: "Answers" })).toBeNull();
});

it("offers nothing for a tag in the user's own message", async () => {
  using view = open("Done.");
  view.publish({ parts: [{ ...originalUserPart, text }, agentMessage("Done.")] });
  await screen.findByText(/<cake-action>Close the to-do<\/cake-action>/);
  expect(screen.queryByRole("group", { name: "Answers" })).toBeNull();
});

it("never shows a tag that is still arriving", async () => {
  using view = open("The fix is on main.");
  const start = text.indexOf("<cake-action>");
  for (const end of [1, 6, 13, 20, 30, 41]) {
    view.publish({
      streaming: true,
      parts: [originalUserPart, agentMessage(text.slice(0, start + end), "streaming")],
    });
    await waitFor(() =>
      expect(words(message().querySelector('[data-slot="message-content"]')!)).toBe(
        `The fix is on main. ${question}`,
      ),
    );
    expect(screen.queryByRole("group", { name: "Answers" })).toBeNull();
  }
});
