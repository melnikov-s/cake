/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, ManagedRuntime, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import type { Attachment, UiPart } from "../../../src/contracts/conversations/session-contract";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { addArtifactPresentationReminder } from "../../../src/contracts/artifacts/artifact-presentation-context";
import { internalInputEntryType } from "../../../src/services/pi/runtime/internal-input-projection";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import {
  MAX_PASTED_TEXT_BYTES,
  type TaskInputReference,
} from "../../../src/contracts/conversations/task-input";
import {
  AttachmentDisplayContent,
  AttachmentContent,
} from "../../../src/contracts/conversations/attachment-reference-control";
import { prepareTaskInputs } from "../../../src/domain/conversations/taskInputs";
import { readAttachment as readSessionAttachment } from "../../../src/domain/conversations/sessionChats";
import { makeTaskInputStorageLive } from "../../../src/services/storage/TaskInputStorageLive";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";
import { originalImageBytes } from "../../fixtures/native-images";
import type { Client } from "../../../src/renderer/client/Client";
import { AttachmentReferencePreview } from "../../../src/renderer/components/attachment-reference-preview";
import { attachmentLink } from "../../../src/contracts/conversations/message-reference";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { Chat } from "../../../src/renderer/components/chat";
import {
  applyConversationUpdate,
  unloadConversationProjection,
} from "../../../src/renderer/reducers/ConversationReducer";
import { imageContent, promptText } from "../../../src/services/pi/runtime/user-message-transport";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

import { mockImageClipboard } from "./image-clipboard-fixture";
import { inMessage } from "./message-queries";

const pixels = "cGl4ZWxz"; // base64("pixels"), the pasted file's bytes
const imageSrc = `data:image/png;base64,${pixels}`;
const reference: TaskInputReference = {
  kind: "input",
  id: "4a3d9c1e-5b2f-4c8a-9e7d-6f1a2b3c4d5e",
  name: "shot.png",
  mimeType: "image/png",
  byteLength: 6,
};
const assistantPart: UiPart = {
  id: "entry-7-text-0",
  kind: "text",
  role: "assistant",
  entryId: "7",
  text: "Send me the screenshot.",
  status: "complete",
};

/** The real Pi projection of a saved user message, as main publishes it. */
function savedUserMessage(content: string | unknown[], internal?: InternalInput) {
  return projectSessionEntries([
    ...(internal
      ? [
          {
            type: "custom" as const,
            id: "internal-8",
            parentId: "7",
            timestamp: new Date(0).toISOString(),
            customType: internalInputEntryType,
            data: { timestamp: 2, origin: internal },
          },
        ]
      : []),
    {
      type: "message",
      id: "8",
      parentId: "7",
      timestamp: new Date(0).toISOString(),
      message: { role: "user", timestamp: 2, content },
    } as Parameters<typeof projectSessionEntries>[0][number],
  ]);
}

function savedContextualUserMessage(text: string, attachments: Attachment[]) {
  const prepared = addArtifactPresentationReminder(text, null);
  return savedUserMessage(promptText(prepared, attachments), {
    _tag: "UserWithReminders",
    text: prepared,
    userText: text,
    notices: [],
  });
}

