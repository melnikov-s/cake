import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Stream } from "effect";
import { observable } from "r-state-tree";
import { expect, it, vi } from "vitest";
import {
  TurnId,
  type ConversationSnapshot,
} from "../../../../src/contracts/conversations/conversation-data";
import type { Conversation } from "../../../../src/renderer/models/Conversation";
import {
  IDLE_TRANSCRIPT_BYTES,
  IDLE_TRANSCRIPT_LIMIT,
} from "../../../../src/renderer/observers/idle-transcripts";
import { createModelObserver, observeModels } from "../../../../src/renderer/observers/models";
import { applyConversationLifecycle } from "../../../../src/renderer/reducers/ConversationReducer";
import { applyDiscussionCatalogUpdate } from "../../../../src/renderer/reducers/DiscussionReducer";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";
import { observerClient, observerRuntime } from "./observer-test-runtime";

const transcript = (sessionId: string, texts = [`Transcript of ${sessionId}`]) =>
  ({
    sessionId,
    sessionFile: `/sessions/${sessionId}.jsonl`,
    parts: texts.map((text, index) => ({
      id: `answer-${index}`,
      entryId: `entry-${index}`,
      kind: "text",
      role: "assistant",
      text,
      status: "complete",
    })),
    historyCursor: "older",
    models: [],
    thinkingLevel: "high",
    availableThinkingLevels: ["high"],
    streaming: false,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  }) satisfies ConversationSnapshot;

/** Real observer and Stores; only the transport is replaced. */
function setup(options: { texts?: string[] } = {}) {
  const ids = Array.from({ length: IDLE_TRANSCRIPT_LIMIT + 6 }, (_, index) => `session-${index}`);
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: ids.map((sessionId) => sessionSummary({ sessionId, projectPath: "/project" })),
  });
  const observe = vi.fn(({ sessionId }: { sessionId: string }) =>
    Stream.succeed({
      _tag: "Snapshot" as const,
      revision: 1,
      snapshot: transcript(sessionId, options.texts),
    }).pipe(Stream.concat(Stream.never)),
  );
  const runtime = observerRuntime(
    observerClient({
      projects: { observeCatalog: () => Stream.never },
      automations: { observe: () => Stream.never },
      managedWorktrees: {
        observeCatalog: () => Stream.never,
        observeOperations: () => Stream.never,
      },
      projectSessions: { observeCatalog: () => Stream.never, observeSignals: () => Stream.never },
      cakeChats: {
        observeCatalog: () => Stream.never,
        observeEphemeralInstructions: () => Stream.never,
        observeControls: () => Stream.never,
        observeSideChats: () => Stream.never,
        observeSideChatMetadata: () => Stream.never,
      },
      conversations: { observe },
      discussionSessions: {
        observe: ({ parentSessionId, threadId }) =>
          Stream.succeed({
            _tag: "Snapshot" as const,
            revision: 1,
            snapshot: {
              identity: {
                _tag: "DiscussionSession" as const,
                sessionId: threadId,
                parentSessionId,
              },
              conversation: transcript(threadId),
            },
          }).pipe(Stream.concat(Stream.never)),
        observeCatalog: () => Stream.never,
        observeMetadata: () => Stream.never,
      },
      subagents: { observeMetadata: () => Stream.never },
      scheduledMessages: { observe: () => Stream.never },
    }),
  );
  return { ...fixture, ids, observe, runtime };
}

const read = async (model: Conversation) => {
  const release = model.retainTranscript();
  await vi.waitFor(() => expect(model.transcriptCurrent).toBe(true));
  return release;
};
const visit = async (model: Conversation) => (await read(model))();
const loaded = (models: readonly Conversation[]) => models.map((model) => model.parts.length > 0);

