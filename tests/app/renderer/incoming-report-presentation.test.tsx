/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  encodeCrossSessionMessage,
  type CrossSessionMessageMetadata,
} from "../../../src/contracts/conversations/cross-session-message";
import { appendMessageReferences } from "../../../src/contracts/conversations/message-reference-forwarding";
import { protectedResponseNotice } from "../../../src/contracts/conversations/reference-notification";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { passiveNoticeContext } from "../../../src/contracts/conversations/passive-notice";
import { updateBatchReminder } from "../../../src/contracts/conversations/update-batch";
import { internalInputEntryType } from "../../../src/services/pi/runtime/internal-input-projection";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { readMessageReference } from "../../../src/services/pi/runtime/message-references";
import { renderChatSurface } from "./chat-surface-workflow-fixture";
import { openAgentActivity } from "./open-agent-activity";
import { wrappedWorkerReport } from "../../fixtures/wrapped-worker-report";
import { researchOrigin } from "../../fixtures/subagent-report";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";

const title = "Side-chat shared to-dos and merge-back memory";
const sender = { sessionId: "producer", title, kind: "project-session" as const };
const metadata = {
  version: 1 as const,
  messageId: "10000000-0000-4000-8000-000000000001",
  threadId: "10000000-0000-4000-8000-000000000002",
  replyToMessageId: "10000000-0000-4000-8000-000000000002",
  sequence: 1,
  expectsResponse: false,
  sender,
};
const assistant = (text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "openai-responses",
  provider: "fixture",
  model: "fixture",
  timestamp: 3,
  stopReason: "stop",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
});
afterEach(cleanup);

it.each(["receipt", "digest"] as const)(
  "projects existing wrapped %s originals while retaining exact source and raw disclosure",
  async (delivery) => {
    const source = SessionManager.inMemory("/producer");
    const entryId = source.appendMessage(assistant(wrappedWorkerReport));
    const original = readMessageReference(source, { entryId });
    const ref = original.message.ref;
    const parent = SessionManager.inMemory("/project");
    parent.appendMessage({
      role: "user",
      timestamp: 1,
      content:
        delivery === "receipt"
          ? encodeCrossSessionMessage(appendMessageReferences(protectedResponseNotice, [ref]), {
              ...metadata,
              sender: { ...sender, sessionId: source.getSessionId() },
            })
          : formatSessionDigestReminder({
              lines: [
                {
                  reference: "producer",
                  sessionId: source.getSessionId(),
                  title,
                  summary: "An update",
                  status: "completed",
                  resultMessageRef: ref,
                },
              ],
            })!,
    });
    const inspect = vi.fn(async () => original);
    using fixture = renderChatSurface({
      parts: projectSessionEntries(parent.getEntries()),
      client: { sessionChats: { inspect } },
    });
    await openAgentActivity(fixture.user);
    const card = screen.getByRole("region", { name: "Message from another session" });
    await fixture.user.click(within(card).getByRole("button", { name: title }));
    await within(card).findByText(/Scoped validation surfaced baseline debt/);
    expect(card.textContent).not.toContain('"command"');
    expect(within(card).getByRole("link", { name: "Open source" }).getAttribute("href")).toBe(ref);
    await fixture.user.click(within(card).getByRole("button", { name: "View technical details" }));
    expect(card.querySelector('[data-slot="report-raw-original"]')?.textContent).toBe(
      wrappedWorkerReport,
    );
    expect(original.text).toBe(wrappedWorkerReport);
    expect(inspect).toHaveBeenCalledTimes(1);
    // Digest cards expose source copy in their header. Receipt toolbar visibility
    // has separate, pre-existing failing coverage in inline-message-source-workflow.
    if (delivery === "digest") {
      await fixture.user.click(within(card).getByRole("button", { name: "Copy message" }));
      expect(await navigator.clipboard.readText()).toBe(wrappedWorkerReport);
    }
  },
);

