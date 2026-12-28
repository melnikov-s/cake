/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import {
  originalUserPart,
  queuedUserPart,
  renderConversationSession,
  workingAssistantPart,
} from "./conversation-session-workflow-fixture";
import { inMessage } from "./message-queries";

afterEach(cleanup);

// Keyboard-driven cases below prove form-to-service routing only, not native
// focus, typing, or keyboard capture. Electron owns those browser contracts.
describe.each(["project", "cake-chat"] as const)("%s shared conversation lifecycle", (profile) => {
  it("queues a busy Enter send first, then repeated Enter steers it and finally sends it now", async () => {
    const turnId = TurnId.make("10000000-0000-4000-8000-000000000001");
    const queued = queuedUserPart("Correction", turnId);
    // A permanent chat's own queue knows a message by its input, and Pi by its row.
    const partId = profile === "cake-chat" ? turnId : queued.id;
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => {
      fixture.publish({ parts: [workingAssistantPart, queued] });
      return turnId;
    });
    const steer = vi.fn<Client["sessionChats"]["steer"]>();
    const steerQueuedMessage = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () => {
      fixture.publish({ parts: [workingAssistantPart, { ...queued, deliveryState: "steering" }] });
      return { steering: [], followUp: [] };
    });
    const sendQueuedMessageNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>(async () => {
      fixture.publish({ parts: [workingAssistantPart] });
      return { steering: [], followUp: [] };
    });
    using fixture = renderConversationSession(
      profile,
      { sessionChats: { prompt, steer, steerQueuedMessage, sendQueuedMessageNow } },
      [workingAssistantPart],
    );
    expect(screen.getByRole("button", { name: "Stop" })).toBeDefined();
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
    await fixture.user.type(input, "Correction");
    await fixture.user.keyboard("{Enter}");
    await waitFor(() =>
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ sessionId: fixture.sessionId, text: "Correction" }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: "View queued message: Correction" }),
    ).toBeDefined();
    expect(steerQueuedMessage).not.toHaveBeenCalled();
    await fixture.user.keyboard("{Enter}");
    await waitFor(() =>
      expect(steerQueuedMessage).toHaveBeenCalledExactlyOnceWith(
        { sessionId: fixture.sessionId, partId },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Cancel steering: Correction" }),
    ).toBeDefined();
    expect(sendQueuedMessageNow).not.toHaveBeenCalled();
    await fixture.user.keyboard("{Enter}");
    await waitFor(() =>
      expect(sendQueuedMessageNow).toHaveBeenCalledExactlyOnceWith(
        { sessionId: fixture.sessionId, partId },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(prompt).toHaveBeenCalledOnce();
    expect(steer).not.toHaveBeenCalled();
  });

  it("leaves preexisting queue entries alone on empty Enter and routes explicit row actions", async () => {
    const first = queuedUserPart("First queued prompt");
    const later = {
      ...queuedUserPart("Later queued prompt"),
      id: "later-part",
      queuedInput: {
        itemId: "20000000-0000-4000-8000-000000000002",
        text: "Later queued prompt",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      },
    };
    const steerQueuedMessage = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () => {
      fixture.publish({
        parts: [workingAssistantPart, { ...first, deliveryState: "steering" }, later],
      });
      return { steering: [], followUp: [] };
    });
    const sendQueuedMessageNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>(async () => {
      fixture.publish({ parts: [workingAssistantPart, later] });
      return { steering: [], followUp: [] };
    });
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
    using fixture = renderConversationSession(
      profile,
      { sessionChats: { prompt, steerQueuedMessage, sendQueuedMessageNow } },
      [workingAssistantPart, first, later],
    );
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
    expect(input.value).toBe("");
    await fixture.user.click(input);
    await fixture.user.keyboard("{Enter}{Enter}");
    expect(steerQueuedMessage).not.toHaveBeenCalled();
    expect(sendQueuedMessageNow).not.toHaveBeenCalled();
    await fixture.user.click(
      screen.getByRole("button", { name: "Send now as steering: First queued prompt" }),
    );
    await waitFor(() =>
      expect(steerQueuedMessage).toHaveBeenCalledExactlyOnceWith(
        { sessionId: fixture.sessionId, partId: "queued-part" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(
      screen.getByRole("button", { name: "Cancel steering: First queued prompt" }),
    ).toBeDefined();
    expect(sendQueuedMessageNow).not.toHaveBeenCalled();
    await fixture.user.click(
      screen.getByRole("button", { name: "Stop and send now: First queued prompt" }),
    );
    await waitFor(() =>
      expect(sendQueuedMessageNow).toHaveBeenCalledExactlyOnceWith(
        { sessionId: fixture.sessionId, partId: "queued-part" },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(
      screen.queryByRole("button", { name: "View queued message: First queued prompt" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "View queued message: Later queued prompt" }),
    ).toBeDefined();
    expect(steerQueuedMessage).toHaveBeenCalledOnce();
    expect(prompt).not.toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("recovers from a failed stop and applies a live model command", async () => {
    const stoppedAssistant = { ...workingAssistantPart, status: "complete" as const };
    const abort = vi
      .fn<Client["sessionChats"]["abort"]>()
      .mockRejectedValueOnce(new Error("Runtime could not stop"))
      .mockImplementationOnce(async () => {
        fixture.publish({ streaming: false, parts: [originalUserPart, stoppedAssistant] });
      });
    const setModel = vi.fn<Client["sessionChats"]["setModel"]>(async ({ provider, modelId }) => {
      fixture.publish({ model: { provider, id: modelId, name: "GPT-5" } });
    });
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
    using fixture = renderConversationSession(profile, {
      sessionChats: { abort, setModel, prompt },
    });
    const input = () =>
      screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });

    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Runtime could not stop")).toBeDefined();
    expect(abort).toHaveBeenCalledWith(
      { sessionId: fixture.sessionId, stop: { by: "user" } },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByRole("button", { name: "Stop" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Edit latest prompt" })).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    expect(abort).toHaveBeenCalledTimes(2);

    await fixture.user.type(input(), "/model openai/gpt-5");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Model configuration" }).textContent).toContain(
        "GPT-5",
      ),
    );
    expect(setModel).toHaveBeenCalledWith(
      { sessionId: fixture.sessionId, provider: "openai", modelId: "gpt-5" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(prompt).not.toHaveBeenCalled();
    expect(input().value).toBe("");
  });

  it("keeps an admitted queued prompt and composer draft intact through a failed popup save and retry", async () => {
    const queuedText = "Check the build";
    const updateQueuedMessage = vi
      .fn<Client["sessionChats"]["updateQueuedMessage"]>()
      .mockRejectedValueOnce(new Error("Queue edit unavailable"))
      .mockImplementationOnce(async ({ text }) => {
        fixture.publish({ parts: [workingAssistantPart, queuedUserPart(text)] });
        return { steering: [], followUp: [text] };
      });
    using fixture = renderConversationSession(profile, { sessionChats: { updateQueuedMessage } }, [
      workingAssistantPart,
      queuedUserPart(queuedText),
    ]);
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
    await fixture.user.type(input, "Unsent draft");
    await fixture.user.click(
      screen.getByRole("button", { name: `Edit queued prompt: ${queuedText}` }),
    );
    const popup = screen.getByRole("dialog", { name: "Queued message" });
    const editor = within(popup).getByRole<HTMLTextAreaElement>("textbox");
    await fixture.user.type(editor, " again");
    await fixture.user.click(within(popup).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Queue edit unavailable")).toBeDefined();
    expect(
      screen.getByRole("button", { name: `View queued message: ${queuedText}` }),
    ).toBeDefined();
    expect(input.value).toBe("Unsent draft");
    expect(editor.value).toBe("Check the build again");
    expect(updateQueuedMessage).toHaveBeenCalledWith(
      { sessionId: fixture.sessionId, partId: "queued-part", text: "Check the build again" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await fixture.user.click(within(popup).getByRole("button", { name: "Save" }));
    expect(
      screen.getByRole("button", { name: "View queued message: Check the build again" }),
    ).toBeDefined();
    expect(input.value).toBe("Unsent draft");
    expect(updateQueuedMessage).toHaveBeenCalledTimes(2);
    expect(within(popup).queryByRole("textbox")).toBeNull();
  });
});

it.each(["/fixture-command", "!pwd"])(
  "delivers command input without rewriting it (%s)",
  async (text) => {
    const postProcessPrompt = vi.fn(async () => ({ text: "Unexpected rewrite", comments: [] }));
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    using fixture = renderConversationSession("project", {
      sessionChats: { prompt },
      workspaces: { postProcessPrompt },
    });
    fixture.enablePostProcessing();
    const input = screen.getByRole("combobox", { name: fixture.inputLabel });
    await fixture.user.type(input, text);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ text }),
        expect.any(Object),
      ),
    );
    expect(postProcessPrompt).not.toHaveBeenCalled();
  },
);

it.each(["project", "cake-chat"] as const)(
  "cleans up a %s message and its comments, and keeps what the user said",
  async (profile) => {
    const postProcessPrompt = vi.fn<Client["workspaces"]["postProcessPrompt"]>(async () => ({
      text: "Turn on the merge queue.",
      comments: ["Call this a skill."],
    }));
    let turnId: TurnId | undefined;
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(
      async ({ clientId }) => (turnId = TurnId.make(clientId!)),
    );
    using fixture = renderConversationSession(profile, {
      sessionChats: { prompt },
      workspaces: { postProcessPrompt },
    });
    fixture.enablePostProcessing();
    act(() =>
      fixture.composer.draftStore.annotationDraft.add({
        messageId: "assistant-part",
        selectedText: "Working on the scale",
        startOffset: 0,
        endOffset: 20,
        contextBefore: "",
        contextAfter: "",
        comment: "um call this a scale",
      }),
    );
    await fixture.user.type(
      screen.getByRole("combobox", { name: fixture.inputLabel }),
      "um turn on the merge cube",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(postProcessPrompt).toHaveBeenCalledExactlyOnceWith(
      {
        sessionId: fixture.sessionId,
        text: "um turn on the merge cube",
        comments: [{ about: "Working on the scale", comment: "um call this a scale" }],
        recentMessages: [
          { from: "user", text: "Original prompt" },
          { from: "assistant", text: "Working on the prompt" },
        ],
        ...(profile === "project" ? { directory: "/project" } : null),
      },
      { signal: expect.any(AbortSignal) },
    );
    const original = {
      text: "um turn on the merge cube",
      comments: [{ comment: "Call this a skill.", original: "um call this a scale" }],
    };
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Turn on the merge queue.",
      original,
      attachments: [
        {
          kind: "annotation",
          annotations: [{ selectedText: "Working on the scale", comment: "Call this a skill." }],
        },
      ],
    });
    fixture.publish({
      streaming: false,
      parts: [
        originalUserPart,
        { ...workingAssistantPart, status: "complete" },
        {
          id: "cleaned-part",
          entryId: "cleaned-entry",
          turnId: turnId!,
          kind: "text",
          role: "user",
          text: "Turn on the merge queue.",
          status: "complete",
          original,
        },
      ],
    });
    // The first message was sent as written, so it has nothing to show.
    await fixture.user.click(await screen.findByRole("button", { name: "Show original" }));
    const shown = await screen.findByRole("dialog", { name: "Original message" });
    expect(within(shown).getByText("um turn on the merge cube")).toBeDefined();
    expect(within(shown).getByText("um call this a scale")).toBeDefined();
  },
);

it("gives back what the user said when a cleaned message cannot be sent", async () => {
  const prompt = vi
    .fn<Client["sessionChats"]["prompt"]>()
    .mockRejectedValue(new Error("Send unavailable"));
  using fixture = renderConversationSession("project", {
    sessionChats: { prompt },
    workspaces: {
      postProcessPrompt: async () => ({ text: "Turn on the merge queue.", comments: [] }),
    },
  });
  fixture.enablePostProcessing();
  const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
  await fixture.user.type(input, "um turn on the merge cube");
  await fixture.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(input.value).toBe("um turn on the merge cube"));
  expect(prompt).toHaveBeenCalledWith(
    expect.objectContaining({ text: "Turn on the merge queue." }),
    expect.any(Object),
  );
});

// Regular Pi permits transcript edits; permanent Durable Cake Chat does not.
it("retries an edited Project Session prompt", async () => {
  const stoppedAssistant = { ...workingAssistantPart, status: "complete" as const };
  const editMessage = vi
    .fn<Client["sessionChats"]["editMessage"]>()
    .mockRejectedValueOnce(new Error("Edit unavailable"))
    .mockImplementationOnce(async ({ text, clientId }) => {
      const turnId = TurnId.make(clientId!);
      fixture.publish({ parts: [{ ...originalUserPart, text, turnId }, stoppedAssistant] });
      return turnId;
    });
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
  const postProcessPrompt = vi.fn(async () => ({ text: "Unexpected rewrite", comments: [] }));
  using fixture = renderConversationSession("project", {
    sessionChats: { editMessage, prompt },
    workspaces: { postProcessPrompt },
  });
  fixture.enablePostProcessing();
  fixture.publish({ streaming: false, parts: [originalUserPart, stoppedAssistant] });
  const input = () =>
    screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
  await fixture.user.click(screen.getByRole("button", { name: "Edit latest prompt" }));
  expect(input().value).toBe("Original prompt");
  await fixture.user.clear(input());
  await fixture.user.type(input(), "Edited prompt");
  await fixture.user.click(screen.getByRole("button", { name: "Save and regenerate" }));
  expect(await screen.findByText("Edit unavailable")).toBeDefined();
  expect(input().value).toBe("Edited prompt");
  expect(screen.getByText("Original prompt", inMessage)).toBeDefined();
  await fixture.user.click(screen.getByRole("button", { name: "Save and regenerate" }));
  await waitFor(() => expect(editMessage).toHaveBeenCalledTimes(2));
  expect(editMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sessionId: fixture.sessionId,
      entryId: "user-entry",
      text: "Edited prompt",
      attachments: [],
      responseMode: "text",
    }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(await screen.findByText("Edited prompt", inMessage)).toBeDefined();
  expect(input().value).toBe("");
  expect(screen.queryByText("Edit unavailable")).toBeNull();
  expect(postProcessPrompt).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
});