/** Observes conversations directly, so a test decides which sessions Cake keeps observing. */
function observeConversations(fixture: ReturnType<typeof setup>) {
  const observed = observable([...fixture.ids]);
  const observer = createModelObserver(fixture.runtime);
  observer.observe({
    projection: fixture.models,
    projectSessionCatalogQueries: () => [],
    cakeChatCatalogQueries: () => [],
    projectSessionTargets: () =>
      observed.map((sessionId) => ({ sessionId, workingDirectory: "/project" })),
    cakeChatTargets: () => [],
  });
  const models = fixture.ids.map((id) => fixture.models.projectConversation(id, "/project"));
  return { models, observed, stop: observer.stop };
}

it("frees the transcripts read longest ago and reopens one with its draft, position and history", async () => {
  using fixture = setup();
  const { root, models, ids } = fixture;
  const stop = observeModels(fixture.runtime, models, root);
  try {
    const open = async (id: string) => {
      const session = root.sessionRegistry.load(id, "/project");
      root.navigationStore.selectProjectSession(id);
      await visit(session.model);
      return session;
    };
    const first = await open(ids[0]!);
    const chat = first.conversationSessionStore.chatStore;
    const position = { kind: "message", messageId: "entry-0", offset: 12 } as const;
    chat.setDraft("Unsent");
    chat.transcriptInteraction.setTranscriptScrollPosition(position);
    applyConversationLifecycle(first.model, {
      _tag: "TurnSettled",
      sessionId: ids[0]!,
      turnId: TurnId.make(crypto.randomUUID()),
      outcome: "failed",
    });
    first.history.prepend(
      [{ id: "older", kind: "text", role: "user", text: "Older", status: "complete" }],
      "oldest",
    );
    for (const id of ids.slice(1)) await open(id);

    const conversations = ids.map((id) => models.findProjectConversation(id)!);
    // The newest is selected and four more stay observed, beyond the limit.
    expect(loaded(conversations)).toEqual(ids.map((_, index) => index > 0));
    expect(first.model.uiParts).toEqual([]);
    expect(first.hydrated).toBe(false);
    expect(first.turnActivity).toBe("error");
    expect(chat.draft).toBe("Unsent");

    const release = await read((await open(ids[0]!)).model);
    expect(first.model.uiParts.map((part) => part.id)).toEqual(["answer-0"]);
    expect(first.hydrated).toBe(true);
    expect(first.history.nextCursor).toBe("older");
    expect(chat.draft).toBe("Unsent");
    expect(chat.transcriptInteraction.transcriptScrollPosition).toEqual(position);
    expect(loaded(conversations)).toEqual(ids.map((_, index) => index !== 1));
    release();
  } finally {
    stop();
  }
});

it("leaves nothing in the session's Stores that holds a freed transcript", async () => {
  using fixture = setup();
  const { root, models, ids } = fixture;
  const stop = observeModels(fixture.runtime, models, root);
  setFlagsFromString("--expose-gc");
  const collectGarbage: () => void = runInNewContext("gc");
  try {
    const open = async (id: string) => {
      const session = root.sessionRegistry.load(id, "/project");
      root.navigationStore.selectProjectSession(id);
      await visit(session.model);
      // What a mounted transcript reads.
      return new WeakRef(session.conversationSessionStore.chatStore.transcriptParts[0]!);
    };
    const parts: WeakRef<object>[] = [];
    for (const id of ids) parts.push(await open(id));
    await vi.waitFor(() => {
      collectGarbage();
      expect(parts.map((part) => part.deref() !== undefined)).toEqual(
        ids.map((_, index) => index > 0),
      );
    });
  } finally {
    stop();
  }
});

it("keeps the transcript of an observed or visible session", async () => {
  using fixture = setup();
  const { models, observed, stop } = observeConversations(fixture);
  const recent = (_: unknown, index: number) => index >= models.length - IDLE_TRANSCRIPT_LIMIT;
  try {
    const release = await read(models[0]!);
    for (const model of models.slice(1)) await visit(model);
    expect(loaded(models)).toEqual(models.map(() => true));

    observed.splice(3);
    expect(loaded(models)).toEqual(models.map((_, index) => index < 3 || recent(_, index)));

    observed.splice(0);
    expect(loaded(models)).toEqual(models.map((_, index) => index === 0 || recent(_, index)));

    // It was read until now, so it is the most recent and the next oldest one goes.
    release();
    observed.push(fixture.ids.at(-1)!);
    observed.splice(0);
    expect(loaded(models)).toEqual(
      models.map((_, index) => index === 0 || index > models.length - IDLE_TRANSCRIPT_LIMIT),
    );
  } finally {
    stop();
  }
});