it.each(["receipt", "digest"] as const)(
  "applies the source-text threshold after lazy loading a %s",
  async (delivery) => {
    for (const length of [4_999, 5_000, 5_001]) {
      const source = SessionManager.inMemory("/producer");
      const entryId = source.appendMessage(assistant("A".repeat(length)));
      const ref = readMessageReference(source, { entryId }).message.ref;
      const parent = SessionManager.inMemory("/project");
      parent.appendMessage({
        role: "user",
        timestamp: 1,
        content:
          delivery === "receipt"
            ? encodeCrossSessionMessage(appendMessageReferences(protectedResponseNotice, [ref]), {
                ...metadata,
                sender: { ...sender, sessionId: source.getSessionId() },
              })
            : formatSessionDigestReminder({
                lines: [
                  {
                    reference: "producer",
                    sessionId: source.getSessionId(),
                    title,
                    summary: "Ready for review",
                    status: "completed",
                    kind: "ready",
                    resultMessageRef: ref,
                  },
                ],
                receiptIds: ["receipt"],
              })!,
      });
      const inspect = vi.fn(
        async (request: { entryId?: string; offset?: number; maxChars?: number }) =>
          readMessageReference(source, { ...request, maxChars: 4_999 }),
      );
      using fixture = renderChatSurface({
        parts: projectSessionEntries(parent.getEntries()),
        client: { sessionChats: { inspect } },
      });
      await openAgentActivity(fixture.user);
      const card = screen.getByRole("region", { name: "Message from another session" });
      const toggle = within(card).getByRole("button", { name: title });
      const action = { name: `View message fullscreen: ${title}` };
      expect(within(card).queryByRole("button", action)).toBeNull();
      expect(inspect).not.toHaveBeenCalled();
      await fixture.user.click(toggle);
      await within(card).findByText("A".repeat(4_999));
      expect(Boolean(within(card).queryByRole("button", action))).toBe(length > 5_000);
      if (length > 4_999) {
        await fixture.user.click(within(card).getByRole("button", { name: "Next" }));
        await within(card).findByText("A".repeat(length - 4_999));
        expect(Boolean(within(card).queryByRole("button", action))).toBe(length > 5_000);
      }
      await fixture.user.click(toggle);
      expect(Boolean(within(card).queryByRole("button", action))).toBe(length > 5_000);
    }
  },
);

it("retries a complete fullscreen original without changing a collapsed inline receipt", async () => {
  const source = SessionManager.inMemory("/producer");
  const text =
    "## Complete original\n\n" + "Detailed findings.\n\n".repeat(1400) + "Final finding.";
  const entryId = source.appendMessage(assistant(text));
  const ref = readMessageReference(source, { entryId }).message.ref;
  const parent = SessionManager.inMemory("/project");
  parent.appendMessage({
    role: "user",
    timestamp: 1,
    content: encodeCrossSessionMessage(appendMessageReferences(protectedResponseNotice, [ref]), {
      ...metadata,
      sender: { ...sender, sessionId: source.getSessionId() },
    }),
  });
  let fail = true;
  const inspect = vi.fn(
    async (request: { entryId?: string; offset?: number; maxChars?: number }) => {
      if (request.offset && fail) {
        fail = false;
        throw new Error("Source temporarily unavailable");
      }
      return readMessageReference(source, request);
    },
  );
  const parts = projectSessionEntries(parent.getEntries());
  using fixture = renderChatSurface({
    parts,
    client: {
      sessionChats: { inspect },
      electron: { setFullscreenSurfaceOpen: async () => undefined },
    },
  });
  await openAgentActivity(fixture.user);
  const card = screen.getByRole("region", { name: "Message from another session" });
  const toggle = within(card).getByRole("button", { name: title });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(inspect).not.toHaveBeenCalled();
  // Exact references stay lazy; read the length before offering text fullscreen.
  expect(
    within(card).queryByRole("button", { name: `View message fullscreen: ${title}` }),
  ).toBeNull();
  await fixture.user.click(toggle);
  await within(card).findByRole("heading", { name: "Complete original" });
  await fixture.user.click(toggle);
  await fixture.user.click(
    within(card).getByRole("button", { name: `View message fullscreen: ${title}` }),
  );
  const fullscreen = await screen.findByRole("dialog", { name: title });
  expect((await within(fullscreen).findByRole("alert")).textContent).toContain(
    "Source temporarily unavailable",
  );
  await fixture.user.click(within(fullscreen).getByRole("button", { name: "Retry source" }));
  expect(
    await within(fullscreen).findByRole("heading", { name: "Complete original" }),
  ).toBeTruthy();
  expect(within(fullscreen).getByText("Final finding.")).toBeTruthy();
  expect(within(card).getByRole("link", { name: "Open source" }).getAttribute("href")).toBe(ref);
  await fixture.user.click(within(fullscreen).getByRole("button", { name: "Copy message" }));
  expect(await within(fullscreen).findByRole("button", { name: "Copied message" })).toBeTruthy();
  expect(await navigator.clipboard.readText()).toBe(text);
  await fixture.user.click(
    within(fullscreen).getByRole("button", { name: `Exit fullscreen ${title}` }),
  );
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(card.querySelector('[data-slot="message-source"]')).toBeNull();
  expect(projectSessionEntries(parent.getEntries())).toEqual(parts);
});