function conversationSnapshot(sessionId: string, parts: UiPart[]): ConversationSnapshot {
  return {
    sessionId,
    sessionFile: "/chat.sqlite",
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
}

function mountCakeChat(sessionId: string, client: TestClientOverrides, parts = [assistantPart]) {
  const fixture = createRendererStoreFixture({
    client: { artifacts: { effective: async () => [] }, ...client },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      {
        sessionId,
        title: "Chat",
        ...(sessionId === CAKE_CHAT_SESSION_ID ? {} : { projectPath: "/project" }),
      },
    ],
  });
  const chat = fixture.root.cakeChatCollectionStore.registry.load(sessionId);
  let revision = 0;
  const publish = (parts: UiPart[]) =>
    applyConversationUpdate(chat.model, {
      _tag: "Snapshot",
      revision: ++revision,
      snapshot: conversationSnapshot(sessionId, parts),
    });
  act(() => {
    fixture.root.cakeChatCollectionStore.pendingSessions.markMaterialized(sessionId);
    fixture.root.cakeChatCollectionStore.sessionLayoutStore.showSession(sessionId);
    fixture.root.navigationStore.selectCakeChat(sessionId);
    publish(parts);
    chat.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
  });
  const openSession = vi.fn();
  const view = render(
    <MarkdownLinkProvider actions={{ openSession, openExternalUrl: vi.fn() }}>
      <StoreProvider store={fixture.root}>
        <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
          <>
            <CakeChatSurface />
          </>
        </StoreProvider>
      </StoreProvider>
    </MarkdownLinkProvider>,
  );
  return {
    view,
    session: chat.conversationSessionStore,
    openSession,
    publish,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

function mountProjectSession(client: TestClientOverrides) {
  const sessionId = "project-session";
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId, projectPath: "/project" })],
    client,
  });
  const session = fixture.root.sessionRegistry.load(sessionId, "/project");
  let revision = 0;
  const publish = (parts: UiPart[]) =>
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision: ++revision,
      snapshot: conversationSnapshot(sessionId, parts),
    });
  act(() => {
    publish([assistantPart]);
    fixture.root.navigationStore.selectProjectSession(sessionId);
    fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
    session.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
  });
  const view = render(
    <>
      <StoreProvider store={fixture.root}>
        <Chat
          store={session.conversationSessionStore.chatStore}
          transcriptBehavior={{ messageReferenceSessionId: sessionId }}
          embedded
          composerFocusEnabled={false}
        />
      </StoreProvider>
    </>,
  );
  return {
    view,
    publish,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

async function sendScreenshot(container: HTMLElement, text: string) {
  const user = userEvent.setup();
  const input = screen.getByRole("combobox");
  fireEvent.paste(input, {
    clipboardData: {
      getData: () => "",
      files: [new File(["pixels"], "shot.png", { type: "image/png" })],
    },
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "View shot.png enlarged" })).toBeDefined(),
  );
  if (text) await user.type(input, text);
  await user.click(screen.getByRole("button", { name: "Send" }));
  // While the send is pending, the transcript shows the pasted pixels.
  const pending = await waitFor(() => {
    const image = container.querySelector<HTMLImageElement>(
      '[data-part-id^="optimistic-user-"] img[alt="shot.png"]',
    );
    expect(image).not.toBeNull();
    return image!;
  });
  expect(pending.getAttribute("src")).toBe(imageSrc);
}

