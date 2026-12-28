import { describe, expect, it } from "vitest";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import { applyConversationSnapshot } from "../../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";

const user: UiPart = {
  id: "user-1",
  entryId: "user-entry",
  kind: "text",
  role: "user",
  text: "Question",
  status: "complete",
};
const assistant: Extract<UiPart, { kind: "text" }> = {
  id: "assistant-1",
  entryId: "assistant-entry",
  kind: "text",
  role: "assistant",
  text: "Answer",
  status: "complete",
};

function transcriptAdapter(parts: UiPart[]) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "session-1", projectPath: "/project" })],
  });
  const session = fixture.root.sessionRegistry.load("session-1", "/project");
  const publish = (nextParts: UiPart[]) => {
    applyConversationSnapshot(session.model, {
      sessionId: "session-1",
      sessionFile: "/project/session-1.jsonl",
      parts: nextParts,
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: nextParts.some((part) => part.kind === "text" && part.status === "streaming"),
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    });
  };
  publish(parts);
  fixture.root.navigationStore.selectProjectSession("session-1");
  fixture.root.projectWorkbenchStore.showLoadedSession("session-1");
  return {
    root: fixture.root,
    interaction: session.conversationSessionStore.chatStore.transcriptInteraction,
    publish,
    [Symbol.dispose]() {
      fixture[Symbol.dispose]();
    },
  };
}

