import { createStore, mount } from "r-state-tree";
import { expect, it, vi } from "vitest";
import { ConversationActivityStore } from "../../../../src/renderer/stores/ConversationActivityStore";
import { applySessionSignalsUpdate } from "../../../../src/renderer/reducers/SessionSignalsReducer";
import { projectRecord, sessionSummary } from "../fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../renderer-store-fixture";

it("does not turn in-flight bookkeeping into demand or retry a missing child's settled lookup", async () => {
  using fixture = createRendererStoreFixture();
  fixture.models.sessionCatalog.signals.loaded = true;
  fixture.models.sessionCatalog.signals.sessions = [
    {
      sessionId: "child",
      projectPath: "/project",
      workingDirectory: "/project",
      purpose: "user",
      running: false,
      unread: false,
      familyParentSessionId: "parent",
    },
  ];
  const lookup = vi
    .spyOn(fixture.root.sessionCatalogStore, "lookup")
    .mockImplementationOnce(async () => undefined)
    // Bound a regression: a second lookup stays pending instead of starving the
    // test runner with an infinite resolved-promise/reaction loop.
    .mockImplementation(() => new Promise(() => {}));
  using store = mount(
    createStore(ConversationActivityStore, {
      catalog: fixture.root.sessionCatalogStore,
      selectedSessionId: () => "parent",
      metadata: () => {
        throw new Error("Metadata is not part of lookup demand");
      },
      openSession: async () => {},
    }),
  );
  await new Promise<void>((done) => setImmediate(done));
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledWith("child");
  void store;
});

const child = sessionSummary({
  sessionId: "child",
  projectPath: "/project",
  familyParentSessionId: "parent",
  title: "New delegated work",
  purpose: "delegated",
  running: true,
});

const childSignal = {
  sessionId: child.sessionId,
  projectPath: child.projectPath,
  workingDirectory: child.workingDirectory,
  familyParentSessionId: "parent",
  purpose: "delegated",
  running: true,
  unread: false,
} as const;

function selectedParent(lookup: () => Promise<typeof child>) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "parent", projectPath: "/project" })],
    client: { projectSessions: { lookup, open: async () => {} } },
  });
  fixture.root.navigationStore.selectProjectSession("parent");
  fixture.root.sessionLayoutStore.showSession("parent");
  applySessionSignalsUpdate(fixture.models.sessionCatalog, {
    _tag: "Snapshot",
    sessions: [
      {
        sessionId: "parent",
        projectPath: "/project",
        workingDirectory: "/project",
        unread: false,
        running: false,
      },
    ],
  });
  return fixture;
}

it("waits for durable child details without a toast or polling, then shows the child", async () => {
  let persisted = false;
  const lookup = vi.fn(async () => {
    if (!persisted) throw new Error("Cake could not find Project Session child");
    return child;
  });
  using fixture = selectedParent(lookup);
  const activity = fixture.root.conversationActivityStore;
  const catalog = fixture.models.sessionCatalog;
  const pending = { ...childSignal, awaitingTranscript: true } as const;
  applySessionSignalsUpdate(catalog, { _tag: "Upserted", session: pending });
  applySessionSignalsUpdate(catalog, { _tag: "Upserted", session: { ...pending, unread: true } });
  await new Promise<void>((done) => setImmediate(done));
  expect(fixture.root.toastStore.toasts).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
  expect(activity.sessionsFor("parent")).toEqual([]);

  persisted = true;
  applySessionSignalsUpdate(catalog, {
    _tag: "Reconciled",
    entries: [{ sessionId: child.sessionId, session: childSignal, resolved: false }],
  });
  await vi.waitFor(() =>
    expect(activity.sessionsFor("parent")).toEqual([
      expect.objectContaining({
        sessionId: child.sessionId,
        title: child.title,
        status: "running",
      }),
    ]),
  );
  expect(lookup).toHaveBeenCalledOnce();
  expect(fixture.root.toastStore.toasts).toEqual([]);
});

it("reports a missing durable child and still offers a manual Retry", async () => {
  const message = "Cake could not find Project Session child";
  const lookup = vi.fn(async () => child).mockRejectedValueOnce(new Error(message));
  using fixture = selectedParent(lookup);
  const activity = fixture.root.conversationActivityStore;
  const toasts = fixture.root.toastStore;
  applySessionSignalsUpdate(fixture.models.sessionCatalog, {
    _tag: "Upserted",
    session: childSignal,
  });
  await new Promise<void>((done) => setImmediate(done));
  expect(lookup).toHaveBeenCalledOnce();
  expect(activity.sessionsFor("parent")).toEqual([]);
  expect(toasts.toasts).toEqual([
    expect.objectContaining({
      tone: "error",
      title: "Could not load delegated session",
      message,
      action: expect.objectContaining({ label: "Retry" }),
    }),
  ]);
  toasts.runAction(toasts.toasts[0]!.id);
  await vi.waitFor(() =>
    expect(activity.sessionsFor("parent").map((session) => session.sessionId)).toEqual([
      child.sessionId,
    ]),
  );
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(toasts.toasts).toEqual([]);
});