it("frees long transcripts before the count is reached", async () => {
  const text = "x".repeat(256 * 1024);
  const texts = Array.from({ length: IDLE_TRANSCRIPT_BYTES / 4 / text.length }, () => text);
  using fixture = setup({ texts });
  const { models, observed, stop } = observeConversations(fixture);
  try {
    observed.splice(0, observed.length, ...fixture.ids.slice(0, 6));
    for (const model of models.slice(0, 6)) await visit(model);
    observed.splice(0);
    // Three fit with the memory their messages take besides the text.
    expect(loaded(models.slice(0, 6))).toEqual([false, false, false, true, true, true]);
  } finally {
    stop();
  }
});

it("frees idle side chat and automation transcripts, but never a running or permanent chat's", async () => {
  using fixture = setup();
  const { models, ids } = fixture;
  const permanent = Array.from(
    { length: IDLE_TRANSCRIPT_LIMIT + 2 },
    (_, index) => `project-chat:${String(index).padStart(64, "0")}`,
  );
  applyDiscussionCatalogUpdate(models.discussionCatalog("parent"), "parent", {
    _tag: "Snapshot",
    revision: 1,
    parentSessionId: "parent",
    threads: ids.map((id) => ({
      id,
      parentSessionId: "parent",
      sidecarSessionId: id,
      workingDirectory: "/project",
      anchor: {
        path: "message",
        view: "message",
        start: { diffLine: 0 },
        end: { diffLine: 0 },
        selectedText: "",
        contextBefore: "",
        contextAfter: "",
        diff: "",
      },
      parts: [],
      status: "open",
      createdAt: "",
      updatedAt: "",
    })),
  });
  const automationIds = ids.map((id) => `automation-${id}`);
  const observer = createModelObserver(fixture.runtime);
  observer.observe({
    projection: models,
    projectSessionCatalogQueries: () => [],
    cakeChatCatalogQueries: () => [],
    projectSessionTargets: () => [],
    cakeChatTargets: () => permanent.map((sessionId) => ({ sessionId, tools: [] })),
    discussionSessionTargets: () => models.discussionCatalog("parent").threads,
    automationSessionTargets: () => automationIds.map((sessionId) => ({ sessionId })),
  });
  try {
    const chats = permanent.map((id) => models.cakeChatConversation(id));
    for (const chat of chats) await visit(chat);
    const sideChats = ids.map((id) => models.discussionConversation(id, "/project"));
    await visit(sideChats[0]!);
    await visit(sideChats[1]!);
    sideChats[0]!.streaming = true;
    sideChats[1]!.activeTurnIds.push("turn");
    for (const sideChat of sideChats.slice(2)) await visit(sideChat);
    const recent = (_: unknown, index: number) => index >= ids.length - IDLE_TRANSCRIPT_LIMIT;
    expect(loaded(sideChats)).toEqual(ids.map((_, index) => index < 2 || recent(_, index)));
    sideChats[0]!.streaming = false;
    sideChats[1]!.activeTurnIds.splice(0);

    const automations = automationIds.map((id) => models.automationConversation(id));
    for (const automation of automations) await visit(automation);
    expect(loaded(automations)).toEqual(ids.map(recent));
    expect(loaded(sideChats)).toEqual(ids.map(() => false));
    expect(loaded(chats)).toEqual(permanent.map(() => true));

    await visit(sideChats[0]!);
    expect(sideChats[0]!.uiParts).toHaveLength(1);
  } finally {
    observer.stop();
  }
});
