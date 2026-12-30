/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { applySnapshot } from "r-state-tree";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { SessionCatalogUpdate } from "../../../src/contracts/application/catalog-data";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { ConversationNavigator } from "../../../src/renderer/components/conversation-navigator";
import {
  fixtureTimestamp,
  projectRecord,
  sessionSummary,
  type SessionSummaryFixture,
} from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const projectPath = "/project";
const sessionId = "10000000-0000-4000-8000-000000000001";
function summary(id: string, overrides: Partial<SessionSummaryFixture> = {}) {
  return sessionSummary({ sessionId: id, projectPath, projectName: "Project", ...overrides });
}
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
it.each(["later lookup", "title", "background title", "activity", "removal"] as const)(
  "keeps %s evidence over a delayed lookup",
  async (change) => {
    const old = deferred<SessionSummaryFixture>();
    const lookup = vi
      .fn<Client["projectSessions"]["lookup"]>(async () => summary(sessionId, { title: "latest" }))
      .mockImplementationOnce(() => old.promise);
    using f = createRendererStoreFixture({
      sessions: [summary(sessionId)],
      client: { projectSessions: { lookup } },
    });
    const catalog = f.root.sessionCatalogStore;
    const read = catalog.lookup(sessionId);
    if (change === "later lookup") await catalog.lookup(sessionId);
    else if (change === "background title")
      applySessionSignalsUpdate(f.models.sessionCatalog, {
        _tag: "TitleChanged",
        sessionId,
        title: "latest",
      });
    else
      applySessionCatalogGroupUpdate(
        f.models.sessionCatalog,
        { projectPath, resolved: false },
        {
          _tag: "Event",
          revision: 1,
          event:
            change === "title"
              ? { _tag: "TitleChanged", sessionId, title: "latest" }
              : change === "activity"
                ? { _tag: "ActivityChanged", sessionId, running: true }
                : { _tag: "Removed", sessionId },
        },
      );
    old.resolve(summary(sessionId, { title: "obsolete" }));
    const result = await read;
    if (change === "removal") expect(result).toBeUndefined();
    else if (change === "activity") expect(result?.running).toBe(true);
    else expect(result?.title).toBe("latest");
    expect(catalog.find(sessionId)).toBe(result);
  },
);