it.each(["receipt", "reply", "request", "digest", "UserWithReminders", "UpdateBatch"] as const)(
  "keeps one attributed incoming original through recap streaming and reload (%s)",
  async (delivery) => {
    const source = SessionManager.inMemory("/producer");
    const entryId = source.appendMessage(
      assistant("## Original findings\n\n**Keep Markdown**\n\n```ts\nconst original = true;\n```"),
    );
    const original = readMessageReference(source, { entryId });
    const ref = original.message.ref;
    const parent = SessionManager.inMemory("/project");
    const { replyToMessageId, ...requestMetadata } = metadata;
    const deliveryMetadata: CrossSessionMessageMetadata = {
      ...requestMetadata,
      sender: { ...sender, sessionId: source.getSessionId() },
      ...(delivery === "request"
        ? { expectsResponse: true, resultDelivery: "reply" as const }
        : { replyToMessageId }),
    };
    const body = appendMessageReferences(
      delivery === "receipt" ? protectedResponseNotice : "The plan is ready.",
      [ref],
    );
    if (delivery === "digest") {
      parent.appendMessage({
        role: "user",
        timestamp: 1,
        content: formatSessionDigestReminder({
          lines: [
            {
              reference: "worker",
              sessionId: "producer",
              title,
              status: "completed",
              summary: "Ready",
              resultMessageRef: ref,
            },
          ],
        })!,
      });
    } else if (delivery === "UserWithReminders" || delivery === "UpdateBatch") {
      const notices = [{ id: metadata.messageId, text: body, crossSession: deliveryMetadata }];
      const text = delivery === "UserWithReminders" ? "My next question" : updateBatchReminder;
      parent.appendCustomEntry(internalInputEntryType, {
        timestamp: 1,
        origin: { _tag: delivery, text, notices },
      });
      parent.appendMessage({
        role: "user",
        timestamp: 1,
        content: `${text}\n\n${passiveNoticeContext(notices)}`,
      });
    } else {
      parent.appendMessage({
        role: "user",
        timestamp: 1,
        content: encodeCrossSessionMessage(body, deliveryMetadata),
      });
    }
    const incoming = projectSessionEntries(parent.getEntries());
    const inspect = vi.fn(async () => original);
    using fixture = renderChatSurface({ parts: incoming, client: { sessionChats: { inspect } } });
    // A Project Session shows its assignment; every other delivery waits in the activity pill.
    if (delivery !== "request") await openAgentActivity(fixture.user);
    const card = screen.getByRole("region", { name: "Message from another session" });
    const toggle = within(card).getByRole("button", { name: title });
    // The card names its sender once. A delivered message that has its own text keeps the exact
    // original behind a nested disclosure; a receipt is the original.
    expect(card.textContent!.split(title)).toHaveLength(2);
    expect(toggle.getAttribute("aria-expanded")).toBe(String(delivery === "request"));
    const delivered = delivery !== "receipt" && delivery !== "digest";
    if (delivered && delivery !== "request") await fixture.user.click(toggle);
    const disclosure = delivered
      ? within(card).getByRole("button", { name: "Original response" })
      : toggle;
    expect(inspect).not.toHaveBeenCalled();
    await fixture.user.click(disclosure);
    expect(await within(card).findByRole("heading", { name: "Original findings" })).toBeTruthy();
    expect(card.querySelector('[data-streamdown="strong"]')?.textContent).toBe("Keep Markdown");
    expect(card.querySelector("pre")?.textContent).toContain("const original = true;");
    // A recap is real assistant dialogue. Only its automatically-added source preview is redundant.
    const recap = `No code has changed. Shall we review the plan?\n\n[Full agent response](${ref})`;
    fixture.publish(
      [
        ...incoming,
        {
          id: "live",
          kind: "text",
          role: "assistant",
          status: "streaming",
          text: recap.slice(0, -4),
        },
      ],
      true,
    );
    expect(screen.getAllByRole("region", { name: "Message from another session" })).toHaveLength(1);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    parent.appendMessage(assistant(recap));
    // Old transcripts can additionally contain an explicit messages.present relay.
    parent.appendMessage({
      role: "toolResult",
      toolName: "cake",
      toolCallId: "present",
      content: [],
      details: { command: "messages.present", result: original.message },
      isError: false,
      timestamp: 4,
    });
    const persisted = projectSessionEntries(parent.getEntries());
    fixture.publish(persisted);
    expect(screen.getByText(/Shall we review the plan/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Full agent response" }).getAttribute("href")).toBe(
      ref,
    );
    expect(document.querySelectorAll('[data-slot="message-source"]')).toHaveLength(1);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    await fixture.user.click(disclosure);
    fixture.publish(projectSessionEntries(parent.getEntries()));
    expect(screen.getAllByRole("region", { name: "Message from another session" })).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="message-source"]')).toHaveLength(0);
    expect(inspect).toHaveBeenCalledOnce();
    // The receipt and assistant prose remain in Pi, independently of presentation ownership.
    expect(parent.getEntries().filter((entry) => entry.type === "message")).toHaveLength(3);
    expect(source.getEntries().filter((entry) => entry.type === "message")).toHaveLength(1);
  },
);

