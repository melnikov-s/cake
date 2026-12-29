/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { Chat } from "../../../src/renderer/components/chat";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { researchOrigin } from "../../fixtures/subagent-report";
import { snapshot as emptySnapshot } from "../helpers/piRuntimeFixture";

afterEach(cleanup);

const text = (id: string, role: "user" | "assistant"): Extract<UiPart, { kind: "text" }> => ({
  id,
  kind: "text",
  role,
  text: `${role} ${id}`,
  status: "complete",
});

const conversation: UiPart[] = [
  text("user-1", "user"),
  text("assistant-1", "assistant"),
  text("user-2", "user"),
  { id: "tool-1", kind: "tool", name: "read", input: "README.md", state: "success" },
  {
    ...text("delivered-1", "user"),
    crossSession: {
      version: 1,
      messageId: "00000000-0000-4000-8000-000000000001",
      threadId: "00000000-0000-4000-8000-000000000002",
      sequence: 1,
      expectsResponse: true,
      sender: { sessionId: "sender", title: "Other session", kind: "project-session" },
    },
  },
  text("assistant-2", "assistant"),
  { ...text("routine-report", "user"), subagentReport: researchOrigin },
  { ...text("report", "user"), subagentReport: { ...researchOrigin, status: "error" } },
  text("user-3", "user"),
  { ...text("queued", "user"), deliveryState: "queued" },
  { ...text("steering", "user"), deliveryState: "steering" },
];

