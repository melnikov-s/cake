/** @vitest-environment jsdom */
import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { WidgetAttachment } from "../../../src/contracts/widgets/widget-attachment";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { WidgetTabHost } from "../../../src/renderer/components/widget-tab-host";
import { WorkspaceNavigator } from "../../../src/renderer/components/workspace-navigator";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { widgetInstance } from "../helpers/widget-instance";
import { stubWorkspaceTabGeometry } from "../helpers/workspace-tab-geometry";
import type { Client } from "../../../src/renderer/client/Client";

const token = "00000000-0000-4000-8000-000000000010";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function request(frame: HTMLIFrameElement, type: string, value: unknown) {
  window.dispatchEvent(
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: { source: "cake-inline-widget", token, type, value },
    }),
  );
}

function setup(snapshot?: StoreSnapshot) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const records = [
    ["first", "Activity monitor"],
    ["second", "A long widget title that must remain inspectable without widening the pane"],
  ].map(([id, title]) => {
    const widget = widgetInstance(id);
    return {
      ...widget,
      revision: { ...widget.revision, snapshot: { ...widget.revision.snapshot, title } },
    };
  });
  const stops: Array<ReturnType<typeof vi.fn>> = [];
  const events = vi.fn<Client["widgetUpdates"]["events"]>(() => {
    const stop = vi.fn();
    stops.push(stop);
    return stop;
  });
  const poll = vi.fn<Client["widgetUpdates"]["poll"]>(() => {
    const stop = vi.fn();
    stops.push(stop);
    return stop;
  });
  const open = vi.fn<Client["inlineWidgets"]["open"]>(async () => ({
    token,
    url: `cake-widget://document/${token}`,
  }));
  const projectWidgets = vi.fn<Client["artifacts"]["projectWidgets"]>(async () => []);
  const attach = vi.fn<Client["application"]["attachWidget"]>(async (input) => {
    publish([
      ...fixture.root.widgetAttachmentStore.attachments,
      { ...input, order: 0, hidden: false },
    ]);
  });
  const detach = vi.fn<Client["application"]["detachWidget"]>(async ({ id }) => {
    publish(fixture.root.widgetAttachmentStore.attachments.filter((widget) => widget.id !== id));
  });
  const openArtifactWindow = vi.fn<Client["electron"]["openArtifactWindow"]>(async () => ({
    alreadyOpen: false,
  }));
  const referenceMetadata: Client["artifacts"]["referenceMetadata"] = async (stableRef) => {
    const { detail, revision } = records.find((item) =>
      stableRef.endsWith(item.revision.lineageId),
    )!;
    return { ...detail, revision: revision.metadata, exactRef: stableRef };
  };
  const saved = new Map<string, Awaited<ReturnType<Client["artifacts"]["stateRead"]>>>();
  const replace = vi.fn<Client["artifacts"]["stateReplace"]>(
    async ({ lineageId, expectedVersion, value }) => {
      const next = { lineageId, version: expectedVersion + 1, value };
      saved.set(lineageId, next);
      return next;
    },
  );
  const fixture = createRendererStoreFixture({
    snapshot,
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "mine", projectPath: "/project" })],
    client: {
      application: { attachWidget: attach, detachWidget: detach },
      electron: { setFullscreenSurfaceOpen: async () => undefined, openArtifactWindow },
      artifacts: {
        projectWidgets,
        referenceMetadata,
        stateReplace: replace,
        detail: async (id) => records.find((item) => item.revision.lineageId === id)!.detail,
        readExact: async (id) => records.find((item) => item.revision.lineageId === id)!.revision,
        stateRead: async (input) =>
          saved.get(input.lineageId) ?? {
            lineageId: input.lineageId,
            version: 1,
            value: { saved: true },
          },
      },
      inlineWidgets: { open },
      widgetUpdates: { events, poll },
    },
  });
  let revision = 0;
  const entries: WidgetAttachment[] = records.map((item, index) => ({
    id: item.revision.lineageId,
    lineageId: item.revision.lineageId,
    target: { kind: "global" },
    slot: "tab",
    order: index,
    hidden: false,
  }));
  const publish = (attachments: WidgetAttachment[]) =>
    fixture.root.widgetAttachmentStore.applyApplicationState(++revision, {
      ...defaultApplicationState(),
      widgetAttachments: attachments,
    });
  publish(entries);
  return {
    fixture,
    entries,
    publish,
    events,
    poll,
    stops,
    open,
    records,
    projectWidgets,
    attach,
    detach,
    replace,
    openArtifactWindow,
  };
}