it("deduplicates a replayed delivery ID, not distinct messages with identical sender and text", async () => {
  const parent = SessionManager.inMemory("/project");
  for (const messageId of [
    metadata.messageId,
    metadata.messageId,
    "10000000-0000-4000-8000-000000000003",
  ]) {
    parent.appendMessage({
      role: "user",
      timestamp: 1,
      content: encodeCrossSessionMessage(
        appendMessageReferences("**Identical authored message**", [
          "cake://session/producer?message=one",
        ]),
        {
          ...metadata,
          messageId,
        },
      ),
    });
  }
  using fixture = renderChatSurface({ parts: projectSessionEntries(parent.getEntries()) });
  await openAgentActivity(fixture.user);
  expect(screen.getAllByRole("region", { name: "Message from another session" })).toHaveLength(2);
  for (const [index, disclosure] of screen.getAllByRole("button", { name: title }).entries()) {
    await fixture.user.click(disclosure);
    // Each delivery owns its disclosure, even when sender, text and time are the same.
    expect(screen.queryAllByRole("button", { name: "Original response" })).toHaveLength(index + 1);
  }
  expect(screen.getAllByText("Identical authored message")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: "Original response" })).toHaveLength(2);
  fixture.publish(projectSessionEntries(parent.getEntries()));
  expect(screen.getAllByText("Identical authored message")).toHaveLength(2);
  expect(parent.getEntries().filter((entry) => entry.type === "message")).toHaveLength(3);
});