it("copies pixels directly from pasted and sent previews and reports a failed fullscreen copy", async () => {
  const { image } = mockImageClipboard();
  const copyImage = vi.fn<Client["electron"]["copyImage"]>().mockResolvedValue();
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  try {
    using chat = mountCakeChat(CAKE_CHAT_SESSION_ID, {
      electron: { copyImage, setFullscreenSurfaceOpen: async () => {} },
      sessionChats: {
        prompt,
        readAttachment: async () => ({
          kind: "image",
          reference,
          mimeType: "image/png",
          data: pixels,
        }),
      },
    });
    const user = userEvent.setup();
    fireEvent.paste(screen.getByRole("combobox"), {
      clipboardData: {
        getData: () => "",
        files: [new File(["pixels"], "shot.png", { type: "image/png" })],
      },
    });
    const preview = await screen.findByRole("button", { name: "View shot.png enlarged" });
    image.decode.mockRejectedValueOnce(new Error("Unsupported image"));
    fireEvent.contextMenu(preview);
    await user.click(await screen.findByRole("menuitem", { name: "Copy image" }));
    await screen.findByText(
      "Could not copy image: The image is unavailable or its format cannot be decoded.",
    );
    expect(copyImage).not.toHaveBeenCalled();
    fireEvent.contextMenu(preview);
    await user.click(await screen.findByRole("menuitem", { name: "Copy image" }));
    await waitFor(() => expect(copyImage).toHaveBeenCalledTimes(1));
    expect(image.src).toBe(imageSrc);
    expect(copyImage).toHaveBeenLastCalledWith("data:image/png;base64,encoded", expect.anything());
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(chat.view.container.querySelector("[data-part-id] figure img")).not.toBeNull(),
    );
    act(() => chat.publish([assistantPart, ...savedContextualUserMessage("", [reference])]));
    const sent = await screen.findByRole("button", { name: "View shot.png enlarged" });
    fireEvent.contextMenu(sent);
    await user.click(await screen.findByRole("menuitem", { name: "Copy image" }));
    await waitFor(() => expect(copyImage).toHaveBeenCalledTimes(2));
    await user.click(sent);
    copyImage.mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await user.click(screen.getByRole("button", { name: "Copy image" }));
    await screen.findByText("Could not copy image: Clipboard unavailable");
    expect(screen.queryByRole("button", { name: "Copied image" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy image" }));
    await screen.findByRole("button", { name: "Copied image" });
    expect(screen.queryByText("Could not copy image: Clipboard unavailable")).toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
}, 15_000);

it("keeps Copy image and Copy attachment link separate in the original attachment fullscreen", async () => {
  mockImageClipboard();
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const copyImage = vi.fn<Client["electron"]["copyImage"]>().mockResolvedValue();
  using fixture = createRendererStoreFixture({
    client: {
      electron: { copyImage, setFullscreenSurfaceOpen: async () => {} },
      sessionChats: {
        readAttachment: async () => ({
          kind: "image",
          reference,
          mimeType: "image/png",
          data: pixels,
        }),
      },
    },
  });
  const store = fixture.root.navigationStore.attachmentReferencePreview;
  let view: ReturnType<typeof render> | undefined;
  try {
    await act(() => store.open(CAKE_CHAT_SESSION_ID, reference.id));
    view = render(
      <StoreProvider store={fixture.root}>
        <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
          <AttachmentReferencePreview store={store} />
        </StoreProvider>
      </StoreProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Copy image" }));
    await screen.findByRole("button", { name: "Copied image" });
    expect(copyImage).toHaveBeenCalledExactlyOnceWith(
      "data:image/png;base64,encoded",
      expect.anything(),
    );
    expect(writeText).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Copy attachment link" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      attachmentLink(CAKE_CHAT_SESSION_ID, reference.id),
    );
    expect(copyImage).toHaveBeenCalledTimes(1);
  } finally {
    view?.unmount();
    writeText.mockRestore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

const transcriptImages = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLImageElement>("[data-part-id] figure img")].map((image) =>
    image.getAttribute("src"),
  );

it("does not seed an uncached older same-name reference when a new message reconciles without an image", () => {
  using fixture = createRendererStoreFixture();
  const session = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const delivery = session.conversationSessionStore.composerStore.deliveryStore;
  const saved = savedContextualUserMessage("", [reference]);
  const publish = (revision: number, parts: UiPart[]) =>
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision,
      snapshot: conversationSnapshot(session.sessionId, parts),
    });
  publish(1, saved);
  delivery.optimisticUserMessages.add(
    "outgoing",
    "New question",
    [{ kind: "image", name: reference.name, mimeType: reference.mimeType, data: pixels }],
    "sending",
    false,
  );
  publish(2, [
    ...saved,
    { ...assistantPart, id: "new-question", role: "user", text: "New question" },
  ]);
  expect(delivery.optimisticUserMessages.pending).toHaveLength(0);
  expect(delivery.attachmentImages.image(reference.id)).toBeUndefined();
});

it("keeps interleaved same-name, same-size images bound to their delayed authoritative reads", async () => {
  const otherReference = { ...reference, id: "b9363c1e-5b2f-4c8a-9e7d-6f1a2b3c4d5e" };
  const otherPixels = "cG90YXRv"; // base64("potato"), also six bytes
  const delayed =
    Promise.withResolvers<Awaited<ReturnType<Client["sessionChats"]["readAttachment"]>>>();
  const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>(
    async ({ reference: id }) =>
      id === otherReference.id
        ? delayed.promise
        : { kind: "image", reference, mimeType: "image/png", data: pixels },
  );
  using fixture = createRendererStoreFixture({ client: { sessionChats: { readAttachment } } });
  const session = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const delivery = session.conversationSessionStore.composerStore.deliveryStore;
  const publish = (revision: number, parts: UiPart[]) =>
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision,
      snapshot: conversationSnapshot(session.sessionId, parts),
    });
  publish(1, [assistantPart]);
  delivery.optimisticUserMessages.add(
    "outgoing",
    "Local question",
    [{ kind: "image", name: reference.name, mimeType: reference.mimeType, data: pixels }],
    "sending",
    false,
  );
  const other = savedContextualUserMessage("Other question", [otherReference]).map((part) => ({
    ...part,
    id: `other-${part.id}`,
  }));
  publish(2, [assistantPart, ...other]);
  const releaseOther = delivery.attachmentImages.retain(otherReference.id);
  try {
    expect(delivery.attachmentImages.image(otherReference.id)).toEqual({ status: "loading" });
    publish(3, [
      assistantPart,
      ...other,
      ...savedContextualUserMessage("Local question", [reference]),
    ]);
    expect(delivery.optimisticUserMessages.pending).toHaveLength(0);
    expect(delivery.attachmentImages.image(otherReference.id)).toEqual({ status: "loading" });
    const releaseLocal = delivery.attachmentImages.retain(reference.id);
    try {
      delayed.resolve({
        kind: "image",
        reference: otherReference,
        mimeType: "image/png",
        data: otherPixels,
      });
      await waitFor(() => {
        expect(delivery.attachmentImages.image(otherReference.id)).toEqual({
          status: "ready",
          src: `data:image/png;base64,${otherPixels}`,
        });
        expect(delivery.attachmentImages.image(reference.id)).toEqual({
          status: "ready",
          src: imageSrc,
        });
      });
      expect(readAttachment.mock.calls.map(([input]) => input.reference)).toEqual([
        otherReference.id,
        reference.id,
      ]);
    } finally {
      releaseLocal();
    }
  } finally {
    releaseOther();
  }
});

it.each([8_102_648, MAX_PASTED_TEXT_BYTES])(
  "reloads an admitted %i-byte PNG from the authorized vault after reconciliation",
  async (size) => {
    const dir = await mkdtemp(join(tmpdir(), "cake-image-display-limit-"));
    const vault = ManagedRuntime.make(makeTaskInputStorageLive(dir));
    const source = originalImageBytes(size);
    expect(source.byteLength).toBe(size);
    const data = source.toString("base64");
    const url = `data:image/png;base64,${data}`;
    const attachment = {
      kind: "image" as const,
      name: "boundary.png",
      mimeType: "image/png",
      data,
    };
    const sessionId = CAKE_CHAT_SESSION_ID;
    try {
      const [saved] = await vault.runPromise(prepareTaskInputs(sessionId, true, [attachment]));
      if (saved?.kind !== "input") throw new Error("Admission did not produce a vault reference");
      expect(saved.byteLength).toBe(size);
      const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>((input, options) =>
        vault.runPromise(
          readSessionAttachment(input).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(AttachmentDisplayContent)),
          ),
          { signal: options?.signal },
        ),
      );
      const denied = await vault.runPromise(
        Effect.result(
          readSessionAttachment({ sessionId: crypto.randomUUID(), reference: saved.id }),
        ),
      );
      expect(denied._tag).toBe("Failure");
      const agentRead = await vault.runPromise(
        Effect.result(
          Effect.flatMap(TaskInputStorage, (storage) =>
            storage.inspect(sessionId, { reference: saved.id }),
          ),
        ),
      );
      expect(agentRead._tag).toBe("Failure");
      if (agentRead._tag === "Failure")
        expect(agentRead.failure.message).toContain("8 MB inspection limit");
      expect(
        Schema.decodeUnknownOption(AttachmentContent)({
          kind: "image",
          reference: saved,
          data,
          mimeType: "image/png",
        })._tag,
      ).toBe("None");
      using chat = mountCakeChat(sessionId, { sessionChats: { readAttachment } });
      act(() =>
        chat.session.composerStore.deliveryStore.optimisticUserMessages.add(
          "preview",
          "Preview the PNG",
          [attachment],
          "sending",
          true,
        ),
      );
      expect(transcriptImages(chat.view.container).some((value) => value === url)).toBe(true);
      act(() =>
        chat.publish([assistantPart, ...savedContextualUserMessage("Preview the PNG", [saved])]),
      );
      const expectOriginal = () =>
        waitFor(() =>
          expect(transcriptImages(chat.view.container).some((value) => value === url)).toBe(true),
        );
      await expectOriginal();
      expect(readAttachment).toHaveBeenCalledTimes(1);
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Collapse image: boundary.png" }));
      expect(
        chat.session.composerStore.deliveryStore.attachmentImages.image(saved.id),
      ).toBeUndefined();
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Expand image: boundary.png" }));
      await expectOriginal();
      expect(readAttachment).toHaveBeenCalledTimes(2);
    } finally {
      await vault.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  },
  30_000,
);

