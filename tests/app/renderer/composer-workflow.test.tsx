import { StoreProvider } from "r-state-tree/react";
/** @vitest-environment jsdom */
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { integrationSlashCommand } from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";
import { deliveryGate } from "./conversation-delivery-workflow-fixture";

const sessionId = "session-one";
const continuationTurnId = TurnId.make("10000000-0000-4000-8000-000000000003");
const source = {
  kind: "source" as const,
  name: "active.ts",
  location: { path: "src/active.ts", range: { start: { line: 1 }, end: { line: 2 } } },
};
const pastedText = (label: string) => `${label}\n${"attachment details\n".repeat(50)}`;
const textAttachment = (label: string) => ({
  kind: "text" as const,
  name: "Pasted text · 52 lines",
  text: pastedText(label),
});
async function pasteAttachment(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(input());
  await user.paste(pastedText(label));
}

async function renderComposer(
  client: TestClientOverrides = {},
  options: {
    editor?: boolean;
    streaming?: boolean;
    toolPrune?: boolean;
    commands?: Parameters<typeof integrationSlashCommand>[1][];
  } = {},
) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId, projectPath: "/project" })],
    client: {
      ...client,
      vscode: {
        open: async () => undefined,
        updateBounds: async () => undefined,
        updateAnnotations: async () => undefined,
        ...client.vscode,
      },
    },
  });
  const session = fixture.root.sessionRegistry.load(sessionId, "/project");
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  const model = fixture.models.projectConversation(sessionId, "/project");
  applyConversationUpdate(model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      sessionId,
      sessionFile: "/project/session.jsonl",
      parts: [
        {
          id: "assistant-1",
          entryId: "assistant-entry",
          kind: "text",
          role: "assistant",
          text: "Completed response",
          status: "complete",
        },
      ],
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: options.streaming ?? false,
      diagnostics: [],
      ...(options.commands ? { integration: "agent" } : null),
      ...(options.toolPrune === undefined
        ? null
        : { integration: "agent", integrationCapabilities: { toolPrune: options.toolPrune } }),
      commands: (options.commands ?? []).flatMap(
        (command) => integrationSlashCommand("agent", command) ?? [],
      ),
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    },
  });
  const presentation = fixture.root.projectWorkbenchStore.presentationStore;
  const selection = (path = "src/active.ts") =>
    presentation.receive({
      type: "embedded-editor-selection",
      workspacePath: "/project",
      path,
      startLine: 1,
      endLine: 2,
    });
  if (options.editor) {
    await presentation.embeddedEditorStore.show();
    selection();
  }
  const view = render(
    <StoreProvider store={fixture.root}>
      <Chat
        store={session.conversationSessionStore.chatStore}
        embedded
        composerFocusEnabled={false}
      />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    selectEditor(path: string) {
      act(() => selection(path));
    },
    annotateEditor(comment: string) {
      act(() =>
        presentation.receive({
          type: "embedded-editor-annotation-requested",
          workspacePath: "/project",
          path: "src/active.ts",
          startLine: 1,
          startColumn: 0,
          endLine: 2,
          endColumn: 5,
          selectedText: "return total;",
          contextBefore: "",
          contextAfter: "",
          comment,
        }),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
async function typeAndSend(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByRole("combobox", { name: "Message" }), text);
  await user.click(screen.getByRole("button", { name: "Send" }));
}
const input = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
afterEach(cleanup);

describe("Chat composer workflow", () => {
  it("pastes and sends both clipboard image and numbered text exactly once", async () => {
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
      TurnId.make("screenshot-paste"),
    );
    using composer = await renderComposer({ sessionChats: { prompt } });
    await composer.user.type(input(), "Review: ");
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
    const file = new File(
      [Uint8Array.from(atob(png), (char) => char.charCodeAt(0))],
      "Screenshot.png",
      { type: "image/png" },
    );
    fireEvent.paste(input(), {
      clipboardData: {
        getData: () => "1. Arrow\n   continued\n2. Stroke",
        files: [file],
        items: [],
      },
    });
    expect(input().value).toBe("Review: 1. Arrow\n   continued\n2. Stroke");
    await screen.findByRole("button", { name: "View Screenshot.png enlarged" });
    await composer.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]![0]).toMatchObject({
      text: "Review: 1. Arrow\n   continued\n2. Stroke",
      attachments: [{ kind: "image", data: png }],
    });
  });
  it("turns a large paste into a compact attachment without putting it in the message and retains the original text", async () => {
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => TurnId.make("pasted-input"));
    using composer = await renderComposer({ sessionChats: { prompt } });
    const log = "PRIVATE_PASTED_LOG\r\n" + "error details\n".repeat(50) + "  ";
    await composer.user.click(input());
    await composer.user.paste(log);
    expect(input().value).toBe("");
    expect(screen.getByRole("button", { name: /^Pasted text/ })).toBeTruthy();
    expect(screen.queryByText("PRIVATE_PASTED_LOG")).toBeNull();
    await typeAndSend(composer.user, "Research the attached log");
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Research the attached log",
      attachments: [{ kind: "text", text: log }],
    });
  });
  it("leaves a short paste as ordinary message text", async () => {
    using composer = await renderComposer();
    await composer.user.click(input());
    await composer.user.paste("Please research this");
    expect(input().value).toBe("Please research this");
    expect(screen.queryByRole("button", { name: /^Pasted text/ })).toBeNull();
  });
  it("restores consumed editor context on failure, then sends it once on retry", async () => {
    const prompt = vi
      .fn<Client["sessionChats"]["prompt"]>()
      .mockRejectedValueOnce(new Error("Send failed"))
      .mockResolvedValue(TurnId.make("10000000-0000-4000-8000-000000000001"));
    using fixture = await renderComposer({ sessionChats: { prompt } }, { editor: true });
    await typeAndSend(fixture.user, "Explain this");
    expect(await screen.findByText("Send failed")).toBeDefined();
    expect(input().value).toBe("Explain this");
    expect(screen.getByRole("button", { name: /Remove.*active.ts/ })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1]?.[0].attachments).toEqual([
      expect.objectContaining({ kind: "source", location: source.location }),
    ]);
    expect(screen.queryByRole("button", { name: /Remove.*active.ts/ })).toBeNull();
    await typeAndSend(fixture.user, "Next request");
    expect(prompt).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Next request", attachments: [] }),
      expect.any(Object),
    );
  });

  it("keeps the next draft and editor context, and adds the text of an in-flight send that fails", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<TurnId>((_resolve, fail) => {
      reject = fail;
    });
    const prompt = vi
      .fn<Client["sessionChats"]["prompt"]>()
      .mockReturnValueOnce(pending)
      .mockResolvedValue(TurnId.make("10000000-0000-4000-8000-000000000002"));
    using fixture = await renderComposer({ sessionChats: { prompt } }, { editor: true });
    await pasteAttachment(fixture.user, "sent");
    await typeAndSend(fixture.user, "First message");
    await fixture.user.type(input(), "Next message");
    await pasteAttachment(fixture.user, "next");
    fixture.selectEditor("src/next.ts");
    await act(async () => {
      reject(new Error("Send failed"));
      await pending.catch(() => undefined);
    });
    expect(await screen.findByText("Send failed")).toBeDefined();
    expect(input().value).toBe("Next message\n\nFirst message");
    expect(screen.getAllByRole("button", { name: /^Remove Pasted text/ })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Remove.*next.ts/ })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1]?.[0]).toMatchObject({
      text: "Next message\n\nFirst message",
      attachments: expect.arrayContaining([
        textAttachment("next"),
        textAttachment("sent"),
        expect.objectContaining({
          kind: "source",
          location: expect.objectContaining({ path: "src/next.ts" }),
        }),
      ]),
    });
  });

  it("sends the continuation and all attachments together after tool pruning, consuming them once", async () => {
    const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>(async () => ({
      sessionId,
    }));
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => continuationTurnId);
    using fixture = await renderComposer(
      {
        projectSessions: { toolPrune },
        sessionChats: { prompt },
      },
      { editor: true },
    );
    await pasteAttachment(fixture.user, "reference");
    await typeAndSend(fixture.user, "/toolprune Continue cleanly");
    await waitFor(() =>
      expect(toolPrune).toHaveBeenCalledWith(
        {
          sessionId,
          workingDirectory: "/project",
          entryId: "assistant-entry",
        },
        expect.any(Object),
      ),
    );
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Continue cleanly",
      attachments: [
        expect.objectContaining({ kind: "source", location: source.location }),
        textAttachment("reference"),
      ],
    });
    expect(input().value).toBe("");
    expect(screen.queryByRole("button", { name: /^Remove Pasted text/ })).toBeNull();
    await typeAndSend(fixture.user, "Next request");
    expect(prompt).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Next request", attachments: [] }),
      expect.any(Object),
    );
  });

  it.each([true, false])("prunes another agent's session only if it can: %s", async (can) => {
    const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>(async () => ({ sessionId }));
    using fixture = await renderComposer({ projectSessions: { toolPrune } }, { toolPrune: can });
    await typeAndSend(fixture.user, "/toolprune");
    await waitFor(() => expect(input().value).toBe(can ? "" : "/toolprune"));
    expect(toolPrune).toHaveBeenCalledTimes(can ? 1 : 0);
  });

  it("captures attachments while tool pruning is pending without consuming the next draft", async () => {
    const compacted = deliveryGate<{ sessionId: string }>();
    const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>(() => compacted.promise);
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => continuationTurnId);
    using fixture = await renderComposer({
      projectSessions: { toolPrune },
      sessionChats: { prompt },
    });
    await pasteAttachment(fixture.user, "sent");
    await typeAndSend(fixture.user, "/toolprune Review the log");
    expect(input().value).toBe("");
    expect(prompt).not.toHaveBeenCalled();
    await fixture.user.type(input(), "Next message");
    await pasteAttachment(fixture.user, "next");
    await act(async () => compacted.resolve({ sessionId }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Review the log",
      attachments: [textAttachment("sent")],
    });
    expect(input().value).toBe("Next message");
    expect(screen.getAllByRole("button", { name: /^Remove Pasted text/ })).toHaveLength(1);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(prompt.mock.calls[1]?.[0]).toMatchObject({
      text: "Next message",
      attachments: [textAttachment("next")],
    });
  });

  it("suggests an integration's slash commands and sends them to it, even when Cake has one with that name", async () => {
    const compact = vi.fn<Client["sessionChats"]["compact"]>(async () => undefined);
    const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>();
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => continuationTurnId);
    using fixture = await renderComposer(
      { sessionChats: { prompt, compact }, projectSessions: { toolPrune } },
      {
        commands: [
          { name: "review", description: "Review the current changes", argumentHint: "[path]" },
          { name: "compact", description: "Shorten this agent's own history" },
          { name: "toolprune" },
          { name: "release-notes", description: "Write release notes", kind: "skill" },
          { name: "not usable" },
        ],
      },
    );
    await fixture.user.type(input(), "/");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(4);
    expect(options[0]?.textContent).toContain("/review [path]");
    expect(options[0]?.textContent).toContain("Review the current changes");
    expect(options[0]?.textContent).toContain("agent");
    // Enter completes a skill, so that the user can say what it is for.
    await fixture.user.type(input(), "release{Enter}");
    expect(input().value).toBe("/release-notes ");
    expect(prompt).not.toHaveBeenCalled();
    await fixture.user.clear(input());
    for (const text of ["/compact now", "/toolprune"]) {
      prompt.mockClear();
      await typeAndSend(fixture.user, text);
      await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
      expect(prompt.mock.calls[0]?.[0]).toMatchObject({ text });
    }
    expect(compact).not.toHaveBeenCalled();
    expect(toolPrune).not.toHaveBeenCalled();
  });

  it("restores the whole command on compaction failure and sends its attachment once on retry", async () => {
    const toolPrune = vi
      .fn<Client["projectSessions"]["toolPrune"]>()
      .mockRejectedValueOnce(new Error("Navigation failed"))
      .mockResolvedValue({ sessionId });
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => continuationTurnId);
    using fixture = await renderComposer({
      projectSessions: { toolPrune },
      sessionChats: { prompt },
    });
    await pasteAttachment(fixture.user, "reference");
    await typeAndSend(fixture.user, "/toolprune Review the log");
    await waitFor(() => expect(input().value).toBe("/toolprune Review the log"));
    expect(screen.getAllByRole("button", { name: /^Remove Pasted text/ })).toHaveLength(1);
    expect(prompt).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Review the log",
      attachments: [textAttachment("reference")],
    });
  });

  it.each(["Wait for the current operation before tool pruning", "Navigation failed"])(
    "allows an ordinary human send after tool pruning rejects: %s",
    async (message) => {
      const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>(async () => {
        throw new Error(message);
      });
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => continuationTurnId);
      using fixture = await renderComposer({
        projectSessions: { toolPrune },
        sessionChats: { prompt },
      });
      await pasteAttachment(fixture.user, "kept attachment");
      await typeAndSend(fixture.user, "/toolprune Keep this draft");
      await waitFor(() => expect(input().value).toBe("/toolprune Keep this draft"));
      expect(screen.getAllByRole("button", { name: /^Remove Pasted text/ })).toHaveLength(1);
      expect(prompt).not.toHaveBeenCalled();
      await fixture.user.clear(input());
      await fixture.user.type(input(), "Ordinary human input");
      expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(false);
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
      expect(prompt.mock.calls[0]?.[0]).toMatchObject({
        text: "Ordinary human input",
        attachments: [textAttachment("kept attachment")],
      });
      expect(input().value).toBe("");
      expect(toolPrune).toHaveBeenCalledOnce();
    },
  );

  it("retries failed continuation admission with the attachment without compacting again", async () => {
    const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>(async () => ({
      sessionId,
    }));
    const prompt = vi
      .fn<Client["sessionChats"]["prompt"]>()
      .mockRejectedValueOnce(new Error("Admission failed"))
      .mockResolvedValue(continuationTurnId);
    using fixture = await renderComposer({
      projectSessions: { toolPrune },
      sessionChats: { prompt },
    });
    await pasteAttachment(fixture.user, "reference");
    await typeAndSend(fixture.user, "/toolprune Review the log");
    expect(await screen.findByText("Admission failed")).toBeDefined();
    expect(input().value).toBe("Review the log");
    expect(screen.getAllByRole("button", { name: /^Remove Pasted text/ })).toHaveLength(1);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(toolPrune).toHaveBeenCalledOnce();
    expect(prompt.mock.calls.map(([input]) => input.attachments)).toEqual([
      [textAttachment("reference")],
      [textAttachment("reference")],
    ]);
  });

  it("does not submit a captured continuation after the renderer cancels tool pruning", async () => {
    const compacted = deliveryGate<{ sessionId: string }>();
    const toolPrune = vi.fn<Client["projectSessions"]["toolPrune"]>(() => compacted.promise);
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
    const fixture = await renderComposer({
      projectSessions: { toolPrune },
      sessionChats: { prompt },
    });
    await pasteAttachment(fixture.user, "reference");
    await typeAndSend(fixture.user, "/toolprune Review the log");
    fixture[Symbol.dispose]();
    expect(toolPrune.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => compacted.resolve({ sessionId }));
    expect(prompt).not.toHaveBeenCalled();
  });

  it("replaces implicit editor context with an explicit note at the same range and reveals context when removed", async () => {
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    using fixture = await renderComposer({ sessionChats: { prompt } }, { editor: true });
    fixture.annotateEditor("Rounding?");
    await fixture.user.click(screen.getByRole("button", { name: /^src\/active\.ts/ }));
    expect(screen.getByText("Rounding?")).toBeDefined();
    expect(screen.getAllByRole("button", { name: /Remove.*active.ts/ })).toHaveLength(1);
    fixture.annotateEditor("Off by one?");
    expect(screen.queryByText("Rounding?")).toBeNull();
    expect(screen.getByText("Off by one?")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: /Remove.*active.ts/ }));
    expect(screen.queryByText("Off by one?")).toBeNull();
    expect(screen.getByRole("button", { name: /Remove.*active.ts/ })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: /Remove.*active.ts/ }));
    expect(screen.queryByRole("button", { name: /Remove.*active.ts/ })).toBeNull();
    fixture.selectEditor("src/active.ts");
    fixture.annotateEditor("Explain rounding");
    await typeAndSend(fixture.user, "Explain this");
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    expect(prompt.mock.calls[0]?.[0].attachments).toEqual([
      expect.objectContaining({
        kind: "source",
        comment: "Explain rounding",
        selectedText: "return total;",
        location: source.location,
      }),
    ]);
    expect(screen.queryByRole("button", { name: /Remove.*active.ts/ })).toBeNull();
  });

  // Sender-neutral queue policy and per-item steering cancellation are exercised
  // with the real runtime projection in prompt-queue-workflow.test.tsx.
});
