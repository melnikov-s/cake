/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { onSnapshot, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Attachment } from "../../../src/contracts/conversations/session-contract";
import { browserInitialSnapshot } from "../../../src/renderer/bootstrap/browser-initial-snapshot";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { checkpoint } from "../../../src/renderer/persistence/WindowStatePersistence";
import {
  browserWindowState,
  phoneDraftStorage,
} from "../../../src/renderer/persistence/browser-window-state";
import { Chat } from "../../../src/renderer/components/chat";
import { ToastHost } from "../../../src/renderer/components/toast-host";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { configurationModel, configurationSnapshot } from "./chat-configuration-workflow-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { queuePart, type QueuePart } from "./prompt-queue-workflow-fixture";

const sourceId = "10000000-0000-4000-8000-000000000001";
const destinationId = "10000000-0000-4000-8000-000000000002";
const image: Attachment = {
  kind: "image",
  name: "Screenshot.png",
  mimeType: "image/png",
  data: "cGl4ZWxz",
};
const note: Attachment = {
  kind: "text",
  name: "Screenshot annotations",
  text: "1. Fix this button\n2. Keep the label",
};
const context: Extract<Attachment, { kind: "source" }> = {
  kind: "source",
  name: "Selected code",
  location: { path: "/project/a.ts", range: { start: { line: 1 }, end: { line: 2 } } },
};
const annotation: Attachment = {
  kind: "annotation",
  annotations: [
    {
      id: "20000000-0000-4000-8000-000000000001",
      messageId: "original-message",
      selectedText: "button",
      startOffset: 0,
      endOffset: 6,
      contextBefore: "",
      contextAfter: "",
      comment: "Keep this note",
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setup(
  options: {
    embedded?: boolean;
    snapshot?: StoreSnapshot;
    save?: () => Promise<void>;
    phoneDrafts?: Client["phoneDrafts"];
    anotherProject?: boolean;
    attachments?: Attachment[];
    queued?: boolean;
    withdraw?: () => Promise<void>;
  } = {},
) {
  const snapshots: StoreSnapshot[] = [];
  const prompt = vi.fn(async () => {
    throw new Error("Moving must never send");
  });
  const showMenu = vi.fn(async () => "move-draft" as const);
  const queued = queuePart(1, "Wrong queue", { attachments: [image, note, annotation, context] });
  let revision = 1;
  const publishQueued = (parts: QueuePart[]) => {
    applyConversationUpdate(fixture.models.projectConversation(sourceId, "/project"), {
      _tag: "Snapshot",
      revision: ++revision,
      snapshot: { ...configurationSnapshot(sourceId, [configurationModel()]), parts },
    });
  };
  const withdraw = vi.fn(async () => {
    await options.withdraw?.();
    publishQueued([]);
    return { steering: [], followUp: [] };
  });
  const updateQueued = vi.fn(async ({ text }: { text: string }) => {
    publishQueued([{ ...queued, text, queuedInput: { ...queued.queuedInput!, text } }]);
    return { steering: [], followUp: [text] };
  });
  const fixture = createRendererStoreFixture({
    snapshot: options.snapshot,
    projects: [
      projectRecord({ path: "/project", name: "Project" }),
      ...(options.anotherProject ? [projectRecord({ path: "/other", name: "Other" })] : []),
    ],
    sessions: [sourceId, destinationId].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project" }),
    ),
    flushWindowState: async () => {
      snapshots.push(toSnapshot(fixture.root) ?? {});
      await options.save?.();
    },
    client: {
      phoneDrafts: options.phoneDrafts,
      electron: { showComposerContextMenu: showMenu },
      sessionChats: { prompt, removeQueuedMessage: withdraw, updateQueuedMessage: updateQueued },
    },
  });
  const root = fixture.root;
  const source = root.sessionRegistry.load(sourceId, "/project").conversationSessionStore;
  const destination =
    root.sessionRegistry.findSession(destinationId)?.conversationSessionStore ??
    root.sessionRegistry.load(destinationId, "/project").conversationSessionStore;
  for (const id of [sourceId, destinationId])
    applyConversationUpdate(fixture.models.projectConversation(id, "/project"), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: configurationSnapshot(id, [configurationModel()]),
    });
  if (options.queued) publishQueued([queued]);
  root.navigationStore.showLoadedProjectSession(sourceId);
  if (!options.snapshot) {
    source.composerStore.draftStore.restore(
      "Move me\nScreenshot.png\n1. Fix this button",
      options.attachments ?? [image, note, annotation],
    );
    source.composerStore.draftStore.setEditorContextAttachment(context);
    destination.composerStore.draftStore.restore("Existing draft", [
      { kind: "text", name: "Existing context", text: "Keep me" },
    ]);
  }
  const view = render(
    <StoreProvider store={root}>
      <section aria-label="Source">
        <Chat store={source.chatStore} embedded={options.embedded} composerFocusEnabled={false} />
      </section>
      <section aria-label="Destination">
        <Chat store={destination.chatStore} embedded composerFocusEnabled={false} />
      </section>
      <ToastHost store={root.toastStore} />
    </StoreProvider>,
  );
  const user = userEvent.setup();
  const input = (label: string) =>
    within(screen.getByRole("region", { name: label })).getByRole(
      "combobox",
    ) as HTMLTextAreaElement;
  return {
    root,
    source,
    destination,
    snapshots,
    prompt,
    showMenu,
    withdraw,
    updateQueued,
    queued,
    publishQueued,
    user,
    async editQueue() {
      await user.click(screen.getByRole("button", { name: "Edit queued prompt: Wrong queue" }));
      return screen.getByRole("textbox", { name: "Queued message text" }) as HTMLTextAreaElement;
    },
    async forwardQueue() {
      await user.click(screen.getByRole("button", { name: "Forward to another session" }));
      const picker = await screen.findByRole("dialog", { name: "Forward to another session" });
      expect(
        within(picker).queryByRole("button", { name: /Move draft to a new session/ }),
      ).toBeNull();
      await expandProjectWithoutSelection(picker);
      expect(picker.querySelector(`[data-session-id="${sourceId}"]`)).toBeNull();
      await user.click(
        within(
          picker.querySelector<HTMLElement>(`[data-session-id="${destinationId}"]`)!,
        ).getByRole("button"),
      );
    },
    input,
    async move() {
      fireEvent.contextMenu(input("Source"));
      const picker = await screen.findByRole("dialog", { name: "Move draft to session" });
      await expandProjectWithoutSelection(picker);
      expect(picker.querySelector(`[data-session-id="${sourceId}"]`)).toBeNull();
      await user.click(
        within(
          picker.querySelector<HTMLElement>(`[data-session-id="${destinationId}"]`)!,
        ).getByRole("button"),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

/** Pickers without a highlighted destination open with every project collapsed. */
async function expandProjectWithoutSelection(picker: HTMLElement) {
  expect(picker.querySelector("[data-session-id]")).toBeNull();
  await userEvent.click(within(picker).getByRole("button", { name: "Expand Project" }));
}

describe("move draft to a new session", () => {
  it("moves everything to an unsent session in the chosen project by keyboard, saves it, and supports Undo", async () => {
    using fixture = setup({ anotherProject: true });
    const source = fixture.source.composerStore.draftStore;
    const text = source.text;
    const attachments = source.submissionAttachments;
    fireEvent.contextMenu(fixture.input("Source"));
    const picker = await screen.findByRole("dialog", { name: "Move draft to session" });
    const disclosure = within(picker).getByRole("button", { name: "Expand Other" });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    const add = within(picker).getByRole("button", {
      name: "Move draft to a new session in Other",
    });
    add.focus();
    await fixture.user.keyboard("{Enter}");
    await screen.findByText("Draft moved");
    const createdId = fixture.root.appShellStore.activeConversation!.sessionId;
    expect([sourceId, destinationId]).not.toContain(createdId);
    const created = fixture.root.sessionRegistry.findSession(createdId)!;
    expect(created.workspacePath).toBe("/other");
    expect(fixture.root.sessionRegistry.pendingSessions.isStaged(createdId)).toBe(true);
    const target = created.conversationSessionStore.composerStore.draftStore;
    expect(target.text).toBe(text);
    expect(target.submissionAttachments).toHaveLength(attachments.length);
    expect(target.submissionAttachments).toEqual(expect.arrayContaining(attachments));
    expect(source.hasContent).toBe(false);
    expect(fixture.input("Destination").value).toBe("Existing draft");
    expect(fixture.prompt).not.toHaveBeenCalled();

    // Reopening the window from the last save brings the moved message back.
    {
      using reopened = createRendererStoreFixture({
        snapshot: fixture.snapshots.at(-1),
        projects: [projectRecord({ path: "/other", name: "Other" })],
      });
      const restored = reopened.root.sessionRegistry.findSession(createdId)!;
      const draft = restored.conversationSessionStore.composerStore.draftStore;
      expect(restored.workspacePath).toBe("/other");
      expect(draft.text).toBe(text);
      expect(draft.submissionAttachments).toEqual(expect.arrayContaining(attachments));
    }

    await fixture.user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Draft restored. Nothing was sent.");
    expect(source.text).toBe(text);
    expect(source.submissionAttachments).toEqual(attachments);
    expect(target.hasContent).toBe(false);
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("keeps the complete source draft and adds no session when saving the new one fails", async () => {
    using fixture = setup({
      save: async () => {
        throw new Error("Disk full");
      },
    });
    const source = fixture.source.composerStore.draftStore;
    const before = toSnapshot(source);
    const sessions = toSnapshot(fixture.root.sessionRegistry)?.state;
    fireEvent.contextMenu(fixture.input("Source"));
    const picker = await screen.findByRole("dialog", { name: "Move draft to session" });
    await fixture.user.click(
      within(picker).getByRole("button", { name: "Move draft to a new session in Project" }),
    );
    await screen.findByText("Disk full");
    expect(toSnapshot(source)).toEqual(before);
    expect(toSnapshot(fixture.root.sessionRegistry)?.state).toEqual(sessions);
    expect(toSnapshot(fixture.root.sessionRegistry.pendingSessions)?.state?.sessionsById).toEqual(
      {},
    );
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: sourceId,
    });
    expect(fixture.prompt).not.toHaveBeenCalled();
  });
});

// UI-to-real-Store-to-persistence workflow evidence. Native right-click, typing,
// portals and focus are separately exercised by the Electron smoke test.
describe.each([false, true])("move draft (embedded=%s)", (embedded) => {
  it("appends all text, screenshot pixels, annotations and editor context; saves before clearing, preserves settings, and safely undoes", async () => {
    using fixture = setup({ embedded });
    const from = toSnapshot(fixture.source.composerStore.draftStore);
    const before = toSnapshot(fixture.destination.composerStore.draftStore);
    const modelBefore = fixture.destination.model.model?.modelId;
    await fixture.move();
    await screen.findByText("Draft moved");
    expect(fixture.input("Source").value).toBe("");
    expect(fixture.input("Destination").value).toBe(
      "Existing draft\n\nMove me\nScreenshot.png\n1. Fix this button",
    );
    expect(fixture.destination.composerStore.draftStore.submissionAttachments).toEqual([
      { kind: "text", name: "Existing context", text: "Keep me" },
      context,
      image,
      note,
      annotation,
    ]);
    expect(fixture.showMenu).toHaveBeenCalledWith(
      expect.objectContaining({ canMoveDraft: true }),
      expect.any(Object),
    );
    expect(fixture.snapshots).toHaveLength(2);
    expect(JSON.stringify(fixture.snapshots[0])).toContain("Move me");
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "project-session",
      sessionId: destinationId,
    });
    expect(fixture.destination.model.model?.modelId).toBe(modelBefore);
    expect(fixture.destination.model.thinkingLevel).toBe("high");
    expect(fixture.prompt).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText("Draft restored. Nothing was sent.");
    expect(toSnapshot(fixture.source.composerStore.draftStore)).toEqual(from);
    expect(toSnapshot(fixture.destination.composerStore.draftStore)).toEqual(before);
    expect(fixture.snapshots).toHaveLength(4);
    expect(fixture.prompt).not.toHaveBeenCalled();
  });
});

it("expires the move's Undo toast without reverting or sending the moved draft", async () => {
  vi.useFakeTimers();
  using fixture = setup();
  await act(() =>
    fixture.root.draftMoveStore.move(sourceId, fixture.source.composerStore.draftStore, {
      kind: "project-session",
      sessionId: destinationId,
    }),
  );
  expect(screen.getByRole("button", { name: "Undo" })).toBeDefined();
  act(() => vi.advanceTimersByTime(20_000));
  expect(screen.queryByText("Draft moved")).toBeNull();
  expect(fixture.input("Source").value).toBe("");
  expect(fixture.input("Destination").value).toContain("Move me");
  expect(fixture.prompt).not.toHaveBeenCalled();
});

it("uses a persisted composer snapshot without replacing newer in-memory destination edits", async () => {
  let snapshot: StoreSnapshot;
  {
    using original = setup();
    snapshot = toSnapshot(original.root) ?? {};
  }
  using fixture = setup({ snapshot });
  await fixture.user.type(fixture.input("Destination"), " plus live edits");
  await fixture.move();
  await screen.findByText("Draft moved");
  expect(fixture.input("Destination").value).toBe(
    "Existing draft plus live edits\n\nMove me\nScreenshot.png\n1. Fix this button",
  );
  expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(image);
});

it("refuses a destructive move in a window without a writable checkpoint", async () => {
  using fixture = setup({ save: () => checkpoint(undefined) });
  await fixture.move();
  await screen.findByText(/saving is disabled/);
  expect(fixture.input("Source").value).toContain("Move me");
  expect(fixture.input("Destination").value).toBe("Existing draft");
});

describe("shared phone text", () => {
  function phone() {
    const values = new Map<string, string>();
    const write = vi.fn((id: string, text: string) => {
      if (text) values.set(id, text);
      else values.delete(id);
    });
    return { values, storage: { read: (id: string) => values.get(id) ?? null, write } };
  }

  it.each([
    ["move", sourceId, "external source"],
    ["move", destinationId, "external target"],
    ["move", sourceId, ""],
    ["move", destinationId, ""],
    ["undo", sourceId, "external source"],
    ["undo", destinationId, "external target"],
    ["undo", destinationId, ""],
  ] as const)("preserves a changed record before %s: %s / %s", async (action, id, value) => {
    const { values, storage } = phone();
    using f = setup({ phoneDrafts: storage });
    if (action === "undo") {
      await f.move();
      await screen.findByText("Draft moved");
    }
    if (value) values.set(id, value);
    else values.delete(id);
    const before = new Map(values);
    storage.write.mockClear();
    if (action === "undo") await f.user.click(screen.getByRole("button", { name: "Undo" }));
    else await f.move();
    expect(values).toEqual(before);
    expect(storage.write).not.toHaveBeenCalled();
    expect(f.input("Source").value.includes("Move me")).toBe(action === "move");
    expect(f.input("Destination").value.includes("Move me")).toBe(action === "undo");
  });

  it.each([
    ["move", sourceId],
    ["move", destinationId],
    ["rollback", sourceId],
    ["rollback", destinationId],
    ["undo", destinationId],
    ["undo", sourceId],
  ] as const)("fences %s cleanup after a concurrent phone update to %s", async (action, id) => {
    const { values, storage } = phone();
    const gate = deferred();
    let saves = 0;
    using f = setup({
      phoneDrafts: storage,
      save: async () => {
        if (++saves === (action === "undo" ? 3 : 1)) await gate.promise;
      },
    });
    await f.move();
    if (action === "undo") await f.user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(saves).toBe(action === "undo" ? 3 : 1));
    if ((action === "move" && id === destinationId) || (action === "undo" && id === sourceId))
      values.delete(id);
    else values.set(id, "external");
    const before = new Map(values);
    storage.write.mockClear();
    await act(async () => {
      if (action === "rollback") gate.reject(new Error("quota"));
      else gate.resolve();
    });
    expect(values).toEqual(before);
    expect(storage.write).not.toHaveBeenCalled();
    expect(f.input(action === "undo" ? "Destination" : "Source").value).toContain("Move me");
  });
});

it("does not trust a tab checkpoint if the phone would restore older text", async () => {
  const text = new Map<string, string>();
  let full = false;
  using fixture = setup({
    phoneDrafts: {
      read: (id) => text.get(id) ?? null,
      write(id, value) {
        if (full) throw new Error("Full");
        text.set(id, value);
      },
    },
  });
  full = true;
  await fixture.move();
  await screen.findByText(/phone draft could not be saved/);
  expect(fixture.input("Source").value).toContain("Move me");
  expect(fixture.input("Destination").value).toBe("Existing draft");
});

it("keeps the destination on a tab quota failure during Undo", async () => {
  let full = false;
  const tab = browserWindowState(
    () => null,
    () => {
      if (full) throw new Error("Tab full");
    },
  );
  using fixture = setup({ save: async () => tab.save(() => toSnapshot(fixture.root)) });
  await fixture.move();
  await screen.findByText("Draft moved");
  full = true;
  await fixture.user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Tab full");
  expect(fixture.input("Destination").value).toContain("Move me");
  expect(fixture.input("Source").value).toContain("Move me");
});

it("leaves both original drafts intact when the destination save fails", async () => {
  using fixture = setup({
    save: async () => {
      throw new Error("Disk full");
    },
  });
  const source = toSnapshot(fixture.source.composerStore.draftStore);
  const destination = toSnapshot(fixture.destination.composerStore.draftStore);
  await fixture.move();
  await screen.findByText("Disk full");
  expect(toSnapshot(fixture.source.composerStore.draftStore)).toEqual(source);
  expect(toSnapshot(fixture.destination.composerStore.draftStore)).toEqual(destination);
  expect(fixture.prompt).not.toHaveBeenCalled();
});

it.each(["Source", "Destination"])(
  "retains concurrent %s edits while destination persistence is pending",
  async (label) => {
    const save = deferred();
    using fixture = setup({ save: () => save.promise });
    await fixture.move();
    await waitFor(() => expect(fixture.snapshots).toHaveLength(1));
    expect(fixture.input("Source").value).toContain("Move me");
    fireEvent.change(fixture.input(label), {
      target: { value: `${fixture.input(label).value} NEW EDIT` },
    });
    await act(async () => save.resolve());
    await screen.findByText(/The destination was saved and the source was kept/);
    expect(fixture.input(label).value).toContain("NEW EDIT");
    expect(fixture.input("Source").value).toContain("Move me");
  },
);

it.each(["Source", "Destination"])(
  "refuses Undo rather than overwriting later %s edits",
  async (label) => {
    using fixture = setup();
    await fixture.move();
    await screen.findByText("Draft moved");
    fireEvent.change(fixture.input(label), { target: { value: "Later draft" } });
    const source = toSnapshot(fixture.source.composerStore.draftStore);
    const destination = toSnapshot(fixture.destination.composerStore.draftStore);
    await fixture.user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText(/Cannot undo because a draft changed/);
    expect(toSnapshot(fixture.source.composerStore.draftStore)).toEqual(source);
    expect(toSnapshot(fixture.destination.composerStore.draftStore)).toEqual(destination);
  },
);

it("retains the saved destination if source restoration cannot be persisted during Undo", async () => {
  let saves = 0;
  using fixture = setup({
    save: async () => {
      if (++saves === 3) throw new Error("Undo disk full");
    },
  });
  await fixture.move();
  await screen.findByText("Draft moved");
  await fixture.user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText("Undo disk full");
  expect(fixture.input("Source").value).toContain("Move me");
  expect(fixture.input("Destination").value).toContain("Move me");
  expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(image);
});

it("warns about failed source cleanup only after the destination is durably saved", async () => {
  let saves = 0;
  using fixture = setup({
    save: async () => {
      if (++saves === 2) throw new Error("Cleanup disk full");
    },
  });
  await fixture.move();
  await screen.findByText(/Destination saved. Source cleanup could not be saved/);
  expect(fixture.input("Destination").value).toContain("Move me");
  expect(screen.getByRole("button", { name: "Undo" })).toBeDefined();
});

it("moves an attachment-only draft without adding a spurious blank line", async () => {
  using fixture = setup();
  fireEvent.change(fixture.input("Source"), { target: { value: "" } });
  await fixture.move();
  await screen.findByText("Draft moved");
  expect(fixture.input("Destination").value).toBe("Existing draft");
  expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(image);
  expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(
    annotation,
  );
  expect(fixture.source.composerStore.draftStore.submissionAttachments).toEqual([]);
});

it("keeps concurrent destination edits made while Undo is saving the restored source", async () => {
  const restoration = deferred();
  let saves = 0;
  using fixture = setup({
    save: async () => {
      if (++saves === 3) await restoration.promise;
    },
  });
  await fixture.move();
  await screen.findByText("Draft moved");
  await fixture.user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(saves).toBe(3));
  fireEvent.change(fixture.input("Destination"), { target: { value: "Edited during Undo" } });
  await act(async () => restoration.resolve());
  await screen.findByText(/A draft changed during Undo/);
  expect(fixture.input("Destination").value).toBe("Edited during Undo");
  expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(image);
  expect(fixture.input("Source").value).toContain("Move me");
});

it("dismisses the destination picker without moving or saving anything", async () => {
  using fixture = setup();
  fireEvent.contextMenu(fixture.input("Source"));
  await screen.findByRole("dialog", { name: "Move draft to session" });
  await fixture.user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Move draft to session" })).toBeNull();
  expect(fixture.input("Source").value).toContain("Move me");
  expect(fixture.input("Destination").value).toBe("Existing draft");
  expect(fixture.snapshots).toHaveLength(0);
});

describe("forward from the queued-message editor", () => {
  it("reuses the move picker, carries edited text and every attachment, withdraws before moving, and leaves the source composer alone", async () => {
    const gate = deferred();
    using fixture = setup({ queued: true, withdraw: () => gate.promise });
    const source = toSnapshot(fixture.source.composerStore.draftStore);
    const editor = await fixture.editQueue();
    fireEvent.change(editor, { target: { value: "Edited for the destination" } });
    await fixture.forwardQueue();
    expect(fixture.withdraw).toHaveBeenCalledExactlyOnceWith(
      { sessionId: sourceId, partId: fixture.queued.queuedInput!.itemId },
      expect.any(Object),
    );
    expect(fixture.input("Destination").value).toBe("Existing draft");
    expect(
      await fixture.source.chatStore.forwardQueuedPrompt(
        fixture.source.chatStore.queuedPrompts[0]!,
        "Duplicate",
        {
          kind: "project-session",
          sessionId: destinationId,
        },
      ),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Saving…" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    await act(async () => gate.resolve());
    await screen.findByText("Open in the destination for review. Nothing was sent.");
    expect(fixture.source.chatStore.queuedPrompts).toEqual([]);
    expect(fixture.input("Destination").value).toBe("Existing draft\n\nEdited for the destination");
    expect(fixture.destination.composerStore.draftStore.submissionAttachments).toEqual([
      { kind: "text", name: "Existing context", text: "Keep me" },
      image,
      note,
      context,
      annotation,
    ]);
    expect(toSnapshot(fixture.source.composerStore.draftStore)).toEqual(source);
    expect(fixture.withdraw).toHaveBeenCalledOnce();
    expect(fixture.updateQueued).not.toHaveBeenCalled();
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("cancels only the picker, retains edits and attachments, then saves through the unchanged edit path", async () => {
    using fixture = setup({ queued: true });
    const editor = await fixture.editQueue();
    fireEvent.change(editor, { target: { value: "Still here" } });
    await fixture.user.click(screen.getByRole("button", { name: "Forward to another session" }));
    await fixture.user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Forward to another session" })).toBeNull();
    expect(editor.value).toBe("Still here");
    expect(fixture.withdraw).not.toHaveBeenCalled();
    expect(fixture.snapshots).toHaveLength(0);
    await fixture.user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fixture.updateQueued).toHaveBeenCalledOnce());
    expect(fixture.source.chatStore.queuedPrompts[0]).toMatchObject({
      text: "Still here",
      attachments: [image, note, annotation, context],
    });
    expect(fixture.input("Destination").value).toBe("Existing draft");
  });

  it("keeps the original queue, edited text and both composers on withdrawal failure", async () => {
    using fixture = setup({
      queued: true,
      withdraw: async () => {
        throw new Error("Queue unavailable");
      },
    });
    const source = toSnapshot(fixture.source.composerStore.draftStore);
    const target = toSnapshot(fixture.destination.composerStore.draftStore);
    const editor = await fixture.editQueue();
    fireEvent.change(editor, { target: { value: "Retry these edits" } });
    await fixture.forwardQueue();
    await screen.findByRole("alert");
    expect(editor.value).toBe("Retry these edits");
    expect(fixture.source.chatStore.queuedPrompts[0]).toMatchObject({
      text: "Wrong queue",
      attachments: fixture.queued.queuedInput!.attachments,
    });
    expect(toSnapshot(fixture.source.composerStore.draftStore)).toEqual(source);
    expect(toSnapshot(fixture.destination.composerStore.draftStore)).toEqual(target);
    expect(fixture.snapshots).toHaveLength(1);
    expect(fixture.snapshots[0]?.children?.draftMoveStore).toMatchObject({
      state: { recovery: { text: "Retry these edits" } },
    });
    expect(toSnapshot(fixture.root.draftMoveStore)?.state?.recovery).toMatchObject({
      text: "Retry these edits",
    });
  });

  it("retains an editor whose source was consumed while the picker was open, without forwarding it", async () => {
    using fixture = setup({ queued: true });
    const editor = await fixture.editQueue();
    const selected = fixture.source.chatStore.queuedPrompts[0]!;
    fireEvent.change(editor, { target: { value: "Keep my edits" } });
    await fixture.user.click(screen.getByRole("button", { name: "Forward to another session" }));
    act(() => fixture.publishQueued([]));
    expect(screen.getByText(/no longer queued/)).toBeDefined();
    expect(editor.value).toBe("Keep my edits");
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    await expect(
      fixture.source.chatStore.forwardQueuedPrompt(selected, "Keep my edits", {
        kind: "project-session",
        sessionId: destinationId,
      }),
    ).rejects.toThrow("no longer available");
    expect(fixture.withdraw).not.toHaveBeenCalled();
    expect(fixture.input("Destination").value).toBe("Existing draft");
  });

  it("retains the editor when runtime consumption wins after withdrawal starts", async () => {
    const gate = deferred();
    using fixture = setup({ queued: true, withdraw: () => gate.promise });
    const editor = await fixture.editQueue();
    fireEvent.change(editor, { target: { value: "Race edits" } });
    await fixture.forwardQueue();
    act(() => fixture.publishQueued([]));
    await act(async () => gate.reject(new Error("That message was already consumed")));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That message was already consumed",
    );
    expect(editor.value).toBe("Race edits");
    expect(fixture.input("Destination").value).toBe("Existing draft");
    expect(fixture.snapshots).toHaveLength(1);
    expect(fixture.snapshots[0]?.children?.draftMoveStore).toMatchObject({
      state: { recovery: { text: "Race edits" } },
    });
    expect(toSnapshot(fixture.root.draftMoveStore)?.state?.recovery).toMatchObject({
      text: "Race edits",
    });
  });

  it("rejects source/destination restrictions and attachment limits before withdrawal", async () => {
    using fixture = setup({ queued: true });
    const chat = fixture.source.chatStore;
    await expect(
      chat.forwardQueuedPrompt(chat.queuedPrompts[0]!, "Edited", {
        kind: "project-session",
        sessionId: sourceId,
      }),
    ).rejects.toThrow("another editable session");
    fixture.destination.composerStore.draftStore.appendAttachments(
      Array.from({ length: 20 }, (_, i) => ({ kind: "text", name: `Extra ${i}`, text: "Keep" })),
    );
    await expect(
      chat.forwardQueuedPrompt(chat.queuedPrompts[0]!, "Edited", {
        kind: "project-session",
        sessionId: destinationId,
      }),
    ).rejects.toThrow("combined draft exceeds");
    act(() =>
      fixture.publishQueued([
        { ...fixture.queued, queuedInput: { ...fixture.queued.queuedInput!, command: "help" } },
      ]),
    );
    await expect(
      chat.forwardQueuedPrompt(chat.queuedPrompts[0]!, "Edited", {
        kind: "project-session",
        sessionId: destinationId,
      }),
    ).rejects.toThrow("no longer available");
    expect(fixture.withdraw).not.toHaveBeenCalled();
  });

  it("does not lose or requeue a withdrawn message when destination persistence fails", async () => {
    let saves = 0;
    using fixture = setup({
      queued: true,
      save: async () => {
        if (++saves === 2) throw new Error("Disk full");
      },
    });
    await fixture.editQueue();
    await fixture.forwardQueue();
    await screen.findByText(/kept in the destination draft, but could not be saved: Disk full/);
    expect(fixture.source.chatStore.queuedPrompts).toEqual([]);
    expect(fixture.input("Destination").value).toBe("Existing draft\n\nWrong queue");
    expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(
      image,
    );
    expect(fixture.withdraw).toHaveBeenCalledOnce();
    expect(fixture.prompt).not.toHaveBeenCalled();
  });

  it("does not withdraw without a durable recovery checkpoint", async () => {
    using fixture = setup({ queued: true, save: () => checkpoint(undefined) });
    await fixture.editQueue();
    await fixture.forwardQueue();
    expect((await screen.findByRole("alert")).textContent).toMatch(/saving is disabled/);
    expect(fixture.withdraw).not.toHaveBeenCalled();
    expect(fixture.source.chatStore.queuedPrompts).toHaveLength(1);
  });

  it.each(["retired", "replaced", "editing", "importing", "over-limit"] as const)(
    "offers one complete manual recovery if the destination is %s during withdrawal",
    async (change) => {
      const gate = deferred();
      using fixture = setup({ queued: true, withdraw: () => gate.promise });
      const editor = await fixture.editQueue();
      fireEvent.change(editor, { target: { value: "My edits" } });
      await fixture.forwardQueue();
      await waitFor(() => expect(fixture.withdraw).toHaveBeenCalledOnce());
      const target = fixture.destination.composerStore.draftStore;
      act(() => {
        if (change === "retired" || change === "replaced") {
          fixture.root.sessionRegistry.removeSession(destinationId);
          if (change === "replaced") fixture.root.sessionRegistry.load(destinationId, "/project");
        } else if (change === "editing")
          fixture.destination.composerStore.deliveryStore.editingEntryId = "edited";
        else if (change === "importing") target.pendingImageImports++;
        else
          target.appendAttachments(
            Array.from({ length: 18 }, (_, i) => ({
              kind: "text",
              name: String(i),
              text: "retain",
            })),
          );
      });
      await act(async () => gate.resolve());
      const recover = await screen.findByRole("button", { name: "Restore here" });
      const current =
        fixture.root.sessionRegistry.peekSession(destinationId)?.conversationSessionStore
          .composerStore.draftStore;
      expect(current?.text ?? "").not.toContain("My edits");
      expect(fixture.input("Source").value).not.toContain("My edits");
      await fixture.user.click(recover);
      await waitFor(() => expect(fixture.input("Source").value).toContain("My edits"));
      const draft = fixture.source.composerStore.draftStore;
      expect(draft.text.split("My edits")).toHaveLength(2);
      expect(draft.submissionAttachments.filter((a) => a.kind === "image")).toHaveLength(2);
      expect(toSnapshot(fixture.root.draftMoveStore)?.state?.recovery).toBeUndefined();
      expect(fixture.withdraw).toHaveBeenCalledOnce();
      expect(fixture.prompt).not.toHaveBeenCalled();
    },
  );

  it("retains a recoverable snapshot if retirement precedes the destination save acknowledgement", async () => {
    const save = deferred();
    let saves = 0;
    using f = setup({
      queued: true,
      save: async () => {
        if (++saves === 2) await save.promise;
      },
    });
    await f.editQueue();
    await f.forwardQueue();
    await waitFor(() => expect(saves).toBe(2));
    act(() => f.root.sessionRegistry.removeSession(destinationId));
    // A pagehide at this point must not overwrite the only durable copy with an empty document.
    const atShutdown = toSnapshot(f.root);
    await act(async () => save.resolve());
    expect(atShutdown?.children?.draftMoveStore).toMatchObject({
      state: { recovery: { text: "Wrong queue", attachments: f.queued.queuedInput!.attachments } },
    });
    expect(await screen.findByRole("button", { name: "Restore here" })).toBeDefined();
    expect(f.withdraw).toHaveBeenCalledOnce();
    expect(f.prompt).not.toHaveBeenCalled();
  });

  it("appends exactly once to the edited destination after the withdrawal", async () => {
    const gate = deferred();
    using f = setup({ queued: true, withdraw: () => gate.promise });
    await f.editQueue();
    await f.forwardQueue();
    await waitFor(() => expect(f.withdraw).toHaveBeenCalledOnce());
    act(() => f.destination.composerStore.draftStore.setText("Newer text"));
    await act(async () => gate.resolve());
    await screen.findByText(/Open in the destination for review/);
    expect(f.input("Destination").value).toBe("Newer text\n\nWrong queue");
    expect(f.snapshots.at(-1)?.children?.draftMoveStore).not.toHaveProperty("state.recovery.text");
    expect(f.withdraw).toHaveBeenCalledOnce();
    expect(f.prompt).not.toHaveBeenCalled();
  });

  it("does not withdraw a changed source while the recovery checkpoint is being saved", async () => {
    const gate = deferred();
    using f = setup({ queued: true, save: () => gate.promise });
    await f.editQueue();
    await f.forwardQueue();
    act(() =>
      f.publishQueued([
        {
          ...f.queued,
          text: "Changed",
          queuedInput: { ...f.queued.queuedInput!, text: "Changed" },
        },
      ]),
    );
    await act(async () => gate.resolve());
    await screen.findByRole("alert");
    expect(f.withdraw).not.toHaveBeenCalled();
    expect(f.source.chatStore.queuedPrompts[0]?.text).toBe("Changed");
  });

  describe("phone forwarding", () => {
    const phoneDrafts = phoneDraftStorage("test-account");
    const tab = () =>
      browserWindowState(
        () => sessionStorage.getItem("test-tab"),
        (text) => sessionStorage.setItem("test-tab", text),
      );
    afterEach(() => {
      phoneDrafts.write(sourceId, "");
      phoneDrafts.write(destinationId, "");
      sessionStorage.removeItem("test-tab");
    });

    function openPhone(withdraw?: () => Promise<void>) {
      const state = tab();
      const persist = () => state.save(() => toSnapshot(f.root));
      const f = setup({
        queued: !!withdraw,
        withdraw,
        phoneDrafts,
        snapshot: state.snapshot && browserInitialSnapshot(state.snapshot, true),
        save: async () => persist(),
      });
      // As in browser-main, a later snapshot (not just the explicit checkpoint)
      // must preserve whichever owner has the draft.
      const stop = onSnapshot(f.root, persist);
      return {
        ...f,
        [Symbol.dispose]() {
          stop();
          f[Symbol.dispose]();
        },
      };
    }

    it.each(["forward", "restore"] as const)(
      "persists one edited phone draft across reload on %s",
      async (operation) => {
        const gate = deferred();
        const recover = operation === "restore";
        const id = recover ? sourceId : destinationId;
        let expected: string;
        {
          using first = openPhone(() => gate.promise);
          const editor = await first.editQueue();
          fireEvent.change(editor, { target: { value: "Edited on phone" } });
          await first.forwardQueue();
          await waitFor(() => expect(first.withdraw).toHaveBeenCalledOnce());
          expect(phoneDrafts.read(destinationId)).toBe("Existing draft");
          expected = phoneDrafts.read(id) + "\n\nEdited on phone";
          if (recover) {
            act(() => first.publishQueued([]));
            await act(async () =>
              gate.reject(new ClientError("rejected", "withdraw", "Metadata write failed", "")),
            );
            await screen.findByRole("alert");
          } else await act(async () => gate.resolve());
          expect(first.prompt).not.toHaveBeenCalled();
          expect(first.withdraw).toHaveBeenCalledOnce();
        }
        if (recover) {
          using retry = openPhone();
          act(() => retry.root.draftMoveStore.offerRecovery());
          expect(phoneDrafts.read(id)).not.toContain("Edited on phone");
          await retry.user.click(screen.getByRole("button", { name: "Restore here" }));
          expect(retry.prompt).not.toHaveBeenCalled();
          expect(retry.withdraw).not.toHaveBeenCalled();
        }
        expect(phoneDrafts.read(id)).toBe(expected);
        expect(tab().snapshot?.children?.draftMoveStore).not.toHaveProperty("state.recovery.text");
        using reloaded = openPhone();
        const draft = (recover ? reloaded.source : reloaded.destination).composerStore.draftStore;
        expect(draft.text).toBe(expected);
        expect(draft.submissionAttachments.filter((a) => a.kind === "image")).toHaveLength(
          recover ? 2 : 1,
        );
        expect(draft.submissionAttachments).toEqual(expect.arrayContaining([image, note, context]));
        act(() => reloaded.root.draftMoveStore.offerRecovery());
        expect(screen.queryByRole("button", { name: "Restore here" })).toBeNull();
        expect(reloaded.withdraw).not.toHaveBeenCalled();
        expect(reloaded.prompt).not.toHaveBeenCalled();
      },
    );

    it("retains recovery after a failed phone write, including a failed Restore here", async () => {
      using f = openPhone(async () => {});
      await f.editQueue();
      {
        using blocked = vi.spyOn(phoneDrafts, "write").mockImplementation(() => {
          throw new Error("Phone full");
        });
        await f.forwardQueue();
        const retry = await screen.findByRole("button", { name: "Restore here" });
        const original = phoneDrafts.read(sourceId);
        await f.user.click(retry);
        expect(blocked).toHaveBeenCalledWith(sourceId, original + "\n\nWrong queue");
        expect(f.input("Source").value).toBe(original);
        expect(f.input("Destination").value).toBe("Existing draft");
        expect(tab().snapshot?.children?.draftMoveStore).toMatchObject({
          state: {
            recovery: { text: "Wrong queue", attachments: f.queued.queuedInput!.attachments },
          },
        });
      }
      await f.user.click(screen.getByRole("button", { name: "Restore here" }));
      expect(phoneDrafts.read(sourceId)?.split("Wrong queue")).toHaveLength(2);
      expect(f.withdraw).toHaveBeenCalledOnce();
      expect(f.prompt).not.toHaveBeenCalled();
    });

    it.each(["unchanged", "other tab", "local edit"])(
      "keeps recovery on tab quota failure with %s",
      async (change) => {
        const gate = deferred();
        let saves = 0;
        using f = setup({
          queued: true,
          phoneDrafts,
          save: async () => {
            if (++saves === 2) await gate.promise;
          },
        });
        await f.editQueue();
        await f.forwardQueue();
        await waitFor(() => expect(saves).toBe(2));
        expect(phoneDrafts.read(destinationId)).toBe("Existing draft\n\nWrong queue");
        if (change === "other tab") phoneDrafts.write(destinationId, "New work");
        if (change === "local edit")
          fireEvent.change(f.input("Destination"), { target: { value: "New work" } });
        await act(async () => gate.reject(new Error("Tab full")));
        expect(phoneDrafts.read(destinationId)).toBe(
          change === "unchanged" ? "Existing draft" : "New work",
        );
        if (change === "local edit") expect(f.input("Destination").value).toBe("New work");
        expect(toSnapshot(f.root.draftMoveStore)).toMatchObject({
          state: {
            recovery: { text: "Wrong queue", attachments: f.queued.queuedInput!.attachments },
          },
        });
        expect(screen.getByRole("button", { name: "Restore here" })).toBeDefined();
        expect(f.withdraw).toHaveBeenCalledOnce();
        expect(f.prompt).not.toHaveBeenCalled();
      },
    );
  });

  it("keeps edits after removal followed by a domain rejection, including the next snapshot and reload", async () => {
    const gate = deferred();
    const first = setup({ queued: true, withdraw: () => gate.promise });
    const editor = await first.editQueue();
    fireEvent.change(editor, { target: { value: "Edited before removal" } });
    await first.forwardQueue();
    await waitFor(() => expect(first.withdraw).toHaveBeenCalledOnce());
    act(() => first.publishQueued([]));
    await act(async () =>
      gate.reject(new ClientError("rejected", "withdraw", "Could not save recovery metadata", "")),
    );
    await screen.findByRole("alert");
    expect(first.source.chatStore.queuedPrompts).toEqual([]);
    const snapshot: StoreSnapshot = JSON.parse(JSON.stringify(toSnapshot(first.root)));
    first[Symbol.dispose]();
    using restored = setup({ snapshot });
    act(() => restored.root.draftMoveStore.offerRecovery());
    expect(restored.input("Destination").value).toBe("Existing draft");
    expect(restored.input("Source").value).not.toContain("Edited before removal");
    await restored.user.click(screen.getByRole("button", { name: "Restore here" }));
    expect(restored.input("Source").value.split("Edited before removal")).toHaveLength(2);
    expect(
      restored.source.composerStore.draftStore.submissionAttachments.filter(
        (a) => a.kind === "image",
      ),
    ).toHaveLength(2);
    expect(restored.withdraw).not.toHaveBeenCalled();
    expect(restored.prompt).not.toHaveBeenCalled();
  });

  it("rejects an identical successor inheriting the selected display ID during the checkpoint", async () => {
    const gate = deferred();
    using f = setup({ queued: true, save: () => gate.promise });
    const next = queuePart(2, "Wrong queue", {
      attachments: f.queued.queuedInput!.attachments,
      turnId: destinationId,
    });
    act(() =>
      f.publishQueued([
        { ...f.queued, queuedInput: { ...f.queued.queuedInput!, turnId: sourceId } },
        next,
      ]),
    );
    await f.user.click(
      screen.getAllByRole("button", { name: "Edit queued prompt: Wrong queue" })[0]!,
    );
    await f.forwardQueue();
    await waitFor(() => expect(f.snapshots).toHaveLength(1));
    act(() => f.publishQueued([{ ...next, id: f.queued.id }]));
    await act(async () => gate.resolve());
    expect(f.withdraw).not.toHaveBeenCalled();
    expect(f.source.chatStore.queuedPrompts[0]?.itemId).toBe(next.queuedInput!.itemId);
    expect(f.input("Destination").value).toBe("Existing draft");
  });

  it("retains a manual copy, not an automatic delivery, on an uncertain withdrawal", async () => {
    using f = setup({
      queued: true,
      withdraw: async () => {
        throw new ClientError("transport", "withdraw", "Lost connection", "");
      },
    });
    await f.editQueue();
    await f.forwardQueue();
    await screen.findByRole("button", { name: "Restore here" });
    expect(f.input("Destination").value).toBe("Existing draft");
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.withdraw).toHaveBeenCalledOnce();
  });

  it("recovers an interrupted withdrawal from the window snapshot without replay", async () => {
    const gate = deferred();
    const first = setup({ queued: true, withdraw: () => gate.promise });
    const editor = await first.editQueue();
    fireEvent.change(editor, { target: { value: "Interrupted edits" } });
    await first.forwardQueue();
    await waitFor(() => expect(first.withdraw).toHaveBeenCalledOnce());
    const snapshot: StoreSnapshot = JSON.parse(JSON.stringify(first.snapshots[0]));
    first[Symbol.dispose]();
    using restored = setup({ snapshot });
    act(() => restored.root.draftMoveStore.offerRecovery());
    expect(restored.input("Destination").value).toBe("Existing draft");
    await restored.user.click(await screen.findByRole("button", { name: "Restore here" }));
    expect(restored.input("Source").value).toContain("Interrupted edits");
    expect(restored.withdraw).not.toHaveBeenCalled();
    expect(restored.prompt).not.toHaveBeenCalled();
  });

  it("forwards an attachments-only edit without substituting the composer draft", async () => {
    using fixture = setup({ queued: true });
    const editor = await fixture.editQueue();
    fireEvent.change(editor, { target: { value: "" } });
    await fixture.forwardQueue();
    await screen.findByText("Open in the destination for review. Nothing was sent.");
    expect(fixture.input("Destination").value).toBe("Existing draft");
    expect(fixture.destination.composerStore.draftStore.submissionAttachments).toContainEqual(
      image,
    );
    expect(fixture.source.chatStore.queuedPrompts).toEqual([]);
  });
});

it("rejects over-limit merges without truncating or clearing either draft", async () => {
  using fixture = setup({
    attachments: Array.from({ length: 20 }, (_, i) => ({
      kind: "text",
      name: `File ${i}`,
      text: "Keep",
    })),
  });
  await fixture.move();
  await screen.findByText(/combined draft exceeds/);
  expect(fixture.source.composerStore.draftStore.attachments).toHaveLength(20);
  expect(fixture.input("Source").value).toContain("Move me");
  expect(fixture.input("Destination").value).toBe("Existing draft");
  expect(fixture.snapshots).toHaveLength(0);
});