async function renderCatalog(
  options: {
    sessions?: SessionSummaryFixture[];
    client?: TestClientOverrides;
  } = {},
) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: projectPath, name: "Project" })],
    sessions: options.sessions,
    client: {
      ...options.client,
      workspaces: {
        loadStagedSlashCommands: async () => [],
        generateSessionTitle: async () => undefined,
        ...options.client?.workspaces,
      },
    },
  });
  const { root } = fixture;
  root.sidebarStore.sessionListStore.setArchiveExpanded(projectPath, true);
  const staged = root.sessionRegistry.pendingSessions.prepareStaged(projectPath, sessionId);
  root.navigationStore.selectProjectSession(sessionId);
  root.sessionLayoutStore.ensureSession(sessionId);
  root.projectWorkbenchStore.showLoadedSession(sessionId);
  const view = render(
    <StoreProvider store={root}>
      <aside aria-label="Project sessions">
        <ConversationNavigator projectPath={projectPath} />
      </aside>
      <Chat store={staged.conversationSessionStore.chatStore} composerFocusEnabled={false} />
    </StoreProvider>,
  );
  return {
    root,
    user: userEvent.setup(),
    async publish(sessions: SessionSummaryFixture[]) {
      await act(async () =>
        applySnapshot(fixture.models.sessionCatalog, { sessions, resolvedHasMoreByProject: {} }),
      );
    },
    async publishLane(resolved: boolean, update: SessionCatalogUpdate) {
      await act(async () =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved },
          update,
        ),
      );
    },
    async publishUpdate(update: SessionCatalogUpdate) {
      await act(async () =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          update,
        ),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
/** Every row also shows its session-purpose glyph (b6cd0f2d); only activity glyphs vary here. */
function activityIndicators(row: HTMLElement) {
  return within(row)
    .queryAllByRole("img")
    .filter((image) => image.getAttribute("data-slot") !== "session-purpose");
}
function sidebar() {
  return within(screen.getByRole("complementary", { name: "Project sessions" }));
}
afterEach(cleanup);

describe("Session catalog lifecycle workflows", () => {
  it("restores a blocked recovery as needs-input in a fresh sidebar without opening or waking the session", async () => {
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
    const open = vi.fn<Client["projectSessions"]["open"]>();
    const blocked = summary("blocked", {
      title: "Interrupted task",
      unread: false,
      recoveryIssue: "A tool was interrupted. Confirm its result before continuing.",
    });
    // Reconstructing the Root from the same backend facts models window close/reopen.
    for (let reopen = 0; reopen < 2; reopen += 1) {
      using fixture = await renderCatalog({
        sessions: [blocked],
        client: { projectSessions: { open }, sessionChats: { prompt } },
      });
      const row = sidebar()
        .getByRole("button", { name: /^Interrupted task(?: |$)/ })
        .closest<HTMLElement>(".session-item")!;
      expect(within(row).getByRole("img", { name: "Needs your input" })).toBeTruthy();
      expect(within(row).queryByRole("img", { name: "Running" })).toBeNull();
      expect(prompt).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      await fixture.publish([blocked]);
      expect(within(row).getByRole("img", { name: "Needs your input" })).toBeTruthy();
    }
  });

  it.each([
    { outcome: "complete", unread: true, label: "Ready, unread" },
    { outcome: "failed", unread: false, label: null },
    { outcome: "failed", unread: true, label: "Ready, unread" },
    { outcome: "aborted", unread: true, label: "Ready, unread" },
    { outcome: "aborted", unread: false, label: null },
  ] as const)(
    "preserves closed/reopened $outcome activity without loading a transcript",
    async ({ outcome, unread, label }) => {
      const completed = summary("finished", {
        title: "Finished task",
        latestTurnOutcome: outcome,
        unread,
      });
      for (let reopen = 0; reopen < 2; reopen += 1) {
        using fixture = await renderCatalog({ sessions: [completed] });
        const row = sidebar()
          .getByRole("button", { name: /^Finished task(?: |$)/ })
          .closest<HTMLElement>(".session-item")!;
        if (label === null) expect(activityIndicators(row)).toEqual([]);
        else expect(within(row).getByRole("img", { name: label })).toBeTruthy();
        expect(within(row).queryByRole("img", { name: "Running" })).toBeNull();
        await fixture.publishUpdate({
          _tag: "Event",
          revision: 2,
          event: {
            _tag: "ActivityChanged",
            sessionId: "finished",
            running: true,
            latestTurnOutcome: null,
          },
        });
        expect(within(row).getByRole("img", { name: "Running" })).toBeTruthy();
        await fixture.publishUpdate({
          _tag: "Event",
          revision: 3,
          event: { _tag: "ActivityChanged", sessionId: "finished", running: false, unread: false },
        });
        expect(activityIndicators(row)).toEqual([]);
      }
    },
  );

  it("restores a successful continuation without resurrecting its retained launch failure", async () => {
    const completed = summary("continued", {
      title: "Continued task",
      latestTurnOutcome: "complete",
      cakeChatLaunch: {
        requesterSessionId: "chat",
        lastReport: {
          status: "failed",
          summary: "Old failure retained for inspection",
          reportedAt: "2026-01-02",
        },
      },
    });
    for (let reopen = 0; reopen < 2; reopen += 1) {
      using fixture = await renderCatalog({ sessions: [completed] });
      await fixture.publish([completed]);
      const row = sidebar()
        .getByRole("button", { name: /^Continued task(?: |$)/ })
        .closest<HTMLElement>(".session-item")!;
      expect(within(row).queryByRole("img", { name: "Error" })).toBeNull();
      expect(within(row).queryByRole("img", { name: "Needs your input" })).toBeNull();
    }
  });

  it("clears a blocked recovery only on an authoritative retry update, then preserves normal unread settlement", async () => {
    using fixture = await renderCatalog({
      sessions: [
        summary("retry", {
          title: "Retry task",
          recoveryIssue: "Confirm the interrupted command before retrying.",
        }),
      ],
    });
    const row = () =>
      sidebar()
        .getByRole("button", { name: /^Retry task(?: |$)/ })
        .closest<HTMLElement>(".session-item")!;
    expect(within(row()).getByRole("img", { name: "Needs your input" })).toBeTruthy();
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 2,
      event: { _tag: "ActivityChanged", sessionId: "retry", running: false, unread: false },
    });
    expect(within(row()).getByRole("img", { name: "Needs your input" })).toBeTruthy();
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 3,
      event: { _tag: "ActivityChanged", sessionId: "retry", running: true, recoveryIssue: null },
    });
    expect(within(row()).getByRole("img", { name: "Running" })).toBeTruthy();
    expect(within(row()).queryByRole("img", { name: "Needs your input" })).toBeNull();
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 4,
      event: { _tag: "ActivityChanged", sessionId: "retry", running: false, unread: true },
    });
    expect(within(row()).getByRole("img", { name: "Ready, unread" })).toBeTruthy();
  });
  it("shows a finished background turn as unread but clears it for the selected session", async () => {
    const setSessionUnread = vi.fn<Client["workspaces"]["setSessionUnread"]>(
      async () => ({}) as never,
    );
    using fixture = await renderCatalog({
      sessions: [
        summary(sessionId, { title: "Selected" }),
        summary("background", { title: "Background" }),
      ],
      client: { workspaces: { setSessionUnread } },
    });
    const row = (name: RegExp) =>
      sidebar().getByRole("button", { name }).closest<HTMLElement>(".session-item")!;
    const finished = (revision: number, id: string) =>
      fixture.publishUpdate({
        _tag: "Event",
        revision,
        event: { _tag: "ActivityChanged", sessionId: id, running: false, unread: true },
      });
    await finished(2, "background");
    expect(within(row(/^Background /)).getByRole("img", { name: "Ready, unread" })).toBeTruthy();
    expect(setSessionUnread).not.toHaveBeenCalled();
    // The user watched the selected session finish, so its backend mark is cleared.
    await finished(3, sessionId);
    expect(setSessionUnread).toHaveBeenCalledExactlyOnceWith(sessionId, false, expect.anything());
  });

  it("keeps a reminder the user set on the selected session", async () => {
    const setSessionUnread = vi.fn<Client["workspaces"]["setSessionUnread"]>(
      async () => ({}) as never,
    );
    using fixture = await renderCatalog({
      sessions: [summary(sessionId, { title: "Selected" })],
      client: { workspaces: { setSessionUnread } },
    });
    await act(() => fixture.root.sidebarStore.setSessionUnread(sessionId, true));
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 2,
      event: { _tag: "StatusChanged", sessionId, resolved: false, unread: true },
    });
    expect(setSessionUnread.mock.calls.map(([, unread]) => unread)).toEqual([true]);
  });

  it("moves an unopened session by its last update when its background turn settles", async () => {
    using fixture = await renderCatalog({
      sessions: [
        summary("newer", {
          title: "Newer",
          createdAt: "2026-01-02T00:00:00.000Z",
          modifiedAt: "2026-01-02T00:00:00.000Z",
        }),
        summary("background", { title: "Background", modifiedAt: "2026-01-01T00:00:00.000Z" }),
      ],
    });
    const order = () =>
      sidebar()
        .getAllByRole("button", { name: /^(Newer|Background) / })
        .map((button) => button.closest(".session-item")?.getAttribute("data-session-id"));
    expect(order()).toEqual(["newer", "background"]);
    const settled = (revision: number, modifiedAt: string) =>
      fixture.publishUpdate({
        _tag: "Event",
        revision,
        event: { _tag: "ActivityChanged", sessionId: "background", running: false, modifiedAt },
      });
    // Settlement updates transcript time, which orders read rows.
    await settled(2, "2026-01-03T00:00:00.000Z");
    expect(order()).toEqual(["background", "newer"]);
    // An older, out-of-order time never moves it back.
    await settled(3, "2026-01-01T12:00:00.000Z");
    expect(order()).toEqual(["background", "newer"]);
  });

  it("shows background child activity without opening it, then clears it on settlement", async () => {
    const child = summary("child", {
      title: "Background worker",
      familyId: "family",
      familyParentSessionId: "parent",
      familyDepth: 1,
    });
    const parent = summary("parent", {
      title: "Parent",
      familyId: "family",
      familyParentSessionId: "parent",
      familyChildSessionIds: ["child"],
      familyDepth: 0,
    });
    const open = vi.fn<Client["projectSessions"]["open"]>();
    using fixture = await renderCatalog({
      sessions: [parent],
      client: { projectSessions: { open } },
    });
    // The child arrives after the sidebar is mounted, already accepted by the backend.
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 2,
      event: {
        _tag: "UpsertedBatch",
        sessions: [parent, { ...child, running: true }],
      },
    });
    const row = () =>
      sidebar()
        .getByRole("button", { name: /^Background worker(?: |$)/ })
        .closest<HTMLElement>(".session-item")!;
    expect(within(row()).getByRole("img", { name: "Running" })).toBeTruthy();
    const parentRow = () =>
      sidebar()
        .getByRole("button", { name: /^Parent / })
        .closest<HTMLElement>('[data-slot="conversation-navigator-row"]')!;
    expect(within(parentRow()).getByRole("img", { name: "Running" })).toBeTruthy();
    expect(within(parentRow()).queryByLabelText(/running descendants/)).toBeNull();
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 3,
      event: {
        _tag: "ActivityChanged",
        sessionId: "child",
        running: false,
      },
    });
    expect(within(row()).queryByRole("img", { name: "Running" })).toBeNull();
    expect(within(parentRow()).queryByRole("img", { name: "Running" })).toBeNull();
    expect(within(parentRow()).queryByLabelText(/running descendants/)).toBeNull();
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 4,
      event: {
        _tag: "StatusChanged",
        sessionId: "child",
        resolved: false,
        unread: true,
      },
    });
    expect(within(row()).getByRole("img", { name: "Ready, unread" })).toBeTruthy();
    await fixture.publishUpdate({
      _tag: "Event",
      revision: 5,
      event: {
        _tag: "ActivityChanged",
        sessionId: "child",
        running: true,
      },
    });
    expect(within(row()).getByRole("img", { name: "Running" })).toBeTruthy();
    expect(within(parentRow()).getByRole("img", { name: "Running" })).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps one resolved row when independently observed lanes overlap and ignores late active events", async () => {
    using fixture = await renderCatalog();
    const active = () => screen.queryByRole("region", { name: "My Sessions" });
    const resolved = within(screen.getByRole("region", { name: "Resolved sessions" }));
    const moving = summary("moving", { title: "Moving conversation" });
    await fixture.publishLane(false, { _tag: "Snapshot", revision: 1, sessions: [moving] });
    expect(within(active()!).getByRole("button", { name: /^Moving conversation / })).toBeDefined();
    await fixture.publishLane(true, {
      _tag: "Snapshot",
      revision: 1,
      sessions: [{ ...moving, resolved: true, workingDirectory: "/resolved/project" }],
    });
    expect(active()).toBeNull();
    expect(resolved.getAllByRole("button", { name: /^Moving conversation / })).toHaveLength(1);
    for (const event of [
      { _tag: "StatusChanged", sessionId: "moving", resolved: false, unread: false },
      { _tag: "TitleChanged", sessionId: "moving", title: "Stale active title" },
      { _tag: "Removed", sessionId: "moving" },
      { _tag: "RemovedBatch", sessionIds: ["moving"] },
    ] as const) {
      await fixture.publishLane(false, { _tag: "Event", revision: 2, event });
    }
    expect(resolved.getAllByRole("button", { name: /^Moving conversation / })).toHaveLength(1);
    expect(active()).toBeNull();
    await fixture.publishLane(true, {
      _tag: "Event",
      revision: 3,
      event: { _tag: "Removed", sessionId: "moving" },
    });
    expect(resolved.queryByRole("button", { name: /^Moving conversation / })).toBeNull();
  });

  it("updates a persisted row's live title but waits for catalog authority before adding an early title", async () => {
    using fixture = await renderCatalog({
      sessions: [summary("existing", { title: "Old title" })],
    });
    await fixture.publishLane(false, {
      _tag: "Event",
      revision: 2,
      event: { _tag: "TitleChanged", sessionId: "existing", title: "Live title" },
    });
    await fixture.publishLane(false, {
      _tag: "Event",
      revision: 3,
      event: { _tag: "TitleChanged", sessionId: "unpersisted", title: "Early title" },
    });
    expect(sidebar().getAllByRole("button", { name: /^Live title / })).toHaveLength(1);
    expect(sidebar().queryByRole("button", { name: /^Old title / })).toBeNull();
    expect(sidebar().queryByRole("button", { name: /^Early title / })).toBeNull();
    await fixture.publishLane(false, {
      _tag: "Event",
      revision: 4,
      event: { _tag: "Upserted", session: summary("unpersisted", { title: "Persisted title" }) },
    });
    expect(sidebar().getByRole("button", { name: /^Persisted title / })).toBeDefined();
  });

  it("keeps resolved pagination available until the observed catalog reports its final page", async () => {
    using fixture = await renderCatalog();
    const resolved = within(screen.getByRole("region", { name: "Resolved sessions" }));
    const first = summary("archive-one", { title: "First archive", resolved: true });
    await fixture.publishLane(true, {
      _tag: "Snapshot",
      revision: 1,
      sessions: [first],
      hasMore: true,
    });
    await fixture.user.click(resolved.getByRole("button", { name: "Show more" }));
    expect(resolved.getByRole("button", { name: "Show more" })).toBeDefined();
    await fixture.publishLane(true, {
      _tag: "Snapshot",
      revision: 2,
      sessions: [first, summary("archive-two", { title: "Final archive", resolved: true })],
      hasMore: false,
    });
    expect(resolved.getByRole("button", { name: /^First archive / })).toBeDefined();
    expect(resolved.getByRole("button", { name: /^Final archive / })).toBeDefined();
    expect(resolved.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it.each(["before", "after"] as const)(
    "replaces the submitted title with authority arriving %s start completes, without resurrecting it on removal",
    async (timing) => {
      const started = deferred<Awaited<ReturnType<Client["projectSessions"]["start"]>>>();
      const start = vi.fn<Client["projectSessions"]["start"]>(() => started.promise);
      using fixture = await renderCatalog({ client: { projectSessions: { start } } });
      await fixture.user.type(
        screen.getByRole("combobox", { name: "Message" }),
        "Build the catalog",
      );
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(sidebar().getAllByRole("button", { name: /^Build the catalog / })).toHaveLength(1);
      const authoritative = [summary(sessionId, { title: "Authoritative title", messageCount: 1 })];
      const finish = async () =>
        act(async () => started.resolve(TurnId.make("20000000-0000-4000-8000-000000000001")));
      if (timing === "before") {
        await fixture.publish(authoritative);
        await finish();
      } else {
        await finish();
        await fixture.publish(authoritative);
      }
      expect(sidebar().getAllByRole("button", { name: /^Authoritative title / })).toHaveLength(1);
      expect(sidebar().queryByRole("button", { name: /^Build the catalog / })).toBeNull();
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId,
          workingDirectory: projectPath,
          text: "Build the catalog",
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      await fixture.publish([]);
      expect(sidebar().queryByRole("button", { name: /^Authoritative title / })).toBeNull();
      expect(sidebar().queryByRole("button", { name: /^Build the catalog / })).toBeNull();
    },
  );

  it("orders zero-message Pi sessions by last update", async () => {
    using fixture = await renderCatalog({
      sessions: [
        summary("empty-pi", {
          title: "Empty Pi session",
          messageCount: 0,
          modifiedAt: "2026-02-01T00:00:00.000Z",
        }),
        summary("recent", { title: "Recent conversation", modifiedAt: "2026-03-01T00:00:00.000Z" }),
      ],
    });
    const rows = () =>
      sidebar().getAllByRole("button", {
        name: /^(Empty Pi session|Recent conversation) /,
      });
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining("Recent conversation"),
      expect.stringContaining("Empty Pi session"),
    ]);
    await fixture.publish([
      summary("empty-pi", {
        title: "Empty Pi session",
        messageCount: 0,
        modifiedAt: "2026-04-01T00:00:00.000Z",
      }),
      summary("recent", { title: "Recent conversation", modifiedAt: "2026-03-01T00:00:00.000Z" }),
    ]);
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining("Empty Pi session"),
      expect.stringContaining("Recent conversation"),
    ]);
  });
});