it("discovers project links with no placements, opens only the selection and preserves edits across switching and pinning", async () => {
  const f = setup();
  using fixture = f.fixture;
  const user = userEvent.setup();
  const sessionId = `project-chat:${"a".repeat(64)}`;
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      {
        sessionId,
        projectPath: "/project",
        title: "project",
        createdAt: "2026-01-01T00:00:00Z",
        modifiedAt: "2026-01-01T00:00:00Z",
        messageCount: 2,
        resolved: false,
        unread: false,
      },
    ],
  });
  f.projectWidgets.mockImplementation(async (input) =>
    input.sessionId === sessionId
      ? f.records.map(({ revision }) => ({
          sessionId: revision.lineageId === "second" ? "mine" : sessionId,
          lineageId: revision.lineageId,
          revision: revision.metadata.revision,
          latestRevision: revision.metadata.revision,
          publishedAt: revision.metadata.publishedAt,
          title: revision.snapshot.title!,
        }))
      : [],
  );
  f.publish([]);
  fixture.root.navigationStore.selectCakeChat(sessionId);
  const view = renderNavigator(fixture);
  await user.click(screen.getByRole("button", { name: "Widgets" }));
  await screen.findByRole("heading", { name: "Recent in this project" });
  expect(f.projectWidgets).toHaveBeenCalledWith(
    { projectPath: "/project", sessionId },
    expect.anything(),
  );
  expect(f.open).not.toHaveBeenCalled();
  expect(f.attach).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Activity monitor" }));
  await waitFor(() => expect(view.container.querySelector("iframe")).toBeTruthy());
  const frame = view.container.querySelector("iframe")!;
  expect(f.open).toHaveBeenCalledTimes(1);
  act(() =>
    request(frame, "artifact-state-replace", {
      id: "edit",
      expectedVersion: 1,
      value: { edited: true },
    }),
  );
  await waitFor(() =>
    expect(f.replace).toHaveBeenCalledWith(
      { sessionId, lineageId: "first", expectedVersion: 1, value: { edited: true } },
      expect.anything(),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Choose widget: Activity monitor" }));
  await user.click(
    screen.getByRole("menuitemradio", { name: f.records[1]!.revision.snapshot.title! }),
  );
  await waitFor(() =>
    expect(view.container.querySelector("iframe")?.title).toBe(
      f.records[1]!.revision.snapshot.title,
    ),
  );
  expect(frame.isConnected).toBe(false);
  const sibling = view.container.querySelector("iframe")!;
  act(() =>
    request(sibling, "widget-subscribe", {
      id: "other",
      subscriptionId: "other",
      kind: "poll",
      options: { key: "sessions", command: "sessions.list", input: {}, intervalMs: 1000 },
    }),
  );
  expect(f.poll.mock.calls).toHaveLength(1);
  expect(f.poll.mock.calls[0]![0].sessionId).toBeUndefined();
  act(() =>
    request(sibling, "artifact-state-replace", {
      id: "edit",
      expectedVersion: 1,
      value: { updated: true },
    }),
  );
  await waitFor(() =>
    expect(f.replace).toHaveBeenCalledWith(
      { sessionId: "mine", lineageId: "second", expectedVersion: 1, value: { updated: true } },
      expect.anything(),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Back to widgets" }));
  expect(f.stops[0]).toHaveBeenCalledTimes(1);
  expect(view.container.querySelectorAll("iframe")).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Pin Activity monitor" }));
  expect(f.attach).toHaveBeenCalledWith(
    expect.objectContaining({
      lineageId: "first",
      slot: "tab",
      target: { kind: "session", sessionId },
    }),
    expect.anything(),
  );
  await screen.findByRole("heading", { name: "Pinned" });
  await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(1));
  const pinned = view.container.querySelector("iframe")!;
  const post = vi.spyOn(pinned.contentWindow!, "postMessage");
  act(() => request(pinned, "artifact-state-read", { id: "read" }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state-result",
        value: expect.objectContaining({
          state: expect.objectContaining({ value: { edited: true } }),
        }),
      }),
      "*",
    ),
  );
  await user.click(screen.getByRole("button", { name: "Activity monitor" }));
  f.detach.mockResolvedValueOnce(undefined);
  await user.click(screen.getByRole("button", { name: "Unpin Activity monitor" }));
  expect(f.detach).toHaveBeenCalledTimes(1);
  expect(pinned.isConnected).toBe(true);
  act(() => f.publish([]));
  await screen.findByRole("button", { name: "Pin Activity monitor" });
  expect(pinned.isConnected).toBe(false);
  await user.click(screen.getByRole("button", { name: "Back to widgets" }));
  expect(screen.queryByRole("heading", { name: "Pinned" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Activity monitor" }));
  await user.click(screen.getByRole("button", { name: "Pin Activity monitor" }));
  await screen.findByRole("button", { name: "Unpin Activity monitor" });
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.lineageId).toBe("first");
  await user.click(screen.getByRole("button", { name: "Unpin Activity monitor" }));
  await user.click(screen.getByRole("button", { name: "Back to widgets" }));
  act(() => fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID));
  await screen.findByText("No widgets here yet.");
  expect(screen.queryByText("Activity monitor")).toBeNull();
  expect(view.container.querySelectorAll("iframe")).toHaveLength(0);
  view.unmount();
});

