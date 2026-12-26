/** @vitest-environment jsdom */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { expect, it, vi } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { attachmentLink } from "../../../src/contracts/conversations/message-reference";
import type { TaskInputReference } from "../../../src/contracts/conversations/task-input";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { snapshot } from "../helpers/piRuntimeFixture";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const sessionId = "project-chat:950768651fd1a98238949f08e0ca061cfa896af7729c1267e685a8dab3305abb";
const reference =
  "cake://session/project-chat%3A950768651fd1a98238949f08e0ca061cfa896af7729c1267e685a8dab3305abb?message=2507";

const answer = (entryId: string, text: string): UiPart => ({
  kind: "text",
  role: "assistant",
  status: "complete",
  id: `entry-${entryId}-text-0`,
  entryId,
  text,
});

function projectChatFixture(client?: TestClientOverrides) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/learn-anything" })],
    client,
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId, title: "Learn Anything", projectPath: "/learn-anything" }],
  });
  return fixture;
}

it("jumps from Markdown in Project Chat to its exact assistant entry on an earlier page", async () => {
  const original = answer("2507", "Original answer");
  const history = vi
    .fn<Client["sessionChats"]["history"]>()
    .mockResolvedValueOnce({ parts: [answer("2600", "Intervening answer")], cursor: "older-2" })
    .mockResolvedValueOnce({ parts: [original], cursor: "older-3" });
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>();
  const openExternalUrl = vi.fn();
  using fixture = projectChatFixture({ sessionChats: { history, inspect } });
  const { root } = fixture;
  const chat = root.cakeChatCollectionStore.registry.load(sessionId);
  applyConversationUpdate(chat.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      ...snapshot,
      sessionId,
      historyCursor: "older-1",
      parts: [answer("2700", `[Read the original answer](${reference})`)],
    },
  });
  const interaction = chat.conversationSessionStore.chatStore.transcriptInteraction;
  // jsdom doesn't model native bottom alignment or scroll geometry.
  interaction.setTranscriptScrollPosition({ kind: "top" });
  await root.navigationStore.openCakeChat(sessionId);
  const linkError = vi.fn();
  const openSession = vi.fn((id: string, entryId?: string, attachmentId?: string) =>
    root.navigationStore.openSessionLink(id, entryId, attachmentId).catch(linkError),
  );
  using view = unmountOnDispose(
    render(
      <RendererRoot
        rootStore={root}
        openSession={openSession}
        openExternalUrl={openExternalUrl}
        openSubagent={vi.fn()}
        openTodo={vi.fn()}
      />,
    ),
  );
  const link = await screen.findByRole("link", { name: "Read the original answer" });
  expect(link.getAttribute("href")).toBe(reference);
  expect(history).not.toHaveBeenCalled();
  await userEvent.setup().click(link);
  expect(openSession).toHaveBeenCalledWith(sessionId, "2507");
  await act(async () => await openSession.mock.results[0]?.value);
  expect(linkError).not.toHaveBeenCalled();
  expect(history.mock.calls.map(([request]) => request)).toEqual([
    { sessionId, cursor: "older-1" },
    { sessionId, cursor: "older-2" },
  ]);
  expect(root.appShellStore.activeConversation?.sessionId).toBe(sessionId);
  expect(interaction.messageSelection).toMatchObject({
    messageId: original.id,
    origin: "navigation",
  });
  await waitFor(() =>
    expect(
      document
        .querySelector('[data-slot="transcript-item"][aria-current="true"] [data-part-id]')
        ?.getAttribute("data-part-id"),
    ).toBe(original.id),
  );
  expect(inspect).not.toHaveBeenCalled();
  expect(openExternalUrl).not.toHaveBeenCalled();
});

