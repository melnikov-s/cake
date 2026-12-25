/** @vitest-environment jsdom */
import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Attachment, UiPart } from "../../../src/contracts/conversations/session-contract";
import { renderConversationSession } from "./conversation-session-workflow-fixture";

afterEach(cleanup);

const row = (id: string, role: "user" | "assistant", text: string, turnId?: string): UiPart => ({
  kind: "text",
  id,
  entryId: id,
  role,
  text,
  status: "complete",
  ...(turnId === undefined ? null : { turnId }),
});
const work = (id: string): UiPart => ({
  kind: "tool",
  id,
  name: "bash",
  input: "ls",
  output: "ok",
  state: "success",
});
const comment: Attachment = {
  kind: "annotation",
  annotations: [
    {
      id: "a3000000-0000-4000-8000-000000000001",
      messageId: "answer-1",
      selectedText: "15 come with Claude Code",
      startOffset: 0,
      endOffset: 24,
      contextBefore: "",
      contextAfter: "",
      comment: "can we disable these?",
    },
  ],
};
const file: Attachment = { kind: "file", name: "report.pdf", path: "/project/report.pdf" };
const notCompacted = [row("ask-0", "user", "How many skills?"), row("answer-1", "assistant", "15")];

/** Sends like the composer does, and returns the ID that admission adopted. */
function chat(prompt?: (input: { clientId?: string }) => Promise<TurnId>) {
  const sent: string[] = [];
  const fixture = renderConversationSession(
    "project-chat",
    {
      sessionChats: {
        prompt: vi.fn(async (input: { clientId?: string }) => {
          sent.push(input.clientId!);
          return prompt ? prompt(input) : TurnId.make(input.clientId!);
        }),
      },
    },
    notCompacted,
  );
  fixture.publish({ streaming: false });
  const send = async (text: string, attachments: Attachment[] = []) => {
    await act(async () => {
      await fixture.composer.deliveryStore.send(text, attachments, "prompt", true, false);
    });
    return sent.at(-1)!;
  };
  const settle = (turnId: string) =>
    fixture.event({
      _tag: "TurnSettled",
      sessionId: fixture.sessionId,
      turnId: TurnId.make(turnId),
      outcome: "complete",
    });
  const order = () =>
    fixture.composer.parts.map((part) =>
      part.id.startsWith("optimistic-user-") ? "sent" : part.id,
    );
  return {
    ...fixture,
    send,
    settle,
    order,
    pending: () => fixture.composer.deliveryStore.optimisticUserMessages.pending.length,
    [Symbol.dispose]: () => fixture[Symbol.dispose](),
  };
}
const transcript = () => within(screen.getByLabelText("Conversation"));

describe.each([
  ["comment-only", comment],
  ["file-only", file],
] as const)("a %s message the integration never shows", (_name, attachment) => {
  it("stays in place through a compaction and leaves when its turn settles", async () => {
    using session = chat();
    const turnId = await session.send("", [attachment]);
    session.publish({ parts: [...notCompacted, work("tool-1")], streaming: true });
    expect(session.order().slice(0, 3)).toEqual(["ask-0", "answer-1", "sent"]);
    // A new session replaces the loaded rows, and the older one is paged out.
    session.publish({ parts: [notCompacted[1]!, work("tool-1"), work("tool-2")] });
    expect(session.order().slice(0, 2)).toEqual(["answer-1", "sent"]);
    expect(session.order().slice(-2)).toEqual(["tool-1", "tool-2"]);

    session.settle(turnId);
    expect(session.pending()).toBe(0);
    expect(transcript().queryByText("You · sending")).toBeNull();
    session.publish({ parts: [row("later", "user", "Next", crypto.randomUUID())] });
    expect(session.order()).toEqual(["later"]);
  });
});

it("tells a repeated message from the earlier one when a compaction drops the earlier row", async () => {
  using session = chat();
  const first = await session.send("yes");
  session.publish({ parts: [...notCompacted, row("yes-1", "user", "yes", first)] });
  session.settle(first);
  expect(session.pending()).toBe(0);

  const second = await session.send("yes");
  // The earlier row is not this message.
  session.publish({});
  expect(session.pending()).toBe(1);
  session.publish({ parts: [row("answer-1", "assistant", "15")] });
  expect(session.order()).toEqual(["answer-1", "sent"]);
  session.publish({
    parts: [row("answer-1", "assistant", "15"), row("yes-2", "user", "yes", second)],
  });
  expect(session.order()).toEqual(["answer-1", "yes-2"]);
  expect(session.pending()).toBe(0);
});

it("does not take another message's row with the same words for a sent message", async () => {
  using session = chat();
  await session.send("yes");
  session.publish({ parts: [...notCompacted, row("other", "user", "yes", crypto.randomUUID())] });
  expect(session.pending()).toBe(1);
});

it("matches each of two repeated messages from an integration that does not report turn IDs", async () => {
  using session = chat();
  await session.send("yes");
  await session.send("yes");
  session.publish({ parts: [...notCompacted, row("yes-1", "user", "yes")] });
  expect(session.pending()).toBe(1);
  session.publish({ parts: [row("yes-1", "user", "yes")] });
  expect(session.order()).toEqual(["yes-1", "sent"]);
  session.publish({ parts: [row("yes-1", "user", "yes"), row("yes-2", "user", "yes")] });
  expect(session.order()).toEqual(["yes-1", "yes-2"]);
  expect(session.pending()).toBe(0);
});

it("shows a message sent just before a compaction once, and always", async () => {
  using session = chat();
  const turnId = await session.send("Go on");
  const count = () => transcript().getAllByText("Go on", { exact: true }).length;
  expect(count()).toBe(1);
  session.publish({ parts: [notCompacted[1]!] });
  expect(count()).toBe(1);
  session.publish({ parts: [notCompacted[1]!, row("saved", "user", "Go on", turnId)] });
  expect(count()).toBe(1);
  expect(session.order()).toEqual(["answer-1", "saved"]);
});

it("returns a comment-only message to the composer when it cannot be sent", async () => {
  using session = chat(() => Promise.reject(new Error("The integration is offline")));
  await session.send("", [comment]);
  expect(session.pending()).toBe(0);
  expect(session.order()).toEqual(["ask-0", "answer-1"]);
  expect(session.composer.draftStore.submissionAttachments).toMatchObject([
    { kind: "annotation", annotations: [{ comment: "can we disable these?" }] },
  ]);
});
