/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { promptText } from "../../../src/services/pi/runtime/user-message-transport";
import type { Client } from "../../../src/renderer/client/Client";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const assistantText = "Ship the release after the database migration finishes.";
const parts: UiPart[] = [
  {
    id: "entry-7-text-0",
    kind: "text",
    role: "assistant",
    entryId: "7",
    text: assistantText,
    status: "complete",
  },
];

const snapshot = {
  sessionId: CAKE_CHAT_SESSION_ID,
  sessionFile: "/cake-chat.sqlite",
  parts,
  models: [],
  thinkingLevel: "off" as const,
  availableThinkingLevels: ["off" as const],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
};

beforeEach(() => {
  const rect = { top: 80, right: 220, bottom: 100, left: 120, width: 100, height: 20 } as DOMRect;
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [rect],
  });
});
afterEach(cleanup);

it("propagates rejected annotation submission so a full collection cannot close the draft", () => {
  using fixture = createRendererStoreFixture({});
  const chat = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const store = chat.conversationSessionStore.chatStore;
  const annotation = {
    messageId: "entry-7-text-0",
    selectedText: "database migration",
    startOffset: 0,
    endOffset: 18,
    contextBefore: "",
    contextAfter: "",
    comment: "Keep this draft",
  };
  for (let index = 0; index < 100; index++) expect(store.addAnnotation(annotation)).toBe(true);
  expect(store.addAnnotation(annotation)).toBe(false);
  expect(store.annotations).toHaveLength(100);
});

it.each(["native menu", "pill", "pill chat"] as const)(
  "routes the selected Cake Chat passage via %s",
  verifySelectionAction,
);

async function verifySelectionAction(source: "native menu" | "pill" | "pill chat") {
  const user = userEvent.setup();
  const showTranscriptSelectionContextMenu = vi.fn<
    Client["electron"]["showTranscriptSelectionContextMenu"]
  >(async () => "add-annotation");
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  using fixture = createRendererStoreFixture({
    client: {
      electron: { showTranscriptSelectionContextMenu },
      sessionChats: { prompt },
      artifacts: { effective: async () => [] },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" }],
  });
  const chat = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  act(() => {
    fixture.root.cakeChatCollectionStore.pendingSessions.markMaterialized(CAKE_CHAT_SESSION_ID);
    fixture.root.cakeChatCollectionStore.sessionLayoutStore.showSession(CAKE_CHAT_SESSION_ID);
    fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
    applyConversationUpdate(chat.model, { _tag: "Snapshot", revision: 1, snapshot });
    chat.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
  });
  using view = unmountOnDispose(
    render(
      <StoreProvider store={fixture.root}>
        <>
          <CakeChatSurface />
        </>
      </StoreProvider>,
    ),
  );

  const content = await waitFor(() => {
    const element = view.container.querySelector<HTMLElement>(
      '[data-part-id="entry-7-text-0"] [data-slot="message-content"]',
    );
    expect(element).not.toBeNull();
    return element!;
  });
  const textNode = document.createTreeWalker(content, NodeFilter.SHOW_TEXT).nextNode()!;
  const start = assistantText.indexOf("database migration");
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, start + "database migration".length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  // Inject the incoming native selection to verify workflow routing only. The
  // Electron suite owns drag, focus, placement and native menu behavior.
  await act(async () => {
    document.dispatchEvent(new Event("selectionchange"));
  });
  const pill = within(await screen.findByRole("group", { name: "Text selection" }));
  if (source === "native menu") {
    await act(async () => {
      content.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(showTranscriptSelectionContextMenu).toHaveBeenCalledWith(
      { canChat: true, canAnnotate: true },
      expect.anything(),
    );
  } else {
    const name = source === "pill" ? "Add annotation" : "Chat about this";
    await user.click(pill.getByRole("button", { name }));
    expect(showTranscriptSelectionContextMenu).not.toHaveBeenCalled();
    if (source === "pill chat") {
      const side = await screen.findByRole("complementary", { name: "Side chat" });
      expect(side.querySelector('[data-slot="message-content"]')?.textContent).toBe(
        "database migration",
      );
      return;
    }
  }

  await user.type(
    await screen.findByRole("textbox", { name: "Annotation comment" }),
    "Confirm the window with ops{Enter}",
  );
  const composerAnnotations = chat.conversationSessionStore.chatStore.annotations;
  expect(composerAnnotations).toEqual([
    expect.objectContaining({
      messageId: "entry-7-text-0",
      entryId: "7",
      selectedText: "database migration",
      comment: "Confirm the window with ops",
    }),
  ]);

  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [
          {
            kind: "annotation",
            annotations: [expect.objectContaining({ selectedText: "database migration" })],
          },
        ],
      }),
      expect.anything(),
    ),
  );
  // The composer is cleared once the annotation is consumed by the sent message.
  expect(chat.conversationSessionStore.chatStore.annotations).toEqual([]);

  const expectAnnotationOnlyMessage = () => {
    const annotations = screen.getByRole("region", { name: "Annotations" });
    expect(annotations.querySelector("blockquote")?.textContent).toBe("database migration");
    expect(within(annotations).getByText("Confirm the window with ops")).toBeDefined();
    const message = annotations.closest('[data-slot="message"]');
    expect(message).not.toBeNull();
    expect(message?.querySelector('[data-slot="message-content"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "View 1 annotation" })).toBeNull();
  };
  expectAnnotationOnlyMessage();
  expect(view.container.querySelector('[data-part-id^="optimistic-user-"]')).not.toBeNull();

  const persisted = projectSessionEntries([
    {
      type: "message",
      id: "8",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      message: {
        role: "user",
        timestamp: 0,
        content: promptText("", [...(prompt.mock.calls[0]![0].attachments ?? [])]),
      },
    },
  ]);
  act(() =>
    applyConversationUpdate(chat.model, {
      _tag: "Snapshot",
      revision: 2,
      snapshot: {
        ...snapshot,
        parts: [...parts, ...persisted],
      },
    }),
  );
  await waitFor(() =>
    expect(view.container.querySelector('[data-part-id^="optimistic-user-"]')).toBeNull(),
  );
  expectAnnotationOnlyMessage();
}
