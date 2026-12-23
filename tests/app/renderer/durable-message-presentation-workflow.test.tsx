/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { inMessage, messageHeadings } from "./message-queries";

const projectChatId = `project-chat:${"a".repeat(64)}`;
afterEach(cleanup);

it.each([CAKE_CHAT_SESSION_ID, projectChatId, "project-session"])(
  "offers saved display controls while editing follows the backend's actual capability (%s)",
  async (sessionId) => {
    const save = vi.fn(async () => undefined);
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project" })],
      sessions: [sessionSummary({ sessionId: "project-session", projectPath: "/project" })],
      client: { sessionChats: { setUserMessageMarkdown: save } },
    });
    const durable = sessionId !== "project-session";
    const owner = durable
      ? fixture.root.cakeChatCollectionStore.registry.load(sessionId)
      : fixture.root.sessionRegistry.load(sessionId, "/project");
    if (durable) fixture.root.cakeChatCollectionStore.pendingSessions.markMaterialized(sessionId);
    let snapshot: ConversationSnapshot = {
      sessionId,
      workspacePath: "/project",
      sessionFile: durable ? "/chat.sqlite" : "/project/session.jsonl",
      parts: [
        {
          id: "user-original",
          entryId: "5",
          kind: "text",
          role: "user",
          text: "# Saved heading",
          status: "complete",
        },
      ],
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
    act(() => {
      applyConversationSnapshot(owner.model, snapshot);
      owner.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
        kind: "top",
      });
    });
    const view = render(
      <>
        <Chat
          store={owner.conversationSessionStore.chatStore}
          compact
          composerFocusEnabled={false}
        />
      </>,
    );
    const user = userEvent.setup();
    expect(Boolean(screen.queryByRole("button", { name: "Edit latest prompt" }))).toBe(!durable);
    await user.click(screen.getByRole("button", { name: "Render as Markdown" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(messageHeadings("Saved heading")).toHaveLength(1);
    act(() => {
      snapshot = {
        ...snapshot,
        parts: snapshot.parts.map((part) =>
          part.kind === "text" ? { ...part, renderAs: "markdown" } : part,
        ),
      };
      applyConversationSnapshot(owner.model, snapshot);
    });
    await user.click(screen.getByRole("button", { name: "Render as plain text" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith(
      { sessionId, entryId: "5", renderAsMarkdown: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByText("# Saved heading")).toBeDefined();
    expect(messageHeadings("Saved heading")).toEqual([]);
    if (!durable) {
      await user.click(screen.getByRole("button", { name: "Edit latest prompt" }));
      expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty(
        "value",
        "# Saved heading",
      );
    }
    view.unmount();
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatId, "project-session"])(
  "never uses an untitled discussion's own words as its heading (%s)",
  (sessionId) => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project" })],
      sessions: [sessionSummary({ sessionId: "project-session", projectPath: "/project" })],
    });
    const durable = sessionId !== "project-session";
    const owner = durable
      ? fixture.root.cakeChatCollectionStore.registry.load(sessionId)
      : fixture.root.sessionRegistry.load(sessionId, "/project");
    const dialogue = [
      ["user", "Plan the release"],
      ["assistant", "Here is the plan"],
      ["user", "Add a rollback step"],
      ["assistant", "Rollback step added"],
    ] as const;
    act(() =>
      applyConversationSnapshot(owner.model, {
        sessionId,
        sessionFile: durable ? "/chat.sqlite" : "/project/session.jsonl",
        parts: dialogue.map(([role, text], index) => ({
          id: `entry-${index + 1}`,
          entryId: String(index + 1),
          kind: "text",
          role,
          text,
          status: "complete",
        })),
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      }),
    );
    const view = render(
      <Chat
        store={owner.conversationSessionStore.chatStore}
        compact
        composerFocusEnabled={false}
      />,
    );
    // Project Chat needs a heading for every section. Other chats simply have none yet.
    expect(screen.queryAllByRole("heading").map((heading) => heading.textContent)).toEqual(
      sessionId === projectChatId ? ["Untitled topic"] : [],
    );
    for (const [, text] of dialogue) {
      expect(screen.getAllByText(text, inMessage)).toHaveLength(1);
      expect(screen.getAllByText(text)).toHaveLength(1);
    }
    view.unmount();
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatId])(
  "closes and reopens a topic from its heading, showing only what the chat confirms (%s)",
  async (sessionId) => {
    const setTopicState = vi.fn<Client["sessionChats"]["setTopicState"]>(async () => undefined);
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project" })],
      client: { sessionChats: { setTopicState } },
    });
    const owner = fixture.root.cakeChatCollectionStore.registry.load(sessionId);
    const show = (state: "active" | "resolved") =>
      act(() =>
        applyConversationSnapshot(owner.model, {
          sessionId,
          sessionFile: "/chat.sqlite",
          parts: [
            {
              id: "entry-1",
              entryId: "1",
              kind: "text",
              role: "user",
              text: "When do we cut the release, and who does it?",
              status: "complete",
              taskTodoId: null,
              topicTitle: "Release schedule",
              topic: { id: "topic-1", state },
            },
          ],
          models: [],
          thinkingLevel: "off",
          availableThinkingLevels: ["off"],
          streaming: false,
          diagnostics: [],
          commands: [],
          compatibility: { resources: [], diagnostics: [] },
          extensionUi: { statuses: [] },
          tree: [],
        }),
      );
    show("active");
    const view = render(
      <Chat
        store={owner.conversationSessionStore.chatStore}
        compact
        composerFocusEnabled={false}
      />,
    );
    expect(screen.getByRole("heading").textContent).toBe("Release schedule");
    fireEvent.click(screen.getByRole("button", { name: "Close topic: Release schedule" }));
    expect(setTopicState).toHaveBeenLastCalledWith(
      { sessionId, topicId: "topic-1", state: "resolved" },
      expect.anything(),
    );
    expect(screen.queryByText("Closed")).toBeNull();
    show("resolved");
    expect(screen.getByText("Closed")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Reopen topic: Release schedule" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reopen topic: Release schedule" }));
    expect(setTopicState).toHaveBeenLastCalledWith(
      { sessionId, topicId: "topic-1", state: "active" },
      expect.anything(),
    );
    view.unmount();
  },
);
