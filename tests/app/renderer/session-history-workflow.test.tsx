/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ConversationSnapshot,
  UiPart,
} from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { installHistoryEdges } from "./history-edges";

const part = (id: string): UiPart => ({
  kind: "text",
  id,
  role: "user",
  text: id,
  status: "complete",
});
const snapshot = (sessionId: string, parts: UiPart[]): ConversationSnapshot => ({
  sessionId,
  workspacePath: "/project",
  sessionFile: `/project/${sessionId}.jsonl`,
  parts,
  historyCursor: "older-1",
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
});
afterEach(cleanup);

it("ordinary sessions admit one page, serialize reads, preserve live rollover and stop at exhaustion", async () => {
  const edges = installHistoryEdges();
  const pending = Promise.withResolvers<Awaited<ReturnType<Client["sessionChats"]["history"]>>>();
  const history = vi
    .fn<Client["sessionChats"]["history"]>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ parts: [part("oldest")], cursor: undefined });
  using fixture = createRendererStoreFixture({
    client: { sessionChats: { history } },
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId: "session", projectPath: "/project" })],
  });
  const session = fixture.root.sessionRegistry.load("session", "/project");
  const publish = (revision: number, parts: UiPart[]) =>
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision,
      snapshot: snapshot("session", parts),
    });
  publish(1, [part("recent")]);
  const store = session.conversationSessionStore.chatStore;
  const view = render(<ChatTranscript store={store} />);
  try {
    await edges.settle();
    expect(history).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    await edges.reach("earlier");
    expect(history).toHaveBeenCalledExactlyOnceWith(
      { sessionId: "session", cursor: "older-1" },
      { signal: expect.any(AbortSignal) },
    );
    expect(screen.getByRole("status", { name: "Loading earlier messages" })).toBeDefined();
    await edges.reach("earlier");
    const joined = vi.fn();
    void store.history!.load().then(joined);
    expect(history).toHaveBeenCalledOnce();
    act(() => publish(2, [part("recent"), part("streamed")]));
    await act(async () => {
      expect(joined).not.toHaveBeenCalled();
      pending.resolve({ parts: [part("older"), part("recent")], cursor: "older-2" });
    });
    expect(joined).toHaveBeenCalledExactlyOnceWith(true);
    expect(session.model.uiParts.map((p) => p.id)).toEqual(["older", "recent", "streamed"]);
    expect(history).toHaveBeenCalledOnce();
    await edges.reach("earlier");
    await screen.findByText("oldest");
    expect(history).toHaveBeenCalledTimes(2);
    expect(history.mock.calls[1]?.[0]).toEqual({ sessionId: "session", cursor: "older-2" });
    expect(store.history!.hasMore).toBe(false);
    await store.history!.load();
    expect(history).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-slot="history-edge"]')).toBeNull();
  } finally {
    view.unmount();
  }
});

it("switching/disposal cannot prepend a stale page to another conversation", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<Client["sessionChats"]["history"]>>>();
  const history = vi.fn<Client["sessionChats"]["history"]>(() => pending.promise);
  using fixture = createRendererStoreFixture({
    client: { sessionChats: { history } },
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: ["first", "second"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/project" }),
    ),
  });
  const first = fixture.root.sessionRegistry.load("first", "/project");
  const second = fixture.root.sessionRegistry.load("second", "/project");
  for (const session of [first, second])
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: snapshot(session.sessionId, [part(session.sessionId)]),
    });
  const view = render(<ChatTranscript store={first.conversationSessionStore.chatStore} />);
  let read: Promise<boolean>;
  act(() => {
    read = first.history.load();
  });
  expect(history).toHaveBeenCalledOnce();
  view.rerender(<ChatTranscript store={second.conversationSessionStore.chatStore} />);
  expect(history.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => {
    pending.resolve({ parts: [part("stale")], cursor: undefined });
    await read;
  });
  expect(first.model.earlierParts).toHaveLength(0);
  expect(second.model.uiParts.map((p) => p.id)).toEqual(["second"]);
  view.unmount();
  fixture[Symbol.dispose]();
});