it("shares one URL budget across conversations, keeping visible images pinned through switch and reload", async () => {
  const firstId = CAKE_CHAT_SESSION_ID;
  const secondId = `project-chat:${"b".repeat(64)}`;
  const firstReference = { ...reference, name: "first.png" };
  const secondReference = { ...reference, name: "second.png" };
  const urlSize = 5 * 1024 * 1024;
  const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>(async ({ sessionId }) => ({
    kind: "image",
    reference: sessionId === firstId ? firstReference : secondReference,
    mimeType: "image/png",
    data: (sessionId === firstId ? "A" : "B").repeat(urlSize),
  }));
  using fixture = createRendererStoreFixture({ client: { sessionChats: { readAttachment } } });
  const registry = fixture.root.cakeChatCollectionStore.registry;
  const first = registry.load(firstId);
  const second = registry.load(secondId);
  const publish = (session: typeof first, input: TaskInputReference) => {
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: conversationSnapshot(session.sessionId, savedContextualUserMessage("", [input])),
    });
    session.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
      kind: "top",
    });
  };
  publish(first, firstReference);
  publish(second, secondReference);
  const panes = (visible: (typeof first)[]) => (
    <StoreProvider store={fixture.root}>
      <>
        {visible.map((session) => (
          <Chat
            key={session.sessionId}
            store={session.conversationSessionStore.chatStore}
            transcriptBehavior={{ messageReferenceSessionId: session.sessionId }}
            embedded
            composerFocusEnabled={false}
          />
        ))}
      </>
    </StoreProvider>
  );
  const images = (session: typeof first) =>
    session.conversationSessionStore.chatStore.attachmentImages!;
  using view = unmountOnDispose(render(panes([first])));
  const expectImage = async (name: string, base64: string) => {
    const image = await screen.findByRole("img", { name });
    const src = image.getAttribute("src")!;
    expect(src.startsWith(`data:image/png;base64,${base64}`)).toBe(true);
    expect(src.length).toBe("data:image/png;base64,".length + urlSize);
  };
  await expectImage("first.png", "A");
  view.rerender(panes([first, second]));
  await expectImage("second.png", "B");
  await expectImage("first.png", "A"); // both pins can exceed 8 MiB without flicker

  view.rerender(panes([second]));
  act(() => unloadConversationProjection(first.model));
  expect(first.model.uiParts).toHaveLength(0);
  expect(images(first).image(reference.id)).toBeUndefined();
  await expectImage("second.png", "B");

  act(() => publish(first, firstReference));
  view.rerender(panes([first, second]));
  await expectImage("first.png", "A");
  await expectImage("second.png", "B");
  expect(readAttachment.mock.calls.map(([request]) => request.sessionId)).toEqual([
    firstId,
    secondId,
    firstId,
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Collapse image: first.png" }));
  expect(images(first).image(reference.id)).toBeUndefined();
  await expectImage("second.png", "B");
});

