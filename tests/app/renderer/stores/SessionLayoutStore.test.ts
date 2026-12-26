import { toSnapshot } from "r-state-tree";
import { describe, expect, it } from "vitest";
import { createRendererStoreFixture } from "../renderer-store-fixture";
import { projectRecord } from "../fixtures/catalog-fixtures";

const sessions = Array.from({ length: 1_000 }, (_, index) => `session-${index}`);

describe("bounded navigation history", () => {
  it("keeps the newest visits as more arrive", () => {
    using fixture = createRendererStoreFixture();
    const { sessionLayoutStore, appShellStore, sessionRegistry, navigationStore } = fixture.root;
    for (const id of sessions.slice(0, 250)) {
      sessionRegistry.load(id, "/project");
      navigationStore.selectProjectSession(id);
    }
    expect(sessionLayoutStore.history).toEqual(sessions.slice(50, 250));
    expect(sessionLayoutStore.focusedSessionId).toBe("session-249");
    expect(sessionLayoutStore.prepareTraversal(-1)?.sessionId).toBe("session-248");
    const visits = toSnapshot(appShellStore)!.state!;
    expect(visits.sessionHistory).toHaveLength(200);
    expect(visits.sessionHistoryCursor).toBe(199);
    expect(appShellStore.goBack()?.sessionId).toBe("session-248");
  });

  it.each([
    { position: "newest", cursor: 999, first: 800, saved: 199 },
    { position: "middle", cursor: 500, first: 400, saved: 100 },
    { position: "oldest", cursor: 0, first: 0, saved: 0 },
  ])("shrinks a saved history around its $position visit", ({ cursor, first, saved }) => {
    const layout = { state: { history: sessions, historyCursor: cursor } };
    using fixture = createRendererStoreFixture({
      snapshot: {
        children: {
          sessionLayoutStore: layout,
          cakeChatCollectionStore: { children: { sessionLayoutStore: layout } },
          appShellStore: {
            state: {
              navigationVersion: 4,
              sessionHistory: sessions.map((id) => ({ kind: "project-session", sessionId: id })),
              sessionHistoryCursor: cursor,
            },
          },
        },
      },
    });
    const { sessionLayoutStore, appShellStore, cakeChatCollectionStore } = fixture.root;
    expect(sessionLayoutStore.history).toEqual(sessions.slice(first, first + 200));
    expect(sessionLayoutStore.focusedSessionId).toBe(`session-${cursor}`);
    expect(toSnapshot(appShellStore)!.state).toMatchObject({
      sessionHistory: { length: 200 },
      sessionHistoryCursor: saved,
    });
    // Startup adds Cake Chat's own visit to the bounded history.
    expect(cakeChatCollectionStore.sessionLayoutStore.history.length).toBeLessThanOrEqual(201);
  });

  it("still reopens a new chat's draft last visited before the retained history", () => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project", name: "Project" })],
    });
    const { sessionRegistry, navigationStore, sessionLayoutStore } = fixture.root;
    sessionRegistry.pendingSessions.prepareStaged("/project", "draft");
    navigationStore.selectProjectSession("draft");
    for (const id of sessions.slice(0, 250)) {
      sessionRegistry.load(id, "/project");
      navigationStore.selectProjectSession(id);
    }
    expect(sessionLayoutStore.history).not.toContain("draft");
    expect(navigationStore.restoreStagedSession("/project")).toBe("draft");
  });
});