it("filters global tab widgets, keeps hidden widgets reachable, and falls back after removal", async () => {
  const f = setup();
  using fixture = f.fixture;
  const user = userEvent.setup();
  const view = render(
    <StoreProvider store={fixture.root}>
      <WidgetTabHost>
        <WorkspaceNavigator />
      </WidgetTabHost>
    </StoreProvider>,
  );
  await screen.findByRole("button", { name: "Widget tabs" });
  await waitFor(() => expect(fixture.root.widgetAttachmentStore.artifacts.size).toBe(2));
  const base = f.entries[0]!;
  act(() =>
    f.publish([
      base,
      { ...base, id: "other-slot", slot: "right" },
      { ...base, id: "session-scoped", target: { kind: "session", sessionId: "one" } },
      { ...base, id: "category-scoped", target: { kind: "project-chats" } },
      { ...f.entries[1]!, hidden: true },
      { ...base, id: "duplicate-lineage" },
    ]),
  );
  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
    "Activity monitor",
    f.records[1]!.revision.snapshot.title,
  ]);
  await user.click(screen.getByRole("menuitemradio", { name: "Activity monitor" }));
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(true);
  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  expect(
    screen.getByRole("menuitemradio", { name: "Activity monitor" }).getAttribute("aria-checked"),
  ).toBe("true");
  await user.keyboard("{Escape}");
  act(() => f.publish([]));
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
  expect(screen.queryByRole("button", { name: /^Widget tabs/ })).toBeNull();
  expect(screen.getByRole("button", { name: /To-dos/ }).getAttribute("aria-pressed")).toBe("true");
  expect(view.container.querySelectorAll("iframe")).toHaveLength(0);
  view.unmount();
});