it("links a legacy reply without preview text to its original and keeps ordinary attachments lazy", async () => {
  const quote = "> replying to message: 2507\n\n![image only](cake://image)";
  const reply: TaskInputReference = {
    kind: "input",
    id: "00000000-0000-4000-8000-000000000001",
    name: "Reply to message",
    mimeType: "text/plain",
    byteLength: quote.length,
  };
  const paste: TaskInputReference = {
    ...reply,
    id: "00000000-0000-4000-8000-000000000002",
    name: "Pasted text · 90 lines",
  };
  const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>(async () => ({
    kind: "text",
    reference: reply,
    ownerSessionId: sessionId,
    text: quote,
    offset: 0,
    totalCharacters: quote.length,
    nextOffset: null,
  }));
  using fixture = projectChatFixture({ sessionChats: { readAttachment } });
  const { root } = fixture;
  const chat = root.cakeChatCollectionStore.registry.load(sessionId);
  const original = answer("2507", "Original answer");
  applyConversationUpdate(chat.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      ...snapshot,
      sessionId,
      parts: [
        original,
        { ...answer("2600", "My reply"), role: "user" },
        ...[reply, paste].map((inputReference): UiPart => ({
          kind: "attachment",
          id: inputReference.id,
          name: inputReference.name,
          attachmentKind: "file",
          mediaType: inputReference.mimeType,
          inputReference,
        })),
      ],
    },
  });
  const interaction = chat.conversationSessionStore.chatStore.transcriptInteraction;
  interaction.setTranscriptScrollPosition({ kind: "top" });
  await root.navigationStore.openCakeChat(sessionId);
  const openSession = vi.fn((id: string, entryId?: string) =>
    root.navigationStore.openSessionLink(id, entryId),
  );
  using view = unmountOnDispose(
    render(
      <RendererRoot
        rootStore={root}
        openSession={openSession}
        openExternalUrl={vi.fn()}
        openSubagent={vi.fn()}
        openTodo={vi.fn()}
      />,
    ),
  );
  const fallback = await screen.findByRole("link", { name: "Go to original message" });
  expect(fallback.textContent).toBe("Original message");
  expect(fallback.getAttribute("href")).toBe(reference);
  const pasteLink = screen.getByRole("link", { name: paste.name });
  expect(pasteLink.getAttribute("href")).toBe(attachmentLink(sessionId, paste.id));
  expect(readAttachment).toHaveBeenCalled();
  for (const [request] of readAttachment.mock.calls)
    expect(request).toEqual({ sessionId, reference: reply.id, limit: 8_000 });
  await userEvent.setup().click(fallback);
  await act(async () => await openSession.mock.results[0]?.value);
  expect(interaction.selectedMessageId).toBe(original.id);
});

// Drain the open's scheduled frame before initial observation is allowed to publish.
const afterOpenFrame = () =>
  act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });

it("keeps a cold exact link pending until the first history preview publishes its cursor", async () => {
  const original = answer("2507", "Cold original answer");
  const history = vi
    .fn<Client["sessionChats"]["history"]>()
    .mockResolvedValue({ parts: [original] });
  using fixture = projectChatFixture({ sessionChats: { history } });
  const { root } = fixture;
  const settled = vi.fn();
  const opening = root.navigationStore.openSessionLink(sessionId, "2507").then(
    () => settled("opened"),
    (error: unknown) => settled(error),
  );
  await afterOpenFrame();
  expect(root.appShellStore.activeConversation?.sessionId).toBe(sessionId);
  expect(settled).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
  const chat = root.cakeChatCollectionStore.registry.find(sessionId)!;
  applyConversationUpdate(chat.model, {
    _tag: "Preview",
    revision: 0,
    snapshot: { ...snapshot, sessionId, historyCursor: "older-1" },
  });
  await opening;
  expect(settled).toHaveBeenCalledExactlyOnceWith("opened");
  expect(history).toHaveBeenCalledExactlyOnceWith(
    { sessionId, cursor: "older-1" },
    { signal: expect.any(AbortSignal) },
  );
  expect(chat.conversationSessionStore.chatStore.transcriptInteraction.selectedMessageId).toBe(
    original.id,
  );
});

it.each(["switch", "newer link", "observation error"] as const)(
  "ends a cold exact-link wait on %s without selecting a late answer",
  async (exit) => {
    using fixture = projectChatFixture();
    const { root } = fixture;
    // Normal activation must finish without a transcript snapshot.
    await root.navigationStore.openSessionLink(sessionId);
    const chat = root.cakeChatCollectionStore.registry.find(sessionId)!;
    expect(chat.model.observedSnapshotRevision).toBe(0);
    const settled = vi.fn();
    const opening = root.navigationStore.openSessionLink(sessionId, "2507").then(
      () => settled("ended"),
      (error: unknown) => settled(error),
    );
    await afterOpenFrame();
    expect(settled).not.toHaveBeenCalled();
    if (exit === "switch") root.navigationStore.showEmptyWorkbench();
    else if (exit === "newer link") await root.navigationStore.openSessionLink(sessionId);
    else chat.model.observationError = "Could not observe Project Chat";
    await opening;
    expect(settled).toHaveBeenCalledExactlyOnceWith(
      exit === "observation error" ? new Error("Could not observe Project Chat") : "ended",
    );
    applyConversationUpdate(chat.model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: { ...snapshot, sessionId, parts: [answer("2507", "Late answer")] },
    });
    expect(
      chat.conversationSessionStore.chatStore.transcriptInteraction.selectedMessageId,
    ).toBeUndefined();
  },
);