// Native/control-adapter exceptions, not parallel renderer workflow coverage:
// openSession(messageId) is a control-protocol operation; selection methods are
// the native keyboard adapter. Keep real Root/catalog/navigation/Models and no
// fake parts callbacks or Store casts. Native key routing, focus and the real transcript list
// reveal are covered by message-keyboard-selection/message-navigation Electron
// suites, not by jsdom with invented geometry. Visible formatting/failure/retry
// lives in transcript-interaction-workflow; disclosure in chat-surface-workflow.
describe("Transcript native/control adapter integration", () => {
  it("resolves entry identities, invalidates saved anchors for repeated targets, and ignores unavailable messages", async () => {
    using fixture = transcriptAdapter([user, assistant]);
    const { interaction } = fixture;
    interaction.setTranscriptScrollPosition({ kind: "message", messageId: "user-1", offset: -20 });

    await expect(
      fixture.root.navigationStore.openSession("session-1", "assistant-entry"),
    ).resolves.toBe(true);
    expect(interaction.transcriptScrollPosition).toBeUndefined();
    expect(interaction.messageSelection).toMatchObject({
      messageId: "assistant-1",
      origin: "navigation",
      revision: 1,
    });
    interaction.setTranscriptScrollPosition({ kind: "bottom" });
    await expect(
      fixture.root.navigationStore.openSession("session-1", "assistant-1"),
    ).resolves.toBe(true);
    expect(interaction.transcriptScrollPosition).toBeUndefined();
    expect(interaction.messageSelection).toMatchObject({
      messageId: "assistant-1",
      origin: "navigation",
      revision: 2,
    });

    interaction.setTranscriptScrollPosition({ kind: "top" });
    await expect(
      fixture.root.navigationStore.openSession("session-1", "missing-entry"),
    ).resolves.toBe(false);
    expect(interaction.transcriptScrollPosition).toEqual({ kind: "top" });
    expect(interaction.messageSelection).toMatchObject({
      messageId: "assistant-1",
      origin: "navigation",
      revision: 2,
    });
  });

  it("records sends without clearing the selected message or saved reading anchor", () => {
    using fixture = transcriptAdapter([user, assistant]);
    const { interaction } = fixture;
    interaction.navigateToMessage("user-1");
    const selection = interaction.messageSelection;
    const position = { kind: "message" as const, messageId: "user-1", offset: -20 };
    interaction.setTranscriptScrollPosition(position);
    interaction.noteSentMessage();
    expect(interaction.sentMessageRevision).toBe(1);
    expect(interaction.messageSelection).toEqual(selection);
    expect(interaction.transcriptScrollPosition).toEqual(position);
    expect(interaction.bottomRequestRevision).toBe(0);

    interaction.returnToBottom();
    expect(interaction.messageSelection).toBeUndefined();
    expect(interaction.transcriptScrollPosition).toEqual({ kind: "bottom" });
    expect(interaction.bottomRequestRevision).toBe(1);
  });

  it("skips activity, empty assistant placeholders and everything the user sent", () => {
    const skipped: UiPart[] = [
      { ...user, id: "text" },
      { ...user, id: "attachment-only", text: "" },
      { ...user, id: "named", sender: { isCurrentUser: true, name: "Me" } },
      { id: "skill", kind: "skill", name: "review", content: "Review" },
      { ...assistant, id: "empty", text: "" },
      { id: "tool", kind: "tool", name: "read", input: "", state: "success" },
    ];
    using fixture = transcriptAdapter([{ ...assistant, id: "answer" }, ...skipped]);
    const store = fixture.interaction;
    expect(store.selectPreviousMessage()).toBe(true);
    expect(store.selectedMessageId).toBe("answer");
    store.selectNextMessage();
    expect(store.selectedMessageId).toBeUndefined();
    fixture.publish(skipped);
    expect(store.selectPreviousMessage()).toBe(false);
  });

  it("stops at user-role messages that agents and other people sent, except routine ones", () => {
    const request = {
      version: 1,
      messageId: "00000000-0000-4000-8000-000000000001",
      threadId: "00000000-0000-4000-8000-000000000002",
      sequence: 1,
      expectsResponse: true,
      sender: { sessionId: "other", title: "Worker", kind: "project-session" },
    } as const;
    using fixture = transcriptAdapter([
      { ...user, id: "agent", crossSession: request },
      { ...user, id: "routine", agentSource: { title: "Worker", href: "cake://session/other" } },
      { ...user, id: "person", sender: { isCurrentUser: false, name: "Sam" } },
      { ...user, id: "own" },
    ]);
    const store = fixture.interaction;
    store.selectPreviousMessage();
    expect(store.selectedMessageId).toBe("person");
    store.selectPreviousMessage();
    expect(store.selectedMessageId).toBe("agent");
  });

  it("continues keyboard selection from a linked activity between stops", () => {
    using fixture = transcriptAdapter([
      { ...assistant, id: "before" },
      { id: "tool", kind: "tool", name: "read", input: "", state: "success" },
      { ...assistant, id: "after" },
    ]);
    const store = fixture.interaction;
    store.navigateToMessage("tool");
    store.selectPreviousMessage();
    expect(store.selectedMessageId).toBe("before");
    store.navigateToMessage("tool");
    store.selectNextMessage();
    expect(store.selectedMessageId).toBe("after");
  });

  it("does not confuse a skill with its accompanying text when both settle", () => {
    const skill = (id: string): UiPart => ({
      id,
      kind: "skill",
      name: "review",
      content: "Review",
      renderKey: "input",
    });
    const text = (id: string): UiPart => ({ ...user, id, renderKey: "input" });
    using fixture = transcriptAdapter([skill("live-skill"), text("live-text")]);
    const store = fixture.interaction;
    store.navigateToMessage("live-text");
    fixture.publish([skill("settled-skill"), text("settled-text")]);
    expect(store.selectedMessageId).toBe("settled-text");
    store.navigateToMessage("settled-skill");
    fixture.publish([skill("resettled-skill"), text("resettled-text")]);
    expect(store.selectedMessageId).toBe("resettled-skill");
  });

  it.each(["assistant", "user", "skill"] as const)(
    "keeps a streamed %s selected when it settles under its entry id",
    (kind) => {
      const part = (id: string): UiPart =>
        kind === "skill"
          ? { id, kind, name: "review", content: "Review", renderKey: "turn-1" }
          : { ...assistant, id, role: kind, renderKey: "turn-1" };
      using fixture = transcriptAdapter([part("stream-1")]);
      const store = fixture.interaction;
      store.navigateToMessage("stream-1");
      expect(store.selectedMessageId).toBe("stream-1");
      const revision = store.messageSelection!.revision;
      fixture.publish([part("entry-1")]);
      expect(store.selectedMessageId).toBe("entry-1");
      expect(store.messageSelection!.revision).toBe(revision);
      fixture.publish([]);
      expect(store.selectedMessageId).toBeUndefined();
      expect(store.selectNextMessage()).toBe(false);
    },
  );
});
