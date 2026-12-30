/**
 * @vitest-environment jsdom
 */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ArtifactDigest,
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
  formatArtifactRef,
  type ArtifactLineageDetail,
  type ArtifactLineageId,
  type ArtifactLineagePage,
  type ArtifactLineageSummary,
  type ArtifactLink,
  type ArtifactRevision,
  type ArtifactRevisionMetadata,
  type ArtifactTextComparison,
} from "../../../src/contracts/artifacts/artifact-lineage";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { Client } from "../../../src/renderer/client/Client";
import { ArtifactLibrary } from "../../../src/renderer/components/artifact-library";
import { sessionSummary } from "./fixtures/catalog-fixtures";
import { installHistoryEdges } from "./history-edges";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { artifactObserverWorkflowEvents } from "./artifact-observer-workflow-events";

const reportId = decodeArtifactLineageId("report");
const appendixId = decodeArtifactLineageId("appendix");
const revisionNumber = decodeArtifactRevisionNumber;
const metadata = (value: number): ArtifactRevisionMetadata => ({
  revision: revisionNumber(value),
  digest: Schema.decodeUnknownSync(ArtifactDigest)("a".repeat(64)),
  kind: "markdown",
  publishedAt: new Date(Date.UTC(2025, 0, value)).toISOString(),
  publishedBySessionId: "session-1",
  workingDirectory: "/project",
});
const summary = (lineageId = reportId, latest = 2): ArtifactLineageSummary => ({
  id: lineageId,
  global: false,
  title: lineageId === reportId ? "Quarterly report" : "Appendix",
  createdAt: metadata(1).publishedAt,
  latestRevision: revisionNumber(latest),
  latest: metadata(latest),
  stableRef: formatArtifactRef({ lineageId }),
});
const page = (items = [summary()]): ArtifactLineagePage => ({
  items,
  offset: 0,
  limit: 50,
  total: items.length,
  hasMore: false,
});
const detail = (lineageId = reportId, latest = 2): ArtifactLineageDetail => ({
  lineage: summary(lineageId, latest),
  links: [
    {
      lineageId,
      target: { type: "family", familyId: "family-1" },
      selection: { mode: "follow-latest" },
      createdAt: metadata(1).publishedAt,
    },
  ],
  stableRef: formatArtifactRef({ lineageId }),
});
const revision = (lineageId: ArtifactLineageId, value: number): ArtifactRevision => ({
  lineageId,
  metadata: metadata(value),
  snapshot: {
    protocol: "cake.artifact/v1",
    id: lineageId,
    sessionId: "session-1",
    revision: value,
    title: value === 1 ? "Original draft title" : summary(lineageId).title,
    kind: "markdown",
    payload: { markdown: `${lineageId} content r${value}` },
    fallback: { markdown: `${lineageId} content r${value}` },
  },
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

it("keeps an unsubmitted edit out of following pages and a multi-page refresh", async () => {
  const first = gate<ArtifactLineagePage>();
  const catalog = vi.fn<Client["artifacts"]["catalog"]>(async ({ offset }) =>
    offset ? page([summary(appendixId)]) : { ...page(), total: 2, hasMore: true },
  );
  using f = createRendererStoreFixture({ client: { artifacts: { catalog } } });
  const store = f.root.artifactLibraryStore;
  store.setSearch("A");
  await store.load();
  store.setSearch("B");
  await store.loadMore();
  expect(catalog.mock.calls.at(-1)?.[0]).toMatchObject({ search: "A", offset: 1 });
  catalog.mockImplementationOnce(() => first.promise);
  const refreshing = store.load({ keepLength: true });
  store.setSearch("C");
  first.resolve({ ...page(), hasMore: true, total: 2 });
  await refreshing;
  expect(catalog.mock.calls.slice(-2).map(([{ search, offset }]) => [search, offset])).toEqual([
    ["A", 0],
    ["A", 1],
  ]);
  await store.load();
  expect(catalog.mock.calls.at(-1)?.[0]).toMatchObject({ search: "C", offset: 0 });
});

function renderLibrary(
  artifacts: Partial<Client["artifacts"]> = {},
  inlineWidgets: Partial<Client["inlineWidgets"]> = {},
  activeSessionId = "session-1",
) {
  const fixture = createRendererStoreFixture({
    sessions: [
      sessionSummary({ sessionId: "session-1", projectPath: "/project", familyId: "family-1" }),
    ],
    client: {
      inlineWidgets,
      electron: { setFullscreenSurfaceOpen: async () => undefined },
      artifacts: {
        catalog: async () => page(),
        detail: async (id) => detail(id),
        history: async () => ({
          items: [metadata(2), metadata(1)],
          offset: 0,
          limit: 50,
          total: 2,
          hasMore: false,
        }),
        readExact: async (id, selected) => revision(id, selected),
        compareText: async (id, from, to) => ({
          lineageId: id,
          fromRevision: from,
          toRevision: to,
          fromText: `${id} content r${from}`,
          toText: `${id} content r${to}`,
        }),
        ...artifacts,
      },
    },
  });
  fixture.root.artifactLibraryStore.open(activeSessionId);
  const events = artifactObserverWorkflowEvents(fixture.root);
  const view = render(
    <StoreProvider store={fixture.root}>
      <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
        <ArtifactLibrary
          store={fixture.root.artifactLibraryStore}
          referencePreviews={fixture.root.artifactReferencePreviewStore}
          sessions={fixture.root.sessionCatalogStore}
          inlineWidgets={fixture.root.inlineWidgetStore}
        />
      </StoreProvider>
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    emit: events.emit,
    async [Symbol.asyncDispose]() {
      view.unmount();
      await events[Symbol.asyncDispose]();
      fixture[Symbol.dispose]();
    },
  };
}

async function openReport(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Quarterly report/ }));
  await screen.findByRole("combobox", { name: "Selected artifact revision" });
}