it("expands all three originals linked with sentence punctuation in an audit request", async () => {
  const originals = ["Mode notification", "HTML prototype", "Handoff/FYI"].map((name) => {
    const source = SessionManager.inMemory("/producer");
    const entryId = source.appendMessage(assistant(`## ${name}\n\nOriginal findings for ${name}.`));
    return { source, entryId, ref: readMessageReference(source, { entryId }).message.ref, name };
  });
  const parent = SessionManager.inMemory("/project");
  parent.appendMessage({
    role: "user",
    timestamp: 1,
    content: encodeCrossSessionMessage(
      `Recent sessions with exact report refs can seed comparison: mode notification fix ${originals[0]!.ref}; HTML prototype capability investigation ${originals[1]!.ref}; handoff/FYI fix ${originals[2]!.ref}. Recent session resolutions are not proof of merge.`,
      { ...metadata, expectsResponse: true, resultDelivery: "notification" },
    ),
  });
  const inspect = vi.fn(async (request: { sessionId: string; entryId?: string }) => {
    const original = originals.find(({ source }) => source.getSessionId() === request.sessionId);
    if (!original) throw new Error("Unexpected source session");
    return readMessageReference(original.source, request);
  });
  using fixture = renderChatSurface({
    parts: projectSessionEntries(parent.getEntries()),
    client: { sessionChats: { inspect } },
  });
  await openAgentActivity(fixture.user);
  const card = screen.getByRole("region", { name: "Message from another session" });
  await fixture.user.click(within(card).getByRole("button", { name: title }));
  const disclosures = within(card).getAllByRole("button", { name: "Original response" });
  expect(disclosures).toHaveLength(3);
  expect(inspect).not.toHaveBeenCalled();
  for (const [index, original] of originals.entries()) {
    await fixture.user.click(disclosures[index]!);
    expect(await within(card).findByRole("heading", { name: original.name })).toBeTruthy();
    expect(inspect).toHaveBeenLastCalledWith(
      {
        sessionId: original.source.getSessionId(),
        kind: "messages-read",
        entryId: original.entryId,
        offset: 0,
        maxChars: 20_000,
      },
      expect.anything(),
    );
  }
});

it("keeps an unrelated exact original in an attributed source card", async () => {
  const parent = SessionManager.inMemory("/project");
  parent.appendMessage({
    role: "user",
    timestamp: 1,
    content: encodeCrossSessionMessage(
      appendMessageReferences(protectedResponseNotice, ["cake://session/producer?message=first"]),
      metadata,
    ),
  });
  parent.appendMessage(
    assistant("A different result: [Full agent response](cake://session/producer?message=second)"),
  );
  using fixture = renderChatSurface({ parts: projectSessionEntries(parent.getEntries()) });
  fixture.publish(projectSessionEntries(parent.getEntries()));
  // The answer's own source stays with the answer; the report waits in the activity pill.
  const opened = async () => {
    const card = screen.getAllByRole("region", { name: "Message from another session" }).at(-1)!;
    await fixture.user.click(within(card).getAllByRole("button")[0]!);
    return within(card).getByRole("link").getAttribute("href");
  };
  expect(screen.getAllByRole("region", { name: "Message from another session" })).toHaveLength(1);
  expect(await opened()).toBe("cake://session/producer?message=second");
  await openAgentActivity(fixture.user);
  expect(screen.getAllByRole("region", { name: "Message from another session" })).toHaveLength(2);
  expect(await opened()).toBe("cake://session/producer?message=first");
});

