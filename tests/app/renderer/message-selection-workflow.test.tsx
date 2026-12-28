/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  // A routine report is in the activity pill, so the arrows pass it by.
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

// jsdom proves the key routing and Store transitions, not native focus or smooth
// scrolling; tests/electron/message-keyboard-selection.smoke.spec.ts owns those.
describe("Transcript message keyboard selection", () => {
  it("walks assistant, cross-session and report entries in both directions, skipping user messages", async () => {
    using fixture = renderSplitPanes();
    const { user, left } = fixture;
    await user.click(left.composer);

    const stops = ["assistant-1", "delivered-1", "assistant-2", "report"];
    for (const id of stops.toReversed()) {
      await user.keyboard("{ArrowUp}");
      expect(left.selected()).toBe(id);
    }
    const revision = fixture.leftChat.transcriptInteraction.messageSelection!.revision;
    await user.keyboard("{ArrowUp}");
    expect(left.selected()).toBe("assistant-1");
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

  it("includes visible session notifications, not skill inputs, injected context or routine updates", async () => {
    const update = { reference: "other", sessionId: "other", title: "Other session" };
    using fixture = renderSplitPanes([
      { id: "skill", kind: "skill", name: "review", content: "Review this" },
      { id: "context", kind: "context", title: "Environment", text: "Injected context" },
      text("answer", "assistant"),
      {
        id: "notification",
        kind: "context",
        title: "Session updates",
        text: formatSessionDigestReminder({
          lines: [{ ...update, status: "blocked", summary: "Which region?" }],
        })!,
      },
      {
        id: "routine",
        kind: "context",
        title: "Session updates",
        text: formatSessionDigestReminder({
          lines: [{ ...update, status: "completed", summary: "Merged" }],
        })!,
      },
    ]);
    const { user, left } = fixture;
    await user.click(left.composer);
    for (const id of ["notification", "answer", "answer"]) {
      await user.keyboard("{ArrowUp}");
      expect(left.selected()).toBe(id);
    }
    await user.keyboard("{ArrowDown}");
    expect(left.selected()).toBe("notification");
  });

  it("only the pane holding focus responds", async () => {
    using fixture = renderSplitPanes();
    const { user, left, right } = fixture;
    await user.click(right.composer);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(right.selected()).toBe("assistant-2");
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
    expect(left.selected()).toBe("report");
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
    await user.click(left.message("report"));
    expect(left.selected()).toBe("report");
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

  it("highlights a linked user message and continues to the nearest stop on either side", async () => {
    using fixture = renderSplitPanes();
    const { user, left, leftChat } = fixture;
    act(() => leftChat.transcriptInteraction.navigateToMessage("user-2"));
    expect(left.selected()).toBe("user-2");
    await user.click(left.composer);
    // Clicking the composer is a click elsewhere; select from the newest again.
    expect(left.selected()).toBeUndefined();
    act(() => leftChat.transcriptInteraction.navigateToMessage("user-2"));
    left.composer.focus();
    await user.keyboard("{ArrowUp}");
    expect(left.selected()).toBe("assistant-1");
    act(() => leftChat.transcriptInteraction.navigateToMessage("user-2"));
    await user.keyboard("{ArrowDown}");
    expect(left.selected()).toBe("delivered-1");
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
    expect(left.selected()).toBe("assistant-1");
  });
});