async function confirmRestore(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Restore as new latest" }));
  const dialog = screen.getByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Restore as new latest" }));
}

afterEach(cleanup);

describe("Artifact library workflow", () => {
  it("opens the selected revision from the header and restores focus on Escape and close", async () => {
    await using fixture = renderLibrary();
    const { user } = fixture;
    await openReport(user);
    const revisions = screen.getByRole("combobox", { name: "Selected artifact revision" });
    await user.selectOptions(revisions, "1");
    const draft = await screen.findByText("report content r1");
    const open = screen.getByRole("button", { name: "View Original draft title fullscreen" });
    expect(open.closest("header")).not.toBeNull();
    expect(open.textContent).toContain("Fullscreen");

    for (const exit of ["Escape", "button"]) {
      await user.click(open);
      const viewer = screen.getByRole("dialog", { name: "Original draft title" });
      const close = within(viewer).getByRole("button", {
        name: "Exit fullscreen Original draft title",
      });
      expect(document.activeElement).toBe(close);
      // Browsers without moveBefore (including jsdom) expand the original content in place.
      expect(viewer.contains(draft) || draft.closest("[data-shown-in-place]") !== null).toBe(true);
      if (exit === "Escape") await user.keyboard("{Escape}");
      else await user.click(close);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(open);
      expect(screen.getByText("report content r1")).toBe(draft);
      expect((revisions as HTMLSelectElement).value).toBe("1");
    }
  });

  it.each([
    ["project-chat:" + "a".repeat(64), "Project Chat"],
    [CAKE_CHAT_SESSION_ID, "Cake Chat"],
  ])(
    "uses the durable direct target for %s without a Project Session summary",
    async (sessionId, label) => {
      let links: ReadonlyArray<ArtifactLink> = [];
      const link = vi.fn<Client["artifacts"]["link"]>(async (input) => {
        const linked = {
          lineageId: reportId,
          target: input.target,
          selection: input.selection,
          createdAt: metadata(1).publishedAt,
        };
        links = [linked];
        return linked;
      });
      const setSelection = vi.fn<Client["artifacts"]["setSelection"]>(async (input) => {
        const linked = {
          lineageId: reportId,
          target: input.target,
          selection: input.selection,
          createdAt: metadata(1).publishedAt,
        };
        links = [linked];
        return linked;
      });
      const unlink = vi.fn<Client["artifacts"]["unlink"]>(async () => {
        links = [];
      });
      await using fixture = renderLibrary(
        { detail: async () => ({ ...detail(), links }), link, setSelection, unlink },
        {},
        sessionId,
      );
      await openReport(fixture.user);
      await fixture.user.click(screen.getByRole("button", { name: `Link to ${label}` }));
      const target = { type: "session", sessionId };
      expect(link).toHaveBeenCalledWith(
        { sessionId, lineageId: reportId, target, selection: { mode: "follow-latest" } },
        expect.anything(),
      );
      expect(await screen.findByText(label, { exact: true })).toBeDefined();
      await fixture.user.click(screen.getByRole("button", { name: "Pin r2" }));
      expect(await screen.findByText("Pinned r2")).toBeDefined();
      expect(setSelection).toHaveBeenLastCalledWith(
        { sessionId, lineageId: reportId, target, selection: { mode: "pinned", revision: 2 } },
        expect.anything(),
      );
      await fixture.user.click(screen.getByRole("button", { name: "Follow latest" }));
      expect(await screen.findByText("Following latest")).toBeDefined();
      await fixture.user.click(screen.getByRole("button", { name: "Unlink" }));
      expect(await screen.findByRole("button", { name: `Link to ${label}` })).toBeDefined();
      expect(unlink).toHaveBeenCalledWith(
        { sessionId, lineageId: reportId, target },
        expect.anything(),
      );
    },
  );

  it("opens paused runtime views without resuming background work, exposes lifecycle controls and failures", async () => {
    const widgetMetadata = { ...metadata(2), kind: "widget" as const };
    const widget = { ...summary(), latest: widgetMetadata, global: true };
    const status = {
      lineageId: reportId,
      revision: 2,
      running: false,
      attachedRevision: 2,
      lastError: null,
      executable: true,
      backgroundPaused: true,
      schedules: [],
    };
    const runtimeStart = vi.fn<Client["artifacts"]["runtimeStart"]>(async () => ({
      ...status,
      running: true,
    }));
    const runtimeResume = vi.fn<Client["artifacts"]["runtimeResume"]>(async () => ({
      ...status,
      running: true,
      backgroundPaused: false,
    }));
    const runtimePause = vi.fn<Client["artifacts"]["runtimePause"]>(async () => status);
    const runtimeRestart = vi.fn<Client["artifacts"]["runtimeRestart"]>(async () => {
      throw new Error("Runtime failed to restart");
    });
    await using fixture = renderLibrary(
      {
        catalog: async () => page([widget]),
        detail: async () => ({ ...detail(), lineage: widget, links: [] }),
        history: async () => ({
          items: [widgetMetadata],
          offset: 0,
          limit: 50,
          total: 1,
          hasMore: false,
        }),
        readExact: async () => ({
          lineageId: reportId,
          metadata: widgetMetadata,
          snapshot: {
            protocol: "cake.artifact/v1",
            id: reportId,
            sessionId: "deleted-creator",
            revision: 2,
            title: widget.title,
            kind: "widget",
            payload: {
              language: "html",
              source: "<p>Counter</p>",
              brief: "Counter",
              generationSessionId: "private",
              browser: { digest: "b".repeat(64) },
              runtime: { source: "return { tools: {} };", tools: [] },
            },
            fallback: { markdown: "Counter" },
          },
        }),
        stateRead: async () => ({ lineageId: reportId, version: 0, value: null }),
        runtimeStatus: async () => status,
        runtimeStart,
        runtimeResume,
        runtimePause,
        runtimeRestart,
      },
      { open: async () => ({ token: "runtime-view", url: "cake-widget://document/runtime-view" }) },
    );
    await openReport(fixture.user);
    await screen.findByText("Background paused");
    expect(runtimeStart).not.toHaveBeenCalled();
    expect(runtimeResume).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Start runtime" }));
    await waitFor(() =>
      expect(runtimeStart).toHaveBeenCalledWith({ lineageId: reportId }, expect.anything()),
    );
    expect(screen.getByText("Background paused")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Resume background" }));
    await screen.findByText("Running");
    expect(runtimeResume).toHaveBeenCalledWith({ lineageId: reportId }, expect.anything());
    await fixture.user.click(screen.getByRole("button", { name: "Pause background" }));
    await screen.findByText("Background paused");
    await fixture.user.click(screen.getByRole("button", { name: "Restart runtime" }));
    await screen.findByText("Runtime failed to restart");
  });

  it("retains a global artifact, filters global scope, and deletes through the same backend operation", async () => {
    let retained = { ...summary(), description: "Quarterly analysis" };
    let deleted = false;
    const setGlobal = vi.fn<Client["artifacts"]["setGlobal"]>(async ({ global }) => {
      retained = { ...retained, global };
      return retained;
    });
    const remove = vi.fn<Client["artifacts"]["delete"]>(async () => {
      deleted = true;
    });
    const catalog = vi.fn<Client["artifacts"]["catalog"]>(async () =>
      page(deleted ? [] : [retained]),
    );
    await using fixture = renderLibrary({
      catalog,
      detail: async () => ({ ...detail(), lineage: retained }),
      setGlobal,
      delete: remove,
    });
    await openReport(fixture.user);
    expect(screen.getAllByText("Quarterly analysis").length).toBeGreaterThan(0);
    const retention = screen.getByRole("switch", { name: "Keep artifact globally" });
    expect(retention.getAttribute("aria-checked")).toBe("false");
    await fixture.user.click(retention);
    await waitFor(() => expect(retention.getAttribute("aria-checked")).toBe("true"));
    expect(setGlobal).toHaveBeenCalledWith(
      { lineageId: reportId, global: true },
      expect.anything(),
    );
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Artifact scope" }),
      "global",
    );
    await waitFor(() =>
      expect(catalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ global: true }),
        expect.anything(),
      ),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Delete artifact" }));
    await fixture.user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete artifact" }),
    );
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({ lineageId: reportId }, expect.anything()),
    );
    await screen.findByText("No artifacts match this view.");
  });

  it("shows backend retention failure without pretending the global setting changed", async () => {
    await using fixture = renderLibrary({
      setGlobal: async () => {
        throw new Error("Retention failed");
      },
    });
    await openReport(fixture.user);
    await fixture.user.click(screen.getByRole("switch", { name: "Keep artifact globally" }));
    await screen.findByText("Retention failed");
    expect(
      screen.getByRole("switch", { name: "Keep artifact globally" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("searches and filters the library, surfaces catalog failure, and retries from the search field", async () => {
    const table = { ...summary(appendixId), latest: { ...metadata(2), kind: "table" as const } };
    const catalog = vi
      .fn<Client["artifacts"]["catalog"]>()
      .mockResolvedValueOnce(page([summary(), table]))
      .mockRejectedValueOnce(new Error("Catalog temporarily unavailable"))
      .mockResolvedValueOnce(page());
    await using fixture = renderLibrary({ catalog });
    await screen.findByRole("button", { name: /Quarterly report/ });
    expect(screen.getByRole("button", { name: /Appendix/ })).toBeDefined();
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Filter artifacts by kind" }),
      "markdown",
    );
    expect(screen.queryByRole("button", { name: /Appendix/ })).toBeNull();
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Filter artifacts by kind" }),
      "all",
    );
    expect(screen.getByRole("button", { name: /Appendix/ })).toBeDefined();

    const search = screen.getByRole("searchbox", { name: "Search artifact library" });
    await fixture.user.type(search, "quarterly{Enter}");
    expect(await screen.findByText("Catalog temporarily unavailable")).toBeDefined();
    await fixture.user.type(search, "{Enter}");
    expect(await screen.findByRole("button", { name: /Quarterly report/ })).toBeDefined();
    expect(screen.queryByText("Catalog temporarily unavailable")).toBeNull();
    expect(screen.queryByRole("button", { name: /Appendix/ })).toBeNull();
    expect(catalog).toHaveBeenLastCalledWith(
      { search: "quarterly", offset: 0, limit: 50 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    catalog.mockResolvedValue(page([{ ...summary(), title: "Reconnected quarterly report" }]));
    await act(() => fixture.emit({ type: "renderer-events-ready", channel: "artifacts" }));
    expect(
      await screen.findByRole("button", { name: /Reconnected quarterly report/ }),
    ).toBeDefined();
    expect(catalog).toHaveBeenLastCalledWith(
      { search: "quarterly", offset: 0, limit: 50 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("reads more artifacts near the end of the list, retries a failed page and keeps them on update", async () => {
    const edges = installHistoryEdges();
    const more = (items: ArtifactLineageSummary[], offset: number, hasMore: boolean) => ({
      ...page(items),
      offset,
      total: 2,
      hasMore,
    });
    const catalog = vi
      .fn<Client["artifacts"]["catalog"]>()
      .mockResolvedValueOnce(more([summary()], 0, true))
      .mockRejectedValueOnce(new Error("Catalog temporarily unavailable"))
      .mockResolvedValueOnce(more([summary(appendixId)], 1, false));
    await using fixture = renderLibrary({ catalog });
    await screen.findByRole("button", { name: /Quarterly report/ });
    expect(screen.getByText("2 artifacts")).toBeDefined();
    await edges.reach("newer");
    expect(screen.getByRole("alert").textContent).toBe("Catalog temporarily unavailable");
    expect(screen.getByRole("button", { name: /Quarterly report/ })).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Retry loading more artifacts" }));
    expect(await screen.findByRole("button", { name: /Appendix/ })).toBeDefined();
    expect(catalog.mock.calls.map(([input]) => input?.offset)).toEqual([0, 1, 1]);

    catalog
      .mockResolvedValueOnce(more([summary()], 0, true))
      .mockResolvedValueOnce(more([{ ...summary(appendixId), title: "New appendix" }], 1, false));
    await act(() => fixture.emit({ type: "renderer-events-ready", channel: "artifacts" }));
    expect(await screen.findByRole("button", { name: /New appendix/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Quarterly report/ })).toBeDefined();
  });

  it("keeps the latest search results when an earlier catalog response arrives late", async () => {
    const older = gate<ArtifactLineagePage>();
    const newer = gate<ArtifactLineagePage>();
    const catalog = vi
      .fn<Client["artifacts"]["catalog"]>()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    await using fixture = renderLibrary({ catalog });
    await fixture.user.type(
      screen.getByRole("searchbox", { name: "Search artifact library" }),
      "appendix{Enter}",
    );
    await act(async () => newer.resolve(page([summary(appendixId)])));
    expect(screen.getByRole("button", { name: /Appendix/ })).toBeDefined();
    await act(async () => older.resolve(page()));
    expect(screen.getByRole("button", { name: /Appendix/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Quarterly report/ })).toBeNull();
  });

  it("pages and retries revision history, compares historical content, then restores it as a new latest", async () => {
    let restored = false;
    let olderAttempts = 0;
    const history = vi.fn<Client["artifacts"]["history"]>(async ({ offset }) => {
      if (offset === 0)
        return {
          items: Array.from({ length: 50 }, (_, index) => metadata((restored ? 53 : 52) - index)),
          offset: 0,
          limit: 50,
          total: restored ? 53 : 52,
          hasMore: true,
        };
      if (++olderAttempts === 1) throw new Error("History temporarily unavailable");
      return {
        items: [metadata(3), metadata(2), metadata(1)],
        offset: 50,
        limit: 50,
        total: 52,
        hasMore: false,
      };
    });
    const restoredArtifact: ArtifactRevision = {
      lineageId: reportId,
      metadata: { ...metadata(53), restoredFromRevision: revisionNumber(1) },
      snapshot: { ...revision(reportId, 1).snapshot, revision: 53 },
    };
    const restore = vi.fn<Client["artifacts"]["restore"]>(async () => {
      restored = true;
      return restoredArtifact;
    });
    await using fixture = renderLibrary({
      catalog: async () => page([summary(reportId, 52)]),
      detail: async () =>
        restored
          ? {
              ...detail(reportId, 53),
              lineage: {
                ...summary(reportId, 53),
                title: "Original draft title",
                latest: restoredArtifact.metadata,
              },
            }
          : detail(reportId, 52),
      readExact: async (id, selected) =>
        selected === 53 ? restoredArtifact : revision(id, selected),
      history,
      restore,
    });
    await openReport(fixture.user);
    expect(await screen.findByText("report content r52")).toBeDefined();
    expect(screen.getByText("Shared with workgroup")).toBeDefined();
    expect(screen.getByText(/revision 52 of 52, the latest$/)).toBeDefined();
    expect(screen.getByText("Following latest")).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy exact revision reference" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy readable path" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Pin r52" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Unlink" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Linked sessions" })).toBeDefined();
    expect(
      within(screen.getByRole("main").parentElement!).getByRole("complementary"),
    ).toBeDefined();
    const revisions = screen.getByRole("combobox", { name: "Selected artifact revision" });
    expect(within(revisions).getAllByRole("option")).toHaveLength(50);
    await fixture.user.click(screen.getByRole("button", { name: "Load older revisions" }));
    expect(await screen.findByText("History temporarily unavailable")).toBeDefined();
    expect(screen.getByText("report content r52")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Retry revision history" }));
    await waitFor(() => expect(within(revisions).getAllByRole("option")).toHaveLength(52));
    expect(
      within(revisions)
        .getAllByRole("option")
        .map((option) => option.getAttribute("value")),
    ).toEqual(Array.from({ length: 52 }, (_, index) => String(52 - index)));
    expect(screen.queryByText("History temporarily unavailable")).toBeNull();
    expect(history).toHaveBeenLastCalledWith(
      { lineageId: reportId, offset: 50, limit: 50 },
      expect.anything(),
    );
    await fixture.user.selectOptions(revisions, "1");
    expect(await screen.findByText("report content r1")).toBeDefined();
    expect(screen.getByRole("heading", { level: 1, name: "Quarterly report" })).toBeDefined();
    expect(screen.getByText(/revision 1 of 52, an earlier revision$/)).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Compare with latest" }));
    const comparison = await screen.findByRole("region", { name: "Revision comparison" });
    expect(within(comparison).getByText("report content r1")).toBeDefined();
    expect(within(comparison).getByText("report content r52")).toBeDefined();
    await confirmRestore(fixture.user);
    expect(await screen.findByText(/revision 53 of 53, the latest$/)).toBeDefined();
    expect(await screen.findByText("report content r1")).toBeDefined();
    expect(screen.getByRole("heading", { level: 1, name: "Original draft title" })).toBeDefined();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(restore).toHaveBeenCalledWith(
      {
        sessionId: "session-1",
        lineageId: reportId,
        sourceRevision: 1,
        expectedLatestRevision: 52,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("ignores comparisons from another selection and earlier repeated comparison requests", async () => {
    const oldSelection = gate<ArtifactTextComparison>();
    const older = gate<ArtifactTextComparison>();
    const newer = gate<ArtifactTextComparison>();
    const compareText = vi
      .fn<Client["artifacts"]["compareText"]>()
      .mockReturnValueOnce(oldSelection.promise)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    await using fixture = renderLibrary({
      catalog: async () => page([summary(), summary(appendixId)]),
      compareText,
    });
    await openReport(fixture.user);
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Selected artifact revision" }),
      "1",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Compare with latest" }));
    await fixture.user.click(screen.getByRole("button", { name: /Appendix/ }));
    await screen.findByText("appendix content r2");
    await act(async () =>
      oldSelection.resolve({
        lineageId: reportId,
        fromRevision: revisionNumber(1),
        toRevision: revisionNumber(2),
        fromText: "Old report",
        toText: "Old report latest",
      }),
    );
    expect(screen.queryByRole("region", { name: "Revision comparison" })).toBeNull();

    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Selected artifact revision" }),
      "1",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Compare with latest" }));
    await fixture.user.click(screen.getByRole("button", { name: "Compare with latest" }));
    const result = {
      lineageId: appendixId,
      fromRevision: revisionNumber(1),
      toRevision: revisionNumber(2),
      fromText: "Current comparison",
      toText: "Current latest",
    };
    await act(async () => newer.resolve(result));
    expect(screen.getByText("Current comparison")).toBeDefined();
    await act(async () => older.resolve({ ...result, fromText: "Outdated comparison" }));
    expect(screen.getByText("Current comparison")).toBeDefined();
    expect(screen.queryByText("Outdated comparison")).toBeNull();
  });

  it("keeps historical content and latest metadata visible when a restore conflicts", async () => {
    const restore = vi.fn<Client["artifacts"]["restore"]>(async () => {
      throw new Error("Latest revision changed");
    });
    await using fixture = renderLibrary({ restore });
    await openReport(fixture.user);
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Selected artifact revision" }),
      "1",
    );
    await screen.findByText("report content r1");
    await confirmRestore(fixture.user);
    await screen.findByText("Latest revision changed");
    await fixture.user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.getByText("report content r1")).toBeDefined();
    expect(screen.getByText(/revision 1 of 2, an earlier revision$/)).toBeDefined();
    expect(screen.getByText("Latest revision changed")).toBeDefined();
  });
});