it("restores session and subagent responses collapsed and keeps what the reader opened", async () => {
  const parent = SessionManager.inMemory("/project");
  parent.appendMessage({ role: "user", timestamp: 1, content: "Start the work" });
  const report = [
    "Need a **decision** on the schema.",
    "![Before](https://example.invalid/before.png)",
    "[Pull request](https://example.com/pull/1)",
    ...Array.from({ length: 60 }, (_, index) => `Paragraph ${index} of the long report.`),
  ].join("\n\n");
  parent.appendMessage({
    role: "user",
    timestamp: 2,
    content: encodeCrossSessionMessage(
      formatCrossSessionReportText("producer", "blocked", report),
      { ...metadata, expectsResponse: true, resultDelivery: "reply" },
    ),
  });
  parent.appendMessage(assistant("An ordinary answer."));
  const worker: UiPart = {
    id: "worker-report",
    kind: "text",
    role: "user",
    text: "Worker findings with [evidence](https://example.com/evidence).",
    status: "complete",
    subagentReport: { ...researchOrigin, status: "error" },
  };
  const parts = [...projectSessionEntries(parent.getEntries()), worker];
  using fixture = renderChatSurface({ parts });
  const session = () => screen.getByRole("button", { name: title });
  const subagent = () => screen.getByRole("button", { name: researchOrigin.task });
  const badges = (disclosure: HTMLElement) =>
    [
      ...disclosure
        .closest('[data-slot="session-message"]')!
        .querySelectorAll('[data-slot="session-message-badges"] > span'),
    ].map((badge) => badge.textContent);

  expect(session().getAttribute("aria-expanded")).toBe("false");
  expect(subagent().getAttribute("aria-expanded")).toBe("false");
  expect(badges(session())).toEqual(["Blocked", "Reply expected"]);
  expect(badges(subagent())).toEqual(["Failed"]);
  expect(screen.queryByRole("img", { name: "Before" })).toBeNull();
  expect(screen.queryByText("Paragraph 59 of the long report.")).toBeNull();
  // The user's own messages and ordinary answers are not cards.
  expect(screen.getByText("Start the work")).toBeTruthy();
  expect(screen.getByText("An ordinary answer.")).toBeTruthy();

  session().focus();
  await fixture.user.keyboard("{Enter}");
  expect(session().getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Paragraph 59 of the long report.")).toBeTruthy();
  expect(await screen.findByRole("img", { name: "Before" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Pull request" })).toBeTruthy();
  expect(subagent().getAttribute("aria-expanded")).toBe("false");
  await fixture.user.click(subagent());
  expect(screen.getByRole("link", { name: "evidence" })).toBeTruthy();

  const live: UiPart = {
    id: "live",
    kind: "text",
    role: "assistant",
    text: "Working on it",
    status: "streaming",
  };
  fixture.publish([...parts, live], true);
  expect(session().getAttribute("aria-expanded")).toBe("true");
  expect(subagent().getAttribute("aria-expanded")).toBe("true");
  // A long transcript unmounts rows outside the viewport.
  fixture.publish([live]);
  expect(screen.queryByRole("button", { name: title })).toBeNull();
  fixture.publish(parts);
  expect(session().getAttribute("aria-expanded")).toBe("true");
  expect(subagent().getAttribute("aria-expanded")).toBe("true");
  await fixture.user.click(session());
  fixture.publish([...parts, live], true);
  expect(session().getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Paragraph 59 of the long report.")).toBeNull();
  expect(subagent().getAttribute("aria-expanded")).toBe("true");
});

it.each([
  ["completed", undefined, "Completed"],
  ["completed", "blocked", "Blocked"],
  ["blocked", undefined, "Blocked"],
  ["failed", undefined, "Failed"],
  ["stopped", undefined, "Stopped"],
  ["interrupted", undefined, "Interrupted"],
] as const)("shows a %s (%s) batch update as %s while collapsed", async (status, kind, label) => {
  const parent = SessionManager.inMemory("/project");
  parent.appendMessage({
    role: "user",
    timestamp: 1,
    content: formatSessionDigestReminder({
      lines: [
        {
          reference: "producer",
          sessionId: "producer",
          title,
          summary: "An update",
          status,
          kind,
          resultMessageRef: "cake://session/producer?message=one",
        },
      ],
    })!,
  });
  using fixture = renderChatSurface({ parts: projectSessionEntries(parent.getEntries()) });
  // Only an update the user may have to act on is in the chat itself.
  if (label !== "Blocked" && label !== "Failed") await openAgentActivity(fixture.user);
  const card = screen.getByRole("region", { name: "Message from another session" });
  expect(within(card).getByRole("button", { name: title }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(card.querySelector('[data-slot="session-message-badges"]')?.textContent).toBe(label);
});