describe("Focused conversation navigation", () => {
  it("stages traversal without moving focus and cancels only the matching attempt", () => {
    using fixture = createRendererStoreFixture();
    const store = fixture.root.sessionLayoutStore;
    expect(store.prepareTraversal(-1)).toBeUndefined();
    expect(store.prepareTraversal(1)).toBeUndefined();
    store.showSession("first");
    store.showSession("last");
    const cancelled = store.prepareTraversal(-1)!;
    const current = store.prepareTraversal(-1)!;
    store.cancelTraversal(cancelled);
    expect(store.focusedSessionId).toBe("last");
    store.showSession(current.sessionId);
    expect(store.history).toEqual(["first", "last"]);
    expect(store.historyCursor).toBe(0);
    expect(store.prepareTraversal(-1)).toBeUndefined();
    const forward = store.prepareTraversal(1)!;
    store.cancelTraversal(forward);
    store.showSession("last");
    expect(store.history).toEqual(["first", "last"]);
    expect(store.historyCursor).toBe(1);
    const back = store.prepareTraversal(-1)!;
    store.cancelTraversal(back);
    store.showSession("first");
    expect(store.history).toEqual(["first", "last", "first"]);
  });
  it("retains backward and forward history without duplicate visits on reopening the selection", () => {
    using fixture = createRendererStoreFixture();
    const store = fixture.root.sessionLayoutStore;
    store.showSession("home");
    store.showSession("parent");
    store.showSession("child");
    store.showSession("child");
    expect(store.prepareTraversal(-1)?.sessionId).toBe("parent");
    expect(store.focusedSessionId).toBe("child");
    store.showSession("parent");
    expect(store.prepareTraversal(-1)?.sessionId).toBe("home");
    store.showSession("home");
    expect(store.prepareTraversal(1)?.sessionId).toBe("parent");
    store.showSession("parent");
    using restored = createRendererStoreFixture({ snapshot: toSnapshot(fixture.root) });
    expect(restored.root.sessionLayoutStore.focusedSessionId).toBe("parent");
    expect(restored.root.sessionLayoutStore.prepareTraversal(1)?.sessionId).toBe("child");
    restored.root.sessionLayoutStore.showSession("child");
    expect(restored.root.sessionLayoutStore.focusedSessionId).toBe("child");
  });

  it("retains conversation-owned drafts and reading selection while navigating ancestors and history", () => {
    using fixture = createRendererStoreFixture();
    const { root } = fixture;
    const parent = root.sessionRegistry.pendingSessions.prepareStaged("/project", "parent");
    const child = root.sessionRegistry.pendingSessions.prepareStaged("/project", "child");
    const parentChat = parent.conversationSessionStore.chatStore;
    const childChat = child.conversationSessionStore.chatStore;
    parent.conversationSessionStore.composerStore.draftStore.setText("parent draft");
    child.conversationSessionStore.composerStore.draftStore.setText("child draft");
    parentChat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
    childChat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
    root.navigationStore.showLoadedProjectSession("parent");
    root.navigationStore.showLoadedProjectSession("child");
    root.navigationStore.navigateBack();
    expect(root.sessionLayoutStore.focusedSessionId).toBe("parent");
    expect(parent.conversationSessionStore.composerStore.draftStore.text).toBe("parent draft");
    root.navigationStore.navigateForward();
    expect(root.sessionLayoutStore.focusedSessionId).toBe("child");
    expect(child.conversationSessionStore.composerStore.draftStore.text).toBe("child draft");
    expect(parentChat.transcriptInteraction.transcriptScrollPosition).toEqual({ kind: "top" });
    expect(childChat.transcriptInteraction.transcriptScrollPosition).toEqual({ kind: "top" });
    expect(parent.conversationSessionStore.chatStore).toBe(parentChat);
    expect(child.conversationSessionStore.chatStore).toBe(childChat);
  });

  it("retains a staged forward visit and removes retired identities without losing the focused survivor", () => {
    using fixture = createRendererStoreFixture();
    const store = fixture.root.sessionLayoutStore;
    store.showSession("first");
    store.showSession("staged");
    store.showSession("last");
    expect(store.prepareTraversal(-1)?.sessionId).toBe("staged");
    store.showSession("staged");
    store.replaceSession("staged", "saved");
    expect(store.focusedSessionId).toBe("saved");
    store.removeSessions(["first"]);
    expect(store.focusedSessionId).toBe("saved");
    expect(store.prepareTraversal(1)?.sessionId).toBe("last");
    store.showSession("last");
    store.removeSessions(["saved", "last"]);
    expect(store.focusedSessionId).toBeUndefined();
  });
});