it("preserves one active view per global tab through keyboard/built-in/context/companion switches without restarting subscriptions", async () => {
  const f = setup();
  using fixture = f.fixture;
  const user = userEvent.setup();
  const layout = (companion = false) => (
    <StrictMode>
      <StoreProvider store={fixture.root}>
        <WidgetTabHost>
          <WorkspaceNavigator companionChat={companion ? <div>Chat fixture</div> : undefined} />
        </WidgetTabHost>
      </StoreProvider>
    </StrictMode>
  );
  const view = render(layout());
  await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(2));
  const frames = [...view.container.querySelectorAll("iframe")];
  const opened = f.open.mock.calls.length;
  // Both views are alive before ever being selected.
  for (const frame of frames)
    act(() =>
      request(frame, "widget-subscribe", {
        id: "poll",
        subscriptionId: "poll",
        kind: "poll",
        options: { key: "sessions", command: "sessions.list", input: {}, intervalMs: 1000 },
      }),
    );
  expect(f.poll).toHaveBeenCalledTimes(2);
  expect(f.events).not.toHaveBeenCalled();
  expect(f.poll.mock.calls.every(([input]) => input.sessionId === undefined)).toBe(true);
  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  await waitFor(() => expect(screen.getAllByRole("menuitemradio")).toHaveLength(2));
  await user.keyboard("{Home}{Enter}");
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("first");
  await user.click(screen.getByRole("button", { name: /^(?:Project|All) Sessions,/ }));
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
  expect(fixture.root.workspaceNavigatorStore.mode).toBe("sessions");
  await user.click(screen.getByRole("button", { name: /To-dos/ }));
  expect(fixture.root.workspaceNavigatorStore.mode).toBe("todos");
  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  // Home/ArrowDown: End now lands on Clear.
  await user.keyboard("{Home}{ArrowDown}{Enter}");
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("second");
  const title = f.records[1]!.revision.snapshot.title!;
  expect(screen.getByRole("button", { name: "Widgets" }).dataset.tooltip).toBe(`Widgets: ${title}`);
  const post = vi.spyOn(frames[1]!.contentWindow!, "postMessage");
  act(() => {
    fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
    request(frames[1]!, "ready", true);
  });
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "context",
      value: expect.objectContaining({
        session: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat" },
      }),
    }),
    "*",
  );
  act(() => fixture.root.workspaceNavigatorStore.close());
  view.rerender(layout(true));
  act(() => fixture.root.workspaceNavigatorStore.showWidget("second"));
  expect(screen.getByRole("button", { name: "Widgets" }).getAttribute("aria-description")).toBe(
    title,
  );
  await user.click(screen.getByRole("button", { name: "Chat" }));
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
  view.rerender(layout());
  act(() => fixture.root.workspaceNavigatorStore.show("sessions"));
  act(() => fixture.root.workspaceNavigatorStore.showWidget("second"));
  act(() => f.publish([f.entries[0]!]));
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
  expect(fixture.root.workspaceNavigatorStore.mode).toBe("sessions");
  expect(view.container.querySelector("iframe")).toBe(frames[0]);
  expect(frames[1]!.isConnected).toBe(false);
  expect(f.open).toHaveBeenCalledTimes(opened);
  expect(f.poll).toHaveBeenCalledTimes(2);
  expect(f.stops[0]).not.toHaveBeenCalled();
  expect(f.stops[1]).toHaveBeenCalledTimes(1);
  act(() => f.publish([{ ...f.entries[0]!, hidden: true }]));
  expect(f.stops[0]).toHaveBeenCalledTimes(1);
  view.unmount();
});

function renderNavigator(fixture: ReturnType<typeof setup>["fixture"]) {
  return render(
    <StoreProvider store={fixture.root}>
      <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
        <WidgetTabHost>
          <WorkspaceNavigator />
        </WidgetTabHost>
      </StoreProvider>
    </StoreProvider>,
  );
}

const pressed = (name: string | RegExp) =>
  screen.getByRole("button", { name }).getAttribute("aria-pressed");

it("keeps scoped tabs alive while unselected, releases them outside applicability, and restores selection/state on return", async () => {
  const f = setup();
  using fixture = f.fixture;
  act(() => {
    fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
    f.publish([
      { ...f.entries[0]!, target: { kind: "session", sessionId: CAKE_CHAT_SESSION_ID } },
      f.entries[1]!,
    ]);
  });
  const view = renderNavigator(fixture);
  await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(2));
  const scoped = view.container.querySelector('[data-widget-attachment="first"]')!;
  const original = scoped.querySelector("iframe")!;
  act(() => {
    fixture.root.workspaceNavigatorStore.showWidget("first");
    request(original, "widget-subscribe", {
      id: "poll",
      subscriptionId: "poll",
      kind: "poll",
      options: { key: "sessions", command: "sessions.list", input: {}, intervalMs: 1000 },
    });
  });
  expect(f.poll.mock.calls[0]?.[0].sessionId).toBe(CAKE_CHAT_SESSION_ID);
  act(() => fixture.root.workspaceNavigatorStore.showWidget("second"));
  expect(original.isConnected).toBe(true);
  expect(f.stops[0]).not.toHaveBeenCalled();
  act(() => fixture.root.workspaceNavigatorStore.showWidget("first"));
  act(() => {
    fixture.root.appShellStore.workspace = "home";
  });
  expect(fixture.root.widgetAttachmentStore.availableTabWidgets.map((entry) => entry.id)).toEqual([
    "second",
  ]);
  expect(fixture.root.workspaceNavigatorStore.selectedWidget).toBeUndefined();
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
  expect(view.container.querySelector('[data-widget-attachment="first"]')).toBeNull();
  expect(original.isConnected).toBe(false);
  expect(f.stops[0]).toHaveBeenCalledTimes(1);
  act(() => fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID));
  await waitFor(() =>
    expect(view.container.querySelector('[data-widget-attachment="first"] iframe')).not.toBeNull(),
  );
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("first");
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(true);
  const restored = view.container.querySelector(
    '[data-widget-attachment="first"] iframe',
  ) as HTMLIFrameElement;
  const post = vi.spyOn(restored.contentWindow!, "postMessage");
  act(() => request(restored, "artifact-state-read", { id: "restored" }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "state-result",
        value: expect.objectContaining({
          state: expect.objectContaining({ value: { saved: true } }),
        }),
      }),
      "*",
    ),
  );
  act(() =>
    f.publish([
      {
        ...f.entries[0]!,
        target: { kind: "session", sessionId: CAKE_CHAT_SESSION_ID },
        hidden: true,
      },
      f.entries[1]!,
    ]),
  );
  expect(restored.isConnected).toBe(false);
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.hidden).toBe(true);
  expect(
    view.container.querySelector(
      '[data-widget-attachment="first"] button[aria-label="Widget options for Activity monitor"]',
    ),
  ).not.toBeNull();
  view.unmount();
});