describe.each([
  ["Cake Chat", CAKE_CHAT_SESSION_ID],
  ["Project Chat", `project-chat:${"a".repeat(64)}`],
])("%s screenshot attachments", (_name, sessionId) => {
  it.each([
    ["image-only", ""],
    ["text and image", "Why does this flicker?"],
  ])(
    "keeps a sent %s screenshot visible when the saved reference replaces it",
    async (_variant, text) => {
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
        TurnId.make("10000000-0000-4000-8000-000000000001"),
      );
      const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>(async () => ({
        kind: "image",
        reference,
        mimeType: "image/png",
        data: pixels,
      }));
      using chat = mountCakeChat(sessionId, { sessionChats: { prompt, readAttachment } });
      await sendScreenshot(chat.view.container, text);
      const sentMessage = chat.view.container.querySelector(
        '[data-part-id^="optimistic-user-"] [data-slot="message"]',
      )!;
      expect(sentMessage).not.toBeNull();
      expect(sentMessage.querySelector('[data-slot="message-label"]')?.textContent).toBe(
        "You · sending",
      );
      expect(sentMessage.querySelectorAll('[data-slot="message-content"]')).toHaveLength(
        text ? 1 : 0,
      );
      expect(prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          text,
          attachments: [{ kind: "image", name: "shot.png", mimeType: "image/png", data: pixels }],
        }),
        expect.anything(),
      );

      // Cake Chat vaults the image; the saved message names the reference without pixels.
      const saved = savedContextualUserMessage(text, [reference]);
      expect(saved).toContainEqual(
        expect.objectContaining({ kind: "attachment", inputReference: reference }),
      );
      expect(saved.some((part) => part.kind === "attachment" && part.data)).toBe(false);
      act(() => chat.publish([assistantPart, ...saved]));
      await waitFor(() =>
        expect(
          chat.session.composerStore.deliveryStore.attachmentImages.image(reference.id),
        ).toEqual({ status: "ready", src: imageSrc }),
      );

      expect(chat.view.container.querySelector('[data-part-id^="optimistic-user-"]')).toBeNull();
      expect(transcriptImages(chat.view.container)).toEqual([imageSrc]);
      const figure = chat.view.container.querySelector<HTMLElement>("[data-part-id] figure")!;
      expect(within(figure).getByRole("link", { name: "shot.png" })).toBeDefined();
      expect(within(figure).queryByRole("status")).toBeNull();
      expect(readAttachment).toHaveBeenCalledExactlyOnceWith(
        { sessionId, reference: reference.id },
        expect.anything(),
      );
      expect(prompt).toHaveBeenCalledTimes(1);
      await userEvent.setup().click(within(figure).getByRole("link", { name: "shot.png" }));
      expect(chat.openSession).toHaveBeenCalledExactlyOnceWith(sessionId, undefined, reference.id);
    },
  );

  it("loads a saved screenshot after reload inside the same reserved frame", async () => {
    const read =
      Promise.withResolvers<Awaited<ReturnType<Client["sessionChats"]["readAttachment"]>>>();
    const readAttachment = vi.fn<Client["sessionChats"]["readAttachment"]>(() => read.promise);
    using chat = mountCakeChat(sessionId, { sessionChats: { readAttachment } }, [
      assistantPart,
      ...savedContextualUserMessage("", [reference]),
    ]);

    const figure = await waitFor(() => {
      const element = chat.view.container.querySelector<HTMLElement>("[data-part-id] figure");
      expect(element).not.toBeNull();
      return element!;
    });
    const frame = figure.lastElementChild!;
    expect(within(figure).getByRole("status", { name: "Loading shot.png" })).toBeDefined();
    expect(within(figure).getByRole("link", { name: "shot.png" })).toBeDefined();
    expect(readAttachment).toHaveBeenCalledExactlyOnceWith(
      { sessionId, reference: reference.id },
      expect.anything(),
    );

    await act(async () =>
      read.resolve({ kind: "image", reference, mimeType: "image/png", data: pixels }),
    );
    expect(transcriptImages(chat.view.container)).toEqual([imageSrc]);
    expect(figure.isConnected).toBe(true);
    expect(figure.lastElementChild).toBe(frame);
    const user = userEvent.setup();
    const collapse = within(figure).getByRole("button", { name: "Collapse image: shot.png" });
    expect(collapse.getAttribute("aria-controls")).toBe(frame.id);
    await user.click(collapse);
    expect(frame.hasAttribute("hidden")).toBe(true);
    expect(within(figure).queryByRole("img")).toBeNull();
    // The original attachment remains reachable while its pixels are folded.
    expect(within(figure).getByRole("link", { name: "shot.png" })).toBeDefined();
    const expand = within(figure).getByRole("button", { name: "Expand image: shot.png" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    await user.click(expand);
    expect(frame.hasAttribute("hidden")).toBe(false);
    expect(transcriptImages(chat.view.container)).toEqual([imageSrc]);
    expect(readAttachment).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(within(figure).getByRole("link", { name: "shot.png" }));
    expect(chat.openSession).toHaveBeenCalledExactlyOnceWith(sessionId, undefined, reference.id);
  });

  it("keeps a generic file link on its contextual user message after send and reload", async () => {
    const fileReference: TaskInputReference = {
      ...reference,
      name: "notes.txt",
      mimeType: "text/plain",
    };
    const text = "Read these notes";
    const saved = savedContextualUserMessage(text, [fileReference]);
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
    {
      using chat = mountCakeChat(sessionId, { sessionChats: { prompt } });
      act(() => chat.publish([assistantPart, ...saved]));
      expect(await screen.findByText(text, inMessage)).toBeDefined();
      const link = screen.getByRole("link", { name: "notes.txt" });
      expect(link.getAttribute("href")).toContain(fileReference.id);
      await userEvent.setup().click(link);
      expect(chat.openSession).toHaveBeenCalledExactlyOnceWith(
        sessionId,
        undefined,
        fileReference.id,
      );
    }
    {
      using reloaded = mountCakeChat(sessionId, { sessionChats: { prompt } }, [
        assistantPart,
        ...saved,
      ]);
      expect(await screen.findByText(text, inMessage)).toBeDefined();
      await userEvent.setup().click(screen.getByRole("link", { name: "notes.txt" }));
      expect(reloaded.openSession).toHaveBeenCalledExactlyOnceWith(
        sessionId,
        undefined,
        fileReference.id,
      );
    }
    expect(prompt).not.toHaveBeenCalled();
  });
});

