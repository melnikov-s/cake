/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { observer } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  receiveCakeChatOverlayContext,
  startCakeChatOverlay,
} from "../../../src/renderer/bootstrap/start-cake-chat-overlay";
import type { Client } from "../../../src/renderer/client/Client";
import { AppNotifications } from "../../../src/renderer/components/app-notifications";
import { Chat } from "../../../src/renderer/components/chat";
import { cakeChatPropsFor } from "../../../src/renderer/lib/cake-chat-props";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import type { RootStore } from "../../../src/renderer/stores/RootStore";
import { StoreProvider } from "r-state-tree/react";
import { snapshot as conversationSnapshot } from "./conversation-window-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const Surface = observer(function Surface({
  root,
  overlay = false,
}: {
  root: RootStore;
  overlay?: boolean;
}) {
  const chat = root.cakeChatCollectionStore.registry.find(CAKE_CHAT_SESSION_ID);
  return (
    <StoreProvider store={root}>
      <AppNotifications />
      {chat && (
        <Chat
          store={chat.conversationSessionStore.chatStore}
          {...cakeChatPropsFor(root, chat, overlay)}
          embedded
        />
      )}
    </StoreProvider>
  );
});

function overlayFixture(startScreenCapture?: Client["electron"]["startScreenCapture"]) {
  const fixture = createRendererStoreFixture({
    client: {
      cakeChats: { open: async () => undefined },
      ...(startScreenCapture
        ? { electron: { startScreenCapture, respondScreenCaptureAttachment: async () => {} } }
        : null),
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" }],
  });
  fixture.root.cakeChatCollectionStore.pendingSessions.markMaterialized(CAKE_CHAT_SESSION_ID);
  applyConversationUpdate(fixture.models.cakeChatConversation(CAKE_CHAT_SESSION_ID), {
    _tag: "Snapshot",
    revision: 1,
    snapshot: conversationSnapshot(CAKE_CHAT_SESSION_ID, []),
  });
  const draft = () =>
    fixture.root.cakeChatCollectionStore.registry.find(CAKE_CHAT_SESSION_ID)!
      .conversationSessionStore.composerStore.draftStore;
  return {
    fixture,
    draft,
    // Unmount the rendered Surface before disposing the Root Store, as renderer teardown does.
    [Symbol.dispose]: () => {
      cleanup();
      fixture[Symbol.dispose]();
    },
  };
}

it("keeps context browsing in the main chat but omits it from the drop-down composer", () => {
  using view = overlayFixture();
  const rendered = render(<Surface root={view.fixture.root} />);
  expect(screen.getByRole("button", { name: "Browse context" })).toBeDefined();
  rendered.rerender(<Surface root={view.fixture.root} overlay />);
  expect(screen.queryByRole("button", { name: "Browse context" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Message Cake Chat" })).toBeDefined();
  rendered.unmount();
});

it("attaches another app's selection to the Cake Chat draft as a removable chip", async () => {
  using view = overlayFixture();
  const { fixture, draft } = view;
  await act(() =>
    receiveCakeChatOverlayContext(fixture.root, {
      selectedText: { text: "The quarterly numbers look off", application: "Safari" },
    }),
  );
  render(<Surface root={fixture.root} />);
  expect(draft().attachments).toEqual([
    {
      kind: "text",
      name: "Selected text from Safari · 1 line",
      text: "The quarterly numbers look off",
    },
  ]);
  const chip = await screen.findByRole("button", { name: /^Selected text from Safari/ });
  expect(chip).toBeDefined();

  // Dropping down again over the same selection does not stack another chip.
  await act(() =>
    receiveCakeChatOverlayContext(fixture.root, {
      selectedText: { text: "The quarterly numbers look off", application: "Safari" },
    }),
  );
  expect(draft().attachments).toHaveLength(1);

  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /^Remove Selected text from Safari/ }));
  await waitFor(() => expect(draft().attachments).toHaveLength(0));
});

it("explains a missing Accessibility permission without attaching anything", async () => {
  using view = overlayFixture();
  const { fixture, draft } = view;
  render(<Surface root={fixture.root} />);
  await act(() =>
    receiveCakeChatOverlayContext(fixture.root, {
      notice: "Allow Cake in System Settings → Privacy & Security → Accessibility.",
    }),
  );
  expect(await screen.findByText(/Privacy & Security → Accessibility/)).toBeDefined();
  await act(() => fixture.root.navigationStore.openCakeChat(CAKE_CHAT_SESSION_ID));
  expect(draft().attachments).toHaveLength(0);
});

it("routes overlay screenshots only to Cake Chat and attaches them to its draft", async () => {
  const startScreenCapture = vi.fn<Client["electron"]["startScreenCapture"]>(async (routing) => {
    await fixture.root.screenCaptureStore.attach({
      requestId: crypto.randomUUID(),
      result: {
        destination: routing.defaultDestination!,
        data: "c2NyZWVu",
        annotationText: "1. Inspect this\n   and this",
      },
    });
    return { annotationColor: routing.annotationColor };
  });
  using view = overlayFixture(startScreenCapture);
  const { fixture, draft } = view;
  await act(() => startCakeChatOverlay(fixture.root));
  await act(() => fixture.root.screenCaptureStore.capture());
  expect(startScreenCapture).toHaveBeenCalledOnce();
  expect(draft().text).toContain("1. Inspect this\n   and this");
  expect(draft().attachments).toEqual([
    expect.objectContaining({ kind: "image", mimeType: "image/png", data: "c2NyZWVu" }),
  ]);
});

it("reports a denied Screen Recording permission from the overlay capture", async () => {
  const startScreenCapture = vi.fn<Client["electron"]["startScreenCapture"]>(async () => {
    throw new Error(
      "Allow Cake in System Settings → Privacy & Security → Screen & System Audio Recording, then restart Cake.",
    );
  });
  using view = overlayFixture(startScreenCapture);
  const { fixture, draft } = view;
  render(<Surface root={fixture.root} />);
  await act(() => startCakeChatOverlay(fixture.root));
  await act(() => fixture.root.screenCaptureStore.capture());
  expect(await screen.findByText(/Screen & System Audio Recording/)).toBeDefined();
  expect(draft().attachments).toHaveLength(0);
  expect(fixture.root.screenCaptureStore.busy).toBe(false);
});