it("keeps the picked widget on its tab across built-in tab switches until Clear", async () => {
  const f = setup();
  using fixture = f.fixture;
  const user = userEvent.setup();
  const view = renderNavigator(fixture);
  await waitFor(() => expect(fixture.root.widgetAttachmentStore.artifacts.size).toBe(2));
  await user.click(screen.getByRole("button", { name: "Widgets" }));
  expect(screen.getByRole("heading", { name: "Pinned" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Activity monitor" }));
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("first");
  expect(pressed("Widgets")).toBe("true");

  await user.click(screen.getByRole("button", { name: /To-dos/ }));
  expect(screen.getByRole("searchbox", { name: "Search to-dos" })).toBeDefined();
  // One click shows the bound widget again, without the menu.
  expect(pressed("Widgets")).toBe("false");
  await user.click(screen.getByRole("button", { name: "Widgets" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(true);
  expect(pressed(/To-dos/)).toBe("false");
  expect(view.container.querySelector('[data-slot="widget-tab-viewport"]')).not.toBeNull();

  await user.click(screen.getByRole("button", { name: /^(?:Project|All) Sessions,/ }));
  await user.click(screen.getByRole("button", { name: "Widgets" }));
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("first");
  await user.click(screen.getByRole("button", { name: /^My Sessions,/ }));
  expect(pressed(/^My Sessions,/)).toBe("true");
  await user.click(screen.getByRole("button", { name: "Widgets" }));
  expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("first");

  // The chevron still rebinds the tab.
  const second = f.records[1]!.revision.snapshot.title!;
  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  await user.click(screen.getByRole("menuitemradio", { name: second }));
  const widgets = screen.getByRole("button", { name: "Widgets" });
  expect(widgets.getAttribute("aria-description")).toBe(second);
  expect(widgets.getAttribute("aria-pressed")).toBe("true");

  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  await user.click(screen.getByRole("menuitem", { name: "Clear" }));
  expect(fixture.root.workspaceNavigatorStore.widgetId).toBeNull();
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
  expect(pressed(/^My Sessions,/)).toBe("true");
  expect(pressed("Widgets")).toBe("false");
  await user.click(screen.getByRole("button", { name: "Widget tabs" }));
  // Nothing to clear in the default state.
  expect(screen.queryByRole("menuitem", { name: "Clear" })).toBeNull();
  expect(
    screen.getAllByRole("menuitemradio").map((item) => item.getAttribute("aria-checked")),
  ).toEqual(["false", "false"]);
  view.unmount();
});

it("restores the picked widget after reload and falls back when it no longer exists", async () => {
  let saved: StoreSnapshot;
  {
    const f = setup();
    using fixture = f.fixture;
    act(() => fixture.root.workspaceNavigatorStore.showWidget("second"));
    saved = toSnapshot(fixture.root) ?? {};
  }
  {
    const f = setup(saved);
    using fixture = f.fixture;
    const user = userEvent.setup();
    const view = renderNavigator(fixture);
    const title = f.records[1]!.revision.snapshot.title!;
    // Startup still opens To-dos, with the tab bound to the saved widget.
    const widgets = await screen.findByRole("button", { name: "Widgets" });
    await waitFor(() => expect(widgets.getAttribute("aria-description")).toBe(title));
    expect(pressed(/To-dos/)).toBe("true");
    await user.click(widgets);
    expect(fixture.root.workspaceNavigatorStore.selectedWidget?.id).toBe("second");
    expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(true);

    // Detaching it while shown falls back to the built-in view and the default picker.
    act(() => f.publish([f.entries[0]!]));
    expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
    expect(pressed(/To-dos/)).toBe("true");
    expect(screen.getByRole("button", { name: "Widgets" }).dataset.tooltip).toBe("Widgets");
    act(() => fixture.root.workspaceNavigatorStore.showWidget());
    expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
    // A returning widget is not shown again uninvited.
    act(() => f.publish(f.entries));
    expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(false);
    view.unmount();
  }
  {
    // A stale saved id from a deleted widget renders the default state without errors.
    const navigator = saved.children?.workspaceNavigatorStore as StoreSnapshot;
    const f = setup({
      ...saved,
      children: {
        ...saved.children,
        workspaceNavigatorStore: { ...navigator, state: { ...navigator.state, widgetId: "gone" } },
      },
    });
    using fixture = f.fixture;
    const view = renderNavigator(fixture);
    await screen.findByRole("button", { name: "Widget tabs" });
    expect(screen.getByRole("button", { name: "Widgets" }).dataset.tooltip).toBe("Widgets");
    expect(fixture.root.workspaceNavigatorStore.selectedWidget).toBeUndefined();
    expect(pressed(/To-dos/)).toBe("true");
    view.unmount();
  }
});

it("collapses widget tabs to icons before To-dos/Sessions, then folds them into the menu, keeping labels and selection", async () => {
  const f = setup();
  using fixture = f.fixture;
  using geometry = stubWorkspaceTabGeometry({
    full: 420,
    compact: 410,
    "widget-icons": 320,
    selected: 260,
    icons: 220,
  });
  const user = userEvent.setup();
  const view = renderNavigator(fixture);
  await waitFor(() => expect(fixture.root.widgetAttachmentStore.artifacts.size).toBe(2));
  act(() => fixture.root.workspaceNavigatorStore.showWidget("first"));
  const strip = () => view.container.querySelector('[data-slot="workspace-tab-strip"]')!;
  const widgetTab = () => screen.getByRole("button", { name: "Widgets" });
  const todos = () => screen.getByRole("button", { name: /^To-dos/ });
  const sessions = () => screen.getByRole("button", { name: /^(?:Project|All) Sessions,/ });
  const mine = () => screen.getByRole("button", { name: /^My Sessions,/ });

  geometry.resize(500);
  expect(strip().getAttribute("data-stage")).toBe("full");
  expect(widgetTab().textContent).toBe("Widgets");
  expect(todos().textContent).toMatch(/^To-dos/);

  // The compact labels leave room for Widgets before it too becomes an icon.
  geometry.resize(415);
  expect(strip().getAttribute("data-stage")).toBe("compact");
  expect(widgetTab().textContent).toBe("Widgets");
  expect(sessions().textContent).toMatch(/^Sessions/);
  expect(mine().querySelector("svg")).not.toBeNull();
  geometry.resize(400);
  expect(strip().getAttribute("data-stage")).toBe("widget-icons");
  expect(widgetTab().textContent).toBe("");
  expect(widgetTab().dataset.tooltip).toBe("Widgets: Activity monitor");
  expect(widgetTab().querySelector("svg")).not.toBeNull();
  expect(widgetTab().getAttribute("aria-pressed")).toBe("true");
  expect(todos().textContent).toMatch(/^To-dos/);
  expect(sessions().textContent).toMatch(/^Sessions/);

  // Then only the selected tab keeps its word.
  geometry.resize(300);
  expect(strip().getAttribute("data-stage")).toBe("selected");
  await user.click(sessions());
  expect(sessions().textContent).toMatch(/^Sessions/);
  for (const tab of [todos(), mine(), screen.getByRole("button", { name: /^Automations/ })])
    expect(tab.textContent).not.toMatch(/To-dos|Sessions|Automations/);
  await user.click(widgetTab());

  // Then the built-in tabs all collapse to their icons, with accessible names retained.
  geometry.resize(250);
  expect(strip().getAttribute("data-stage")).toBe("icons");
  for (const tab of [todos(), sessions(), mine()]) {
    expect(tab.textContent).not.toMatch(/To-dos|Sessions/);
    expect(tab.querySelector("svg")).not.toBeNull();
    expect(tab.dataset.tooltip).toMatch(/To-dos|running|total across all projects/);
  }
  expect(widgetTab().getAttribute("aria-pressed")).toBe("true");
  await user.click(todos());
  expect(todos().getAttribute("aria-pressed")).toBe("true");
  await user.click(widgetTab());
  expect(fixture.root.workspaceNavigatorStore.showingWidget).toBe(true);

  // Only when icons do not fit does the widget tab fold into its chevron menu, still marked selected.
  geometry.resize(200);
  expect(strip().getAttribute("data-stage")).toBe("overflow");
  expect(screen.queryByRole("button", { name: "Widgets" })).toBeNull();
  const menu = screen.getByRole("button", { name: "Widget tabs" });
  expect(menu.getAttribute("data-active")).toBe("true");
  expect(menu.dataset.tooltip).toContain("Activity monitor");
  await user.click(menu);
  expect(
    screen.getByRole("menuitemradio", { name: "Activity monitor" }).getAttribute("aria-checked"),
  ).toBe("true");
  await user.keyboard("{Escape}");

  // Widening needs the hysteresis margin before titles return.
  geometry.resize(420);
  expect(strip().getAttribute("data-stage")).toBe("compact");
  geometry.resize(440);
  expect(strip().getAttribute("data-stage")).toBe("full");
  view.unmount();
});

// At launch, saved sessions and counts reach the strip while the user may be pressing a tab.
it("selects the pressed tab even when the strip collapses before the mouse button comes up", async () => {
  const f = setup();
  using fixture = f.fixture;
  using geometry = stubWorkspaceTabGeometry({ full: 420, "widget-icons": 320, icons: 220 });
  const user = userEvent.setup();
  const view = renderNavigator(fixture);
  await waitFor(() => expect(fixture.root.widgetAttachmentStore.artifacts.size).toBe(2));
  const sessions = () => screen.getByRole("button", { name: /^(?:Project|All) Sessions,/ });
  const widgetTab = () => screen.getByRole("button", { name: "Widgets" });
  /** Presses the tab's label, which the collapse replaces, so the browser sends no click. */
  const pressAcrossCollapse = async (tab: () => HTMLElement) => {
    geometry.resize(500);
    const label = tab().querySelector("span")!;
    const clicked = vi.fn();
    view.container.addEventListener("click", clicked, true);
    await user.pointer({ keys: "[MouseLeft>]", target: label });
    geometry.resize(300);
    expect(label.isConnected).toBe(false);
    await user.pointer({ keys: "[/MouseLeft]", target: tab() });
    view.container.removeEventListener("click", clicked, true);
    expect(clicked).not.toHaveBeenCalled();
  };

  expect(sessions().getAttribute("aria-pressed")).toBe("false");
  await pressAcrossCollapse(sessions);
  expect(sessions().getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("region", { name: /^(?:Project|All) Sessions$/ })).toBeTruthy();

  await pressAcrossCollapse(widgetTab);
  expect(widgetTab().getAttribute("aria-pressed")).toBe("true");

  // Only the primary button selects.
  await user.pointer({ keys: "[MouseRight]", target: sessions() });
  expect(widgetTab().getAttribute("aria-pressed")).toBe("true");
  sessions().focus();
  await user.keyboard("{Enter}");
  expect(sessions().getAttribute("aria-pressed")).toBe("true");
  view.unmount();
});

const projectChat = `project-chat:${"a".repeat(64)}`;

/** Clicks a widget in the Widgets tab of a Project Chat, as the user does. */
async function openFromDirectory(
  f: ReturnType<typeof setup>,
  options: { pinned: boolean; linkedTo: string },
) {
  const { root, models } = f.fixture;
  applySnapshot(models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      {
        sessionId: projectChat,
        projectPath: "/project",
        title: "project",
        createdAt: "2026-01-01T00:00:00Z",
        modifiedAt: "2026-01-01T00:00:00Z",
        messageCount: 2,
        resolved: false,
        unread: false,
      },
    ],
  });
  const { revision } = f.records[0]!;
  f.projectWidgets.mockResolvedValue([
    {
      sessionId: options.linkedTo,
      lineageId: revision.lineageId,
      revision: revision.metadata.revision,
      latestRevision: revision.metadata.revision,
      publishedAt: revision.metadata.publishedAt,
      title: revision.snapshot.title!,
    },
  ]);
  f.publish(options.pinned ? [f.entries[0]!] : []);
  root.navigationStore.selectCakeChat(projectChat);
  const view = renderNavigator(f.fixture);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Widgets" }));
  await user.click(await screen.findByRole("button", { name: "Activity monitor" }));
  const frame = await waitFor(() => {
    const found = view.container.querySelector("iframe");
    expect(found).toBeTruthy();
    return found!;
  });
  await waitFor(() => expect(root.widgetDirectoryStore.find(revision.lineageId)).toBeTruthy());
  return { user, view, frame };
}

it.each([
  { pinned: false, linkedTo: projectChat },
  { pinned: false, linkedTo: "mine" },
  { pinned: true, linkedTo: projectChat },
  { pinned: true, linkedTo: "mine" },
])("shows the selected widget fullscreen and returns the same live view (%o)", async (options) => {
  const f = setup();
  using fixture = f.fixture;
  const { user, view, frame } = await openFromDirectory(f, options);
  const navigator = fixture.root.workspaceNavigatorStore;
  act(() =>
    request(frame, "widget-subscribe", {
      id: "poll",
      subscriptionId: "poll",
      kind: "poll",
      options: { key: "sessions", command: "sessions.list", input: {}, intervalMs: 1000 },
    }),
  );
  const opened = f.open.mock.calls.length;
  const open = screen.getByRole("button", { name: "View Activity monitor fullscreen" });
  for (const exit of ["Escape", "button"]) {
    await user.click(open);
    const viewer = screen.getByRole("dialog", { name: "Activity monitor" });
    // jsdom has no moveBefore, so the live frame is shown in place.
    expect(viewer.contains(frame) || frame.closest("[data-shown-in-place]") !== null).toBe(true);
    // The chat can only discuss a widget that it has a link to.
    const chat = within(viewer).queryByRole("button", { name: "Open chat" });
    expect(Boolean(chat)).toBe(options.linkedTo === projectChat);
    if (chat) {
      await user.click(chat);
      expect(within(viewer).getByRole("complementary", { name: "Conversation" })).toBeTruthy();
      expect(within(viewer).queryByRole("button", { name: "Widgets" })).toBeNull();
    }
    if (exit === "Escape") {
      act(() =>
        within(viewer)
          .getByRole("button", { name: /^Exit fullscreen/ })
          .focus(),
      );
      await user.keyboard("{Escape}");
    } else await user.click(within(viewer).getByRole("button", { name: /^Exit fullscreen/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
    expect(navigator.showingWidget).toBe(true);
    expect(
      navigator.selectedWidget?.lineageId ?? navigator.props.directory().selected?.lineageId,
    ).toBe("first");
    expect(view.container.querySelector("iframe")).toBe(frame);
    expect(frame.closest("[data-shown-in-place]")).toBeNull();
  }
  expect(f.open).toHaveBeenCalledTimes(opened);
  expect(f.stops[0]).not.toHaveBeenCalled();
  view.unmount();
});

it.each([
  { pinned: false, linkedTo: projectChat, state: {} },
  { pinned: false, linkedTo: "mine", state: { stateSessionId: "mine" } },
  { pinned: true, linkedTo: projectChat, state: {} },
  { pinned: true, linkedTo: "mine", state: { attachmentId: "first" } },
])(
  "opens the selected widget in its own window with the tab's state access (%o)",
  async ({ state, ...options }) => {
    const f = setup();
    using _fixture = f.fixture;
    const { user, view, frame } = await openFromDirectory(f, options);
    const name = "Open Activity monitor in its own window";
    const target = {
      lineageId: "first",
      sessionId: projectChat,
      chatTitle: "project",
      ...state,
    };
    await user.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(f.openArtifactWindow).toHaveBeenCalledTimes(1));
    expect(f.openArtifactWindow.mock.lastCall?.[0]).toEqual(target);
    expect(frame.isConnected).toBe(true);

    // The same action inside fullscreen opens the same instance and leaves fullscreen.
    await user.click(screen.getByRole("button", { name: "View Activity monitor fullscreen" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(f.openArtifactWindow.mock.lastCall?.[0]).toEqual(target);
    expect(view.container.querySelector("iframe")).toBe(frame);
    view.unmount();
  },
);