it("presents a Project Session screenshot as one image, not a link chip above it", async () => {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000002"),
  );
  using session = mountProjectSession({ sessionChats: { prompt } });
  const text = "Here is the layout bug";
  await sendScreenshot(session.view.container, text);

  // Project Sessions keep the pixels and add a file tag naming the pinned original.
  const resolved: Attachment = {
    kind: "image",
    name: "shot.png",
    mimeType: "image/png",
    data: pixels,
    originalPath: "/vault/original-image.png",
    inputReference: reference,
  };
  const saved = savedUserMessage([
    { type: "text", text: promptText(text, [resolved]) },
    ...imageContent([resolved]),
  ]);
  act(() => session.publish([assistantPart, ...saved]));

  await waitFor(() =>
    expect(session.view.container.querySelector('[data-part-id^="optimistic-user-"]')).toBeNull(),
  );
  expect(saved.filter((part) => part.kind === "attachment")).toHaveLength(1);
  expect(transcriptImages(session.view.container)).toEqual([imageSrc]);
  expect(screen.getAllByRole("link", { name: "shot.png" })).toHaveLength(1);
  const figure = session.view.container.querySelector<HTMLElement>("[data-part-id] figure")!;
  expect(within(figure).getByRole("link", { name: "shot.png" })).toBeDefined();
});