/** Two real Project Session Chats side by side, like a split workbench. */
function renderSplitPanes(parts: UiPart[] = conversation) {
  // Following a message link inside the shown Session selects it, as NavigationStore does.
  const openSession = (sessionId: string, messageId?: string) => {
    const chat = chats.find((candidate) => candidate.id === sessionId);
    if (chat && messageId) chat.transcriptInteraction.navigateToMessage(messageId);
  };
  const ids = ["left-session", "right-session"] as const;
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: ids.map((sessionId) => sessionSummary({ sessionId, projectPath: "/project" })),
  });
  const chats = ids.map((sessionId) => {
    const session = fixture.root.sessionRegistry.load(sessionId, "/project");
    const snapshot: ConversationSnapshot = {
      sessionId,
      sessionFile: `/project/${sessionId}.jsonl`,
      parts,
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    };
    applyConversationUpdate(session.model, { _tag: "Snapshot", revision: 1, snapshot });
    session.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
    return session.conversationSessionStore.chatStore;
  });
  const view = render(
    <MarkdownLinkProvider actions={{ openExternalUrl: () => undefined, openSession }}>
      {chats.map((chat) => (
        <section key={chat.id} aria-label={chat.id}>
          <Chat store={chat} compact composerFocusEnabled={false} />
        </section>
      ))}
    </MarkdownLinkProvider>,
  );
  const pane = (sessionId: (typeof ids)[number]) => {
    const element = within(screen.getByRole("region", { name: sessionId }));
    return {
      composer: element.getByRole("combobox", { name: "Message" }),
      selected: () =>
        screen
          .getByRole("region", { name: sessionId })
          .querySelector('[data-slot="transcript-item"][aria-current="true"] [data-part-id]')
          ?.getAttribute("data-part-id") ?? undefined,
      message: (id: string) =>
        screen.getByRole("region", { name: sessionId }).querySelector(`[data-part-id="${id}"]`)!,
    };
  };
  return {
    user: userEvent.setup(),
    left: pane("left-session"),
    right: pane("right-session"),
    leftChat: chats[0]!,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const projectChat = `project-chat:${"a".repeat(64)}`;

function renderPermanentChat(parts: UiPart[]) {
  const fixture = createRendererStoreFixture({ projects: [projectRecord({ path: "/project" })] });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: projectChat, title: "Project Chat", projectPath: "/project" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(projectChat);
  applyConversationUpdate(session.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: { ...emptySnapshot, sessionId: projectChat, parts },
  });
  const chat = session.conversationSessionStore.chatStore;
  chat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
  const view = render(
    <StoreProvider store={fixture.root}>
      <Chat store={chat} compact composerFocusEnabled={false} />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    composer: screen.getByRole("combobox", { name: /^Message/ }),
    interaction: chat.transcriptInteraction,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

// jsdom proves the key routing and Store transitions, not native focus or smooth
// scrolling; tests/electron/message-keyboard-selection.smoke.spec.ts owns those.
describe("Transcript message keyboard selection", () => {
  it("walks user messages and an agent's requests in both directions, skipping replies and reports", async () => {
    using fixture = renderSplitPanes();
    const { user, left } = fixture;
    await user.click(left.composer);

    const stops = ["user-1", "user-2", "delivered-1", "user-3"];
    for (const id of stops.toReversed()) {
      await user.keyboard("{ArrowUp}");
      expect(left.selected()).toBe(id);
    }
    const revision = fixture.leftChat.transcriptInteraction.messageSelection!.revision;
    await user.keyboard("{ArrowUp}");
    expect(left.selected()).toBe("user-1");
    expect(fixture.leftChat.transcriptInteraction.messageSelection!.revision).toBe(revision + 1);
    for (const id of stops.slice(1)) {
      await user.keyboard("{ArrowDown}");
      expect(left.selected()).toBe(id);
    }
    await user.keyboard("{ArrowDown}");
    expect(left.selected()).toBeUndefined();
    expect(document.activeElement).toBe(left.composer);
    // Down with nothing selected stays with the composer.
    await user.keyboard("{ArrowDown}");
    expect(left.selected()).toBeUndefined();
  });

  it("stops at skills, attachments, scheduled messages and other people, once for each message", async () => {
    const update = { reference: "other", sessionId: "other", title: "Other session" };
    using fixture = renderSplitPanes([
      { id: "skill", entryId: "one", kind: "skill", name: "review", content: "Review this" },
      { ...text("skill-text", "user"), entryId: "one" },
      { id: "context", kind: "context", title: "Environment", text: "Injected context" },
      text("answer-1", "assistant"),
      { ...text("attachment-only", "user"), text: "" },
      {
        id: "image",
        kind: "attachment",
        name: "Screenshot",
        mediaType: "image/png",
        attachmentKind: "image",
      },
      text("answer-2", "assistant"),
      {
        ...text("scheduled", "user"),
        scheduled: {
          version: 1,
          id: "00000000-0000-4000-8000-000000000004",
          createdAt: "2026-12-28T08:00:00.000Z",
          sendAt: "2026-12-29T08:00:00.000Z",
        },
      },
      text("answer-3", "assistant"),
      { ...text("person", "user"), sender: { isCurrentUser: false, name: "Sam" } },
      {
        id: "notification",
        kind: "context",
        title: "Session updates",
        text: formatSessionDigestReminder({
          lines: [{ ...update, status: "blocked", summary: "Which region?" }],
        })!,
      },
    ]);
    const { user, left, leftChat } = fixture;
    await user.click(left.composer);
    for (const id of ["person", "scheduled", "attachment-only", "skill", "skill"]) {
      await user.keyboard("{ArrowUp}");
      expect(leftChat.transcriptInteraction.selectedMessageId).toBe(id);
    }
  });

  it("starts at the assignment of a delegated session that has no user messages", async () => {
    const agent = (id: string, messageId: number, replyTo = false) => ({
      ...text(id, "user"),
      crossSession: {
        version: 1 as const,
        messageId: `00000000-0000-4000-8000-00000000000${messageId}`,
        threadId: "00000000-0000-4000-8000-000000000009",
        sequence: messageId,
        expectsResponse: !replyTo,
        ...(replyTo ? { replyToMessageId: "00000000-0000-4000-8000-000000000008" } : null),
        sender: { sessionId: projectChat, title: "Project Chat", kind: "cake-chat" as const },
      },
    });
    using fixture = renderSplitPanes([
      agent("assignment", 1),
      text("progress", "assistant"),
      agent("steer", 2),
      text("done", "assistant"),
      agent("reply", 3, true),
      text("noted", "assistant"),
    ]);
    const { user, left } = fixture;
    await user.click(left.composer);
    for (const id of ["steer", "assignment", "assignment"]) {
      await user.keyboard("{ArrowUp}");
      expect(left.selected()).toBe(id);
    }
  });

  it("stops in a permanent chat at questions, opened to-dos and shown results, not at agents' messages", async () => {
    const worker = (id: string, messageId: number, title = "Worker") => ({
      ...text(id, "user"),
      crossSession: {
        version: 1 as const,
        messageId: `00000000-0000-4000-8000-00000000000${messageId}`,
        threadId: "00000000-0000-4000-8000-000000000009",
        sequence: 1,
        expectsResponse: true,
        sender: { sessionId: "worker", title, kind: "project-session" as const },
      },
    });
    using fixture = renderPermanentChat([
      text("question-1", "user"),
      text("answer-1", "assistant"),
      { ...text("failed-report", "user"), subagentReport: { ...researchOrigin, status: "error" } },
      text("recap", "assistant"),
      text("question-2", "user"),
      text("answer-2", "assistant"),
      worker("worker-report", 1),
      text("checking", "assistant"),
      {
        id: "show",
        kind: "tool",
        name: "cake",
        command: "messages.show-result",
        input: "{}",
        state: "success",
      },
      text("shown-result", "assistant"),
      text("more-of-it", "assistant"),
      {
        id: "opened",
        kind: "context",
        title: "You opened Needs attention",
        text: "Slow startup",
        taskTodoId: "00000000-0000-4000-8000-000000000012",
        openedFrom: "attention",
      },
      text("answer-3", "assistant"),
      worker("worker-question", 2),
      text("hidden", "assistant"),
    ]);
    const { user, composer, interaction } = fixture;
    await user.click(composer);
    const stops = ["question-1", "question-2", "shown-result", "opened"];
    for (const id of [...stops.toReversed(), stops[0]!]) {
      await user.keyboard("{ArrowUp}");
      expect(interaction.selectedMessageId).toBe(id);
    }
    for (const id of stops.slice(1)) {
      await user.keyboard("{ArrowDown}");
      expect(interaction.selectedMessageId).toBe(id);
    }
    await user.keyboard("{ArrowDown}");
    expect(interaction.selectedMessageId).toBeUndefined();
    expect(document.activeElement).toBe(composer);

    // A link still shows a report that the arrows skip, even in closed background work.
    act(() => interaction.navigateToMessage("worker-report"));
    expect(
      document
        .querySelector('[data-slot="transcript-item"][aria-current="true"] [data-part-id]')
        ?.getAttribute("data-part-id"),
    ).toBe("worker-report");
    await user.keyboard("{ArrowUp}");
    expect(interaction.selectedMessageId).toBe("question-2");
    act(() => interaction.navigateToMessage("worker-report"));
    await user.keyboard("{ArrowDown}");
    expect(interaction.selectedMessageId).toBe("shown-result");
  });

  it("only the pane holding focus responds", async () => {
    using fixture = renderSplitPanes();
    const { user, left, right } = fixture;
    await user.click(right.composer);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(right.selected()).toBe("delivered-1");
    expect(left.selected()).toBeUndefined();
  });

  it("leaves arrows to a composer with text and clears selection when typing", async () => {
    using fixture = renderSplitPanes();
    const { user, left } = fixture;
    await user.click(left.composer);
    await user.keyboard("draft{ArrowUp}");
    expect(left.selected()).toBeUndefined();

    await user.clear(left.composer);
    await user.keyboard("{ArrowUp}");
    expect(left.selected()).toBe("user-3");
    await user.keyboard("x");
    expect(left.selected()).toBeUndefined();
    expect(left.composer).toHaveProperty("value", "x");
  });

  it("clears with Escape and with a click outside the selected message", async () => {
    using fixture = renderSplitPanes();
    const { user, left } = fixture;
    await user.click(left.composer);
    await user.keyboard("{ArrowUp}");
    await user.keyboard("{Escape}");
    expect(left.selected()).toBeUndefined();

    await user.keyboard("{ArrowUp}");
    await user.click(left.message("user-3"));
    expect(left.selected()).toBe("user-3");
    await user.click(left.message("user-2"));
    expect(left.selected()).toBeUndefined();
  });

  it("ignores modified arrows so pane and app shortcuts keep them", async () => {
    using fixture = renderSplitPanes();
    const { user, left } = fixture;
    await user.click(left.composer);
    await user.keyboard("{Meta>}{Alt>}{ArrowUp}{/Alt}{/Meta}{Shift>}{ArrowUp}{/Shift}");
    expect(left.selected()).toBeUndefined();
  });

  it("highlights a linked reply and continues to the nearest stop on either side", async () => {
    using fixture = renderSplitPanes();
    const { user, left, leftChat } = fixture;
    act(() => leftChat.transcriptInteraction.navigateToMessage("assistant-1"));
    expect(left.selected()).toBe("assistant-1");
    await user.click(left.composer);
    // Clicking the composer is a click elsewhere; select from the newest again.
    expect(left.selected()).toBeUndefined();
    act(() => leftChat.transcriptInteraction.navigateToMessage("assistant-1"));
    left.composer.focus();
    await user.keyboard("{ArrowUp}");
    expect(left.selected()).toBe("user-1");
    act(() => leftChat.transcriptInteraction.navigateToMessage("assistant-1"));
    await user.keyboard("{ArrowDown}");
    expect(left.selected()).toBe("user-2");
  });

  it("keeps keyboard selection in the pane after following a link whose row can virtualize away", async () => {
    using fixture = renderSplitPanes([
      ...conversation,
      {
        ...text("linking", "assistant"),
        text: "See [Linked request](cake://session/left-session?message=user-2)",
      },
    ]);
    const { user, left } = fixture;
    const transcript = screen
      .getByRole("region", { name: "left-session" })
      .querySelector<HTMLElement>(".transcript")!;
    await user.click(within(transcript).getByRole("link", { name: /Linked request/ }));
    expect(left.selected()).toBe("user-2");
    // The clicked link's row is far from its target, so the jump unmounts it. Focus
    // left on it would fall to the document, where arrows no longer reach this pane.
    expect(document.activeElement).toBe(transcript);
    await user.keyboard("{ArrowUp}");
    expect(left.selected()).toBe("user-1");
  });
});
