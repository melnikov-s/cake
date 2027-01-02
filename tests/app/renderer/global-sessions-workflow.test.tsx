/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { effect, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { WorkspaceNavigator } from "../../../src/renderer/components/workspace-navigator";
import type { Client } from "../../../src/renderer/client/Client";
import { conversationNavigationKey } from "../../../src/renderer/lib/conversation-navigation-tree";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import { CakeChatSummary } from "../../../src/renderer/models/CakeChatSummary";
import { Project } from "../../../src/renderer/models/Project";
import { SessionSummary } from "../../../src/renderer/models/SessionSummary";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";
import { fixtureTimestamp, projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { withTooltip } from "./tooltip-query";

const alpha = "/alpha";
const beta = "/beta";
const alphaChat = `project-chat:${"a".repeat(64)}`;
const betaChat = `project-chat:${"b".repeat(64)}`;
const delegatedPath = "/delegated";
const archivePath = "/history";
const emptyPath = "/empty";
const delegatedChat = `project-chat:${"d".repeat(64)}`;
const archiveChat = `project-chat:${"c".repeat(64)}`;

function renderSessions(
  projectPath?: string,
  extraSessions = 0,
  mixed = false,
  {
    resolve,
    snapshot,
  }: { resolve?: Client["projectSessions"]["resolve"]; snapshot?: StoreSnapshot } = {},
) {
  const open = vi.fn(async () => undefined);
  const fixture = createRendererStoreFixture({
    snapshot,
    projects: [
      projectRecord({ path: alpha, name: "Alpha" }),
      projectRecord({ path: beta, name: "Beta" }),
      ...(mixed
        ? [
            projectRecord({ path: delegatedPath, name: "Delegated project" }),
            projectRecord({ path: archivePath, name: "History only" }),
            projectRecord({ path: emptyPath, name: "Empty project" }),
          ]
        : []),
    ],
    client: { projectSessions: { open, ...(resolve ? { resolve } : {}) } },
    sessions: [
      sessionSummary({
        sessionId: "alpha-session",
        title: "Shared title",
        projectPath: alpha,
        familyChildSessionIds: ["child"],
        purpose: "delegated",
      }),
      sessionSummary({
        sessionId: "beta-session",
        title: "Shared title",
        projectPath: beta,
        running: true,
        unread: true,
      }),
      sessionSummary({
        sessionId: "child",
        title: "Nested task",
        projectPath: alpha,
        familyParentSessionId: "alpha-session",
      }),
      sessionSummary({
        sessionId: "alpha-resolved",
        title: "Archived Alpha",
        projectPath: alpha,
        resolved: true,
      }),
      sessionSummary({
        sessionId: "beta-resolved",
        title: "Archived Beta",
        projectPath: beta,
        resolved: true,
      }),
      sessionSummary({
        sessionId: "unregistered",
        title: "Unregistered project",
        projectPath: "/removed",
      }),
      ...(mixed
        ? [
            sessionSummary({
              sessionId: "delegated-lead",
              title: "Worker lead",
              projectPath: delegatedPath,
              purpose: "delegated",
              running: true,
              unread: true,
              familyChildSessionIds: ["delegated-child"],
              cakeChatLaunch: { requesterSessionId: CAKE_CHAT_SESSION_ID },
            }),
            sessionSummary({
              sessionId: "delegated-child",
              title: "Worker child",
              projectPath: delegatedPath,
              purpose: "delegated",
              familyParentSessionId: "delegated-lead",
            }),
            ...Array.from({ length: 14 }, (_, index) =>
              sessionSummary({
                sessionId: `history-${String(index).padStart(2, "0")}`,
                projectPath: archivePath,
                resolved: true,
              }),
            ),
          ]
        : []),
      ...Array.from({ length: extraSessions }, (_, index) =>
        sessionSummary({ sessionId: `extra-${index}`, projectPath: beta }),
      ),
    ],
  });
  fixture.models.cakeChatCatalog.sessions.push(
    CakeChatSummary.create({
      sessionId: alphaChat,
      projectPath: alpha,
      title: "Alpha / Project Chat",
      createdAt: fixtureTimestamp,
      modifiedAt: fixtureTimestamp,
      messageCount: 1,
    }),
  );
  if (mixed) {
    fixture.models.cakeChatCatalog.sessions.push(
      CakeChatSummary.create({ sessionId: betaChat, projectPath: beta, title: "Beta" }),
      CakeChatSummary.create({
        sessionId: delegatedChat,
        projectPath: delegatedPath,
        title: "Delegated project",
      }),
      CakeChatSummary.create({
        sessionId: archiveChat,
        projectPath: archivePath,
        title: "History only",
      }),
    );
  }
  fixture.root.navigationStore.selectCakeChat(
    projectPath === alpha ? alphaChat : CAKE_CHAT_SESSION_ID,
  );
  fixture.root.workspaceNavigatorStore.show("sessions");
  const view = render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigator />
    </StoreProvider>,
  );
  return {
    ...fixture,
    user: userEvent.setup(),
    ids: (selector: string) =>
      [...view.container.querySelectorAll<HTMLElement>('[data-slot="conversation-navigator-row"]')]
        .filter((row) => row.matches(selector))
        .map((row) => row.dataset.sessionId),
    navigator: fixture.root.conversationNavigatorStore,
    row(id: string) {
      const row = view.container.querySelector<HTMLElement>(
        `[data-slot="conversation-navigator-row"][data-session-id="${id}"]`,
      );
      if (!row) throw new Error(`Missing session row: ${id}`);
      return row;
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

afterEach(cleanup);

describe("Workspace session scopes", () => {
  it("switches between the project list and My Sessions from both project and global chat", async () => {
    using fixture = renderSessions(alpha, 0, true);
    const { root, user, navigator } = fixture;
    const ids = () => fixture.ids("[data-session-id]");
    act(() =>
      applySessionSignalsUpdate(fixture.models.sessionCatalog, {
        _tag: "Snapshot",
        sessions: fixture.models.sessionCatalog.sessions
          .filter(({ resolved }) => !resolved)
          .map(
            ({
              sessionId,
              projectPath,
              workingDirectory,
              purpose,
              familyParentSessionId,
              running,
              unread,
            }) => ({
              sessionId,
              projectPath,
              workingDirectory,
              purpose,
              familyParentSessionId,
              running,
              unread,
            }),
          ),
      }),
    );
    expect(ids()).toEqual([alphaChat, "alpha-session", "child"]);
    expect(screen.queryByRole("region", { name: "Beta" })).toBeNull();
    const scoped = within(screen.getByRole("region", { name: "Project Sessions" }));
    // Alpha's delegated lead belongs to its user child's family, so nothing is Delegated.
    expect(scoped.getByRole("heading", { name: "My Sessions" })).toBeTruthy();
    expect(scoped.queryByRole("button", { name: "My Sessions" })).toBeNull();
    expect(scoped.queryByRole("heading", { name: "Delegated" })).toBeNull();
    act(() => navigator.setQuery(alpha, "no such session"));
    expect(scoped.getByRole("heading", { name: "My Sessions" })).toBeTruthy();
    act(() => navigator.setQuery(alpha, ""));
    expect(
      screen
        .getByRole("button", { name: /^Project Sessions, 0 running, 0 unread/ })
        .getAttribute("data-tooltip"),
    ).toContain("3 total in this project");

    // A delegated parent still belongs to the My sessions lane with its user child.
    act(() => root.sidebarStore.sessionListStore.setArchiveExpanded(alpha, true));
    expect(ids()).toContain("alpha-resolved");
    const mine = screen.getByRole("button", { name: "My Sessions, 2 total across all projects" });
    expect(mine.textContent).toBe("My Sessions 2");
    await user.click(mine);
    expect(ids()).toEqual(["alpha-session", "beta-session"]);
    expect(screen.queryByRole("region", { name: "Empty project" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delegated" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolved sessions" })).toBeNull();
    expect(
      new Set(navigator.metadataTargets(alpha, true).map(({ sessionId }) => sessionId)),
    ).toEqual(new Set(["alpha-session", "child", "beta-session"]));
    expect(root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual(
      expect.arrayContaining([
        { projectPath: emptyPath, resolved: false },
        { projectPath: beta, resolved: false },
      ]),
    );
    expect(
      root.sidebarStore.sessionListStore.projectSessionCatalogQueries.some(
        ({ resolved }) => resolved,
      ),
    ).toBe(false);
    act(() => navigator.setQuery(alpha, "Worker child", true));
    expect(screen.getByText("No matching conversations")).toBeTruthy();
    act(() => {
      navigator.setQuery(alpha, "", true);
      root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
    });
    expect(screen.getByRole("region", { name: "My Sessions" })).toBeTruthy();
    expect(ids()).toContain("beta-session");
    await user.click(screen.getByRole("button", { name: /^All Sessions, 2 running, 1 unread/ }));
    expect(screen.queryByRole("region", { name: "Project Sessions" })).toBeNull();
    expect(screen.getByRole("region", { name: "All Sessions" })).toBeTruthy();
    const delegatedProject = within(screen.getByRole("region", { name: "Delegated project" }));
    await user.click(delegatedProject.getByRole("button", { name: "Expand Delegated project" }));
    await user.click(delegatedProject.getByRole("button", { name: "Delegated" }));
    expect(ids()).toEqual(
      expect.arrayContaining([
        "alpha-resolved",
        "beta-session",
        "delegated-lead",
        "delegated-child",
      ]),
    );
    expect(ids()).not.toContain(CAKE_CHAT_SESSION_ID);
  });
  it("shows project identity once under headings, retaining badges for ungrouped projects and aggregate counts", () => {
    using fixture = renderSessions();
    expect(screen.queryByText("Cake Chat", { exact: true })).toBeNull();
    expect(within(fixture.row(alphaChat)).getByRole("button", { name: "Alpha" })).toBeTruthy();
    expect(screen.getAllByText("Alpha", { exact: true })).toHaveLength(1);
    expect(fixture.row(alphaChat).querySelector('[data-slot="avatar"]')).not.toBeNull();
    for (const id of ["alpha-session", "child"]) {
      expect(fixture.row(id).querySelector('[data-slot="session-source"]')).toBeNull();
      expect(withTooltip("Alpha", fixture.row(id))).toEqual([]);
      const description = fixture.row(id).querySelector('[data-slot="session-description"]')!;
      expect(description.textContent).not.toMatch(/·$/);
    }
    const betaSource = withTooltip("Beta", fixture.row("beta-session"))[0]!;
    expect(betaSource.querySelector('[data-slot="avatar"]')).not.toBeNull();
    expect(fixture.row("alpha-session").querySelector('[data-slot="depth-rails"]')).toBeNull();
    expect(fixture.row("child").dataset.depth).toBe("2");
    expect(fixture.row("child").querySelectorAll('[data-slot="depth-rails"] > span')).toHaveLength(
      1,
    );
    expect(screen.queryByText("Unregistered project")).toBeNull();
    expect(screen.queryByText("Archived Alpha")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^(?:Project|All) Sessions, 1 running, 1 unread$/ })
        .dataset.tooltip,
    ).toContain("4 total in all projects");
  });

  it.each([undefined, alpha])(
    "excludes the permanent Cake Chat from search with focus %s",
    (projectPath) => {
      using fixture = renderSessions(projectPath, 0, true);
      expect(fixture.ids(`[data-session-id="${CAKE_CHAT_SESSION_ID}"]`)).toEqual([]);
      act(() => fixture.navigator.setQuery(projectPath, "Cake Chat"));
      expect(screen.getByText("No matching conversations")).toBeTruthy();
      act(() => fixture.navigator.setQuery(projectPath, "Worker child"));
      if (projectPath === undefined) {
        expect(fixture.row("delegated-child")).toBeTruthy();
        expect(fixture.row("delegated-lead")).toBeTruthy();
      } else expect(screen.getByText("No matching conversations")).toBeTruthy();
      act(() => fixture.navigator.setQuery(projectPath, ""));
      expect(screen.queryByText("Worker child")).toBeNull();
    },
  );

  it("counts cold membership but not activity-only identities before they become listable", () => {
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: alpha }), projectRecord({ path: beta })],
    });
    const { root, models } = fixture;
    using view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          <WorkspaceNavigator />
        </StoreProvider>,
      ),
    );
    const betaSession = {
      sessionId: "cold-beta",
      projectPath: beta,
      workingDirectory: beta,
      purpose: "user" as const,
      running: false,
      unread: false,
    };
    const starting = { ...betaSession, sessionId: "starting", running: true };
    act(() =>
      applySessionSignalsUpdate(models.sessionCatalog, {
        _tag: "Snapshot",
        sessions: [betaSession, { ...starting, awaitingTranscript: true }],
      }),
    );
    const expectTotal = (count: number) =>
      expect(
        screen.getByRole("button", { name: `My Sessions, ${count} total across all projects` })
          .textContent,
      ).toBe(`My Sessions ${count}`);
    expectTotal(1);
    expect(models.sessionCatalog.find(betaSession.sessionId)).toBeUndefined();
    expect(root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual([]);
    act(() =>
      applySessionSignalsUpdate(models.sessionCatalog, { _tag: "Upserted", session: starting }),
    );
    expectTotal(2);
    act(() =>
      applySessionSignalsUpdate(models.sessionCatalog, {
        _tag: "Resolved",
        sessionId: betaSession.sessionId,
      }),
    );
    expectTotal(1);
  });

  describe("a newly started session", () => {
    const sessionId = "started";
    const signal = {
      sessionId,
      projectPath: alpha,
      workingDirectory: alpha,
      purpose: "user" as const,
      running: true,
      unread: false,
      integration: "claude",
    };
    const startSession = (fixture: ReturnType<typeof renderSessions>) => {
      const pending = fixture.root.sessionRegistry.pendingSessions;
      const signalled = (update: Parameters<typeof applySessionSignalsUpdate>[1]) =>
        act(() => applySessionSignalsUpdate(fixture.models.sessionCatalog, update));
      act(() => {
        pending.prepareStaged(alpha, sessionId);
        pending.projectSubmission(sessionId, "Fix the build");
      });
      expect(fixture.row(sessionId).textContent).toContain("Fix the build");
      return {
        signalled,
        materialize: () => act(() => void pending.materialize(sessionId, alpha)),
      };
    };

    it.each(["before", "after"] as const)(
      "keeps one row when signals arrive %s the start reply and the list row comes later",
      (order) => {
        using fixture = renderSessions(alpha);
        const { signalled, materialize } = startSession(fixture);
        if (order === "after") materialize();
        signalled({ _tag: "Upserted", session: signal });
        if (order === "before") materialize();
        expect(fixture.row(sessionId).textContent).toContain("Fix the build");

        act(() => {
          fixture.models.sessionCatalog.sessions.push(
            SessionSummary.create(
              sessionSummary({ sessionId, title: "Build repair", projectPath: alpha }),
            ),
          );
        });
        expect(fixture.ids(`[data-session-id="${sessionId}"]`)).toEqual([sessionId]);
        expect(fixture.row(sessionId).textContent).toContain("Build repair");
        expect(fixture.root.sessionRegistry.pendingSessions.summaries).toEqual([]);
      },
    );

    it.each([
      { _tag: "Removed", sessionId },
      { _tag: "Resolved", sessionId },
      { _tag: "Reconciled", entries: [{ sessionId, resolved: false }] },
    ] as const)("drops the row when signals end it with $_tag before it is listed", (update) => {
      using fixture = renderSessions(alpha);
      const { signalled, materialize } = startSession(fixture);
      signalled({ _tag: "Upserted", session: signal });
      materialize();
      expect(fixture.row(sessionId)).toBeDefined();
      signalled(update);
      expect(fixture.ids(`[data-session-id="${sessionId}"]`)).toEqual([]);
      expect(fixture.root.sessionRegistry.pendingSessions.summaries).toEqual([]);
    });
  });

  it("uses background user ownership even if the user-owned row is not loaded", () => {
    using fixture = renderSessions(undefined, 0, true);
    const region = within(screen.getByRole("region", { name: "Delegated project" }));
    expect(region.getByRole("button", { name: "Expand Delegated project" })).toBeTruthy();
    const signal = {
      sessionId: "cold-mine",
      purpose: "user" as const,
      projectPath: delegatedPath,
      workingDirectory: delegatedPath,
      running: false,
      unread: false,
    };
    act(() =>
      applySessionSignalsUpdate(fixture.models.sessionCatalog, {
        _tag: "Snapshot",
        sessions: [signal, { ...signal, sessionId: "delegated-lead", purpose: "delegated" }],
      }),
    );
    expect(region.getByRole("button", { name: "Collapse Delegated project" })).toBeTruthy();
    expect(region.getByRole("button", { name: "Delegated" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    act(() =>
      applySessionSignalsUpdate(fixture.models.sessionCatalog, {
        _tag: "Resolved",
        sessionId: signal.sessionId,
      }),
    );
    expect(region.getByRole("button", { name: "Expand Delegated project" })).toBeTruthy();
  });

  it("keeps project and kind disclosures independent and reveals a selected delegated descendant", async () => {
    using fixture = renderSessions(undefined, 0, true);
    const project = within(screen.getByRole("region", { name: "Delegated project" }));
    const betaRegion = within(screen.getByRole("region", { name: "Beta" }));
    expect(betaRegion.getByRole("button", { name: "Collapse Beta" })).toBeTruthy();
    expect(project.queryByRole("button", { name: "Delegated" })).toBeNull();
    await fixture.user.click(project.getByRole("button", { name: "Expand Delegated project" }));
    const delegated = project.getByRole("button", { name: "Delegated" });
    expect(delegated.getAttribute("aria-expanded")).toBe("false");
    await fixture.user.click(delegated);
    await fixture.user.click(project.getByRole("button", { name: "Collapse Worker lead" }));
    await fixture.user.click(project.getByRole("button", { name: "Collapse Delegated project" }));
    expect(screen.queryByText("Worker lead")).toBeNull();
    act(() => fixture.root.navigationStore.selectProjectSession("delegated-child"));
    expect(fixture.row("delegated-child").dataset.navigationActive).toBe("true");
    expect(fixture.root.workspaceNavigatorStore.projectPath).toBe(delegatedPath);
    act(() => fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID));
    expect(project.getByRole("button", { name: "Expand Delegated project" })).toBeTruthy();
    await fixture.user.click(project.getByRole("button", { name: "Expand Delegated project" }));
    expect(project.getByRole("button", { name: "Delegated" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("nests and pages archives independently, including an archive-only project", async () => {
    using fixture = renderSessions(undefined, 0, true);
    const alphaRegion = () => within(screen.getByRole("region", { name: "Alpha" }));
    const history = () => within(screen.getByRole("region", { name: "History only" }));
    const archiveButton = (project: ReturnType<typeof within>) =>
      project.getByRole("button", { name: "Resolved sessions" });
    expect(history().queryByRole("button", { name: "Resolved sessions" })).toBeNull();
    act(() => {
      fixture.models.sessionCatalog.resolvedTotalByProject[archivePath] = 14;
      fixture.models.sessionCatalog.resolvedTotalByProject[alpha] = 1;
    });
    // Selecting an archive-only project's paged-out row reveals that project and archive.
    act(() => fixture.root.navigationStore.selectProjectSession("history-13"));
    expect(fixture.row("history-13").dataset.navigationActive).toBe("true");
    act(() => fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID));
    await fixture.user.click(history().getByRole("button", { name: "Expand History only" }));
    expect(
      alphaRegion()
        .getAllByRole("heading")
        .map((heading) => heading.getAttribute("aria-label")),
    ).toEqual(["My Sessions", "Resolved sessions"]);
    expect(archiveButton(alphaRegion()).getAttribute("aria-expanded")).toBe("false");
    expect(
      archiveButton(alphaRegion()).querySelector('[data-slot="group-count"]')?.textContent,
    ).toBe("1");
    expect(archiveButton(history()).getAttribute("aria-expanded")).toBe("true");
    expect(archiveButton(history()).querySelector('[data-slot="group-count"]')?.textContent).toBe(
      "14",
    );
    expect(history().queryByRole("heading", { name: "My Sessions" })).toBeNull();
    expect(history().queryByText("history-12")).toBeNull();
    await fixture.user.click(archiveButton(alphaRegion()));
    await fixture.user.click(history().getByRole("button", { name: "Show more" }));
    expect(history().getByText("history-12")).toBeTruthy();
    const list = fixture.root.sidebarStore.sessionListStore;
    expect(list.projectSessionCatalogQueries.filter(({ resolved }) => resolved)).toEqual(
      expect.arrayContaining([
        { projectPath: archivePath, resolved: true, limit: 20 },
        { projectPath: alpha, resolved: true, limit: 10 },
        { projectPath: beta, resolved: true, limit: 0 },
        { projectPath: delegatedPath, resolved: true, limit: 0 },
        { projectPath: emptyPath, resolved: true, limit: 0 },
      ]),
    );
    act(() => fixture.navigator.setQuery(undefined, "history-12"));
    expect(history().getByText("history-12")).toBeTruthy();
    expect(screen.queryByText("Archived Alpha")).toBeNull();
    act(() => fixture.navigator.setQuery(undefined, ""));
    await fixture.user.click(archiveButton(history()));
    expect(archiveButton(alphaRegion()).getAttribute("aria-expanded")).toBe("true");
    expect(history().queryByText("history-13")).toBeNull();
  });

  it("updates row identity when a containing project heading appears or disappears", () => {
    using fixture = renderSessions();
    expect(withTooltip("Beta", fixture.row("beta-session"))).toHaveLength(1);
    act(() =>
      fixture.models.cakeChatCatalog.sessions.push(
        CakeChatSummary.create({
          sessionId: betaChat,
          projectPath: beta,
          title: "Beta / Project Chat",
          createdAt: fixtureTimestamp,
          modifiedAt: fixtureTimestamp,
          messageCount: 1,
        }),
      ),
    );
    expect(screen.getAllByText("Beta", { exact: true })).toHaveLength(1);
    expect(fixture.row("beta-session").querySelector('[data-slot="session-source"]')).toBeNull();
    expect(fixture.row("beta-session").dataset.depth).toBe("1");
    for (const id of ["alpha-session", "beta-session"]) {
      expect(fixture.row(id).querySelector('[data-slot="depth-rails"]')).toBeNull();
    }
    expect(within(fixture.row("beta-session")).getByRole("img", { name: "Running" })).toBeTruthy();
    act(() => fixture.models.cakeChatCatalog.sessions.pop());
    expect(withTooltip("Beta", fixture.row("beta-session"))).toHaveLength(1);
    expect(fixture.row("beta-session").dataset.depth).toBe("0");
  });

  it("ranks My Sessions families across projects, with a project icon per session", async () => {
    using fixture = renderSessions(alpha, 40, true);
    const { root, models, user } = fixture;
    const ids = () => fixture.ids("[data-session-id]");
    const expectTotal = () => {
      const name = "My Sessions, 42 total across all projects";
      const tab = screen.getByRole("button", { name });
      expect(tab.textContent).toBe("My Sessions 42");
      expect(tab.dataset.tooltip).toBe(name);
      return tab;
    };
    const time = (day: number) => Date.UTC(2026, 0, day);
    act(() => {
      const update = (
        id: string,
        patch: Partial<NonNullable<ReturnType<typeof models.sessionCatalog.find>>>,
      ) => Object.assign(models.sessionCatalog.find(id)!, patch);
      update("alpha-session", {
        purpose: "user",
        unread: true,
        lastCompletedAt: time(8),
        modifiedAt: new Date(time(18)).toISOString(),
      });
      // Descendant unread and completion recency must not promote the family.
      update("child", { purpose: "delegated", unread: true, lastCompletedAt: time(25) });
      update("extra-0", { unread: true, lastCompletedAt: time(10), latestTurnOutcome: "failed" });
      update("extra-1", { lastCompletedAt: time(9) });
      for (let index = 2; index < 40; index++)
        update(`extra-${index}`, { modifiedAt: new Date(time(1)).toISOString() });
      update("extra-20", { modifiedAt: "" });
      // Actual live activity wins even before the catalog running bit catches up.
      const model = models.projectConversation("extra-19", beta);
      model.streaming = true;
    });
    await user.click(expectTotal());
    const mine = within(screen.getByRole("region", { name: "My Sessions" }));
    expect(mine.queryAllByRole("heading")).toEqual([]);
    expect(ids().slice(0, 3)).toEqual(["extra-0", "alpha-session", "extra-1"]);
    await user.click(mine.getByRole("button", { name: "Expand Shared title", expanded: false }));
    expect(
      within(fixture.row("alpha-session")).getByRole("img", { name: "Ready, unread" }),
    ).toBeTruthy();
    expect(within(fixture.row("child")).getByLabelText("Idle")).toBeTruthy();
    const first = ["extra-0", "alpha-session", "child", "extra-1"];
    expect(ids().slice(0, 4)).toEqual(first);
    act(() => {
      models.sessionCatalog.find("alpha-session")!.unread = false;
    });
    expect(ids().slice(0, 4)).toEqual(["extra-0", "extra-1", "alpha-session", "child"]);
    act(() => {
      models.sessionCatalog.find("alpha-session")!.unread = true;
    });
    for (const [id, project, depth] of [
      ["alpha-session", "Alpha", "0"],
      ["extra-0", "Beta", "0"],
      ["child", "Alpha", "1"],
    ] as const) {
      const icon = withTooltip(project, fixture.row(id))[0]!;
      expect(icon.querySelector('[data-slot="avatar"]')).not.toBeNull();
      expect(fixture.row(id).dataset.depth).toBe(depth);
    }

    expect(ids()).toHaveLength(43);
    // Running and unread still sorts with running work, not unread completions.
    expect(ids().slice(-3)).toEqual(["extra-20", "beta-session", "extra-19"]);
    expect(mine.queryByRole("button", { name: "Show more" })).toBeNull();

    await user.click(mine.getByRole("button", { name: "Collapse Shared title" }));
    const childConversation = models.projectConversation("child", alpha);
    act(() => {
      childConversation.streaming = true;
    });
    expect(ids().slice(-4)).toEqual(["extra-20", "alpha-session", "beta-session", "extra-19"]);
    expect(fixture.row("alpha-session").dataset.working).toBe("true");
    expect(
      within(fixture.row("alpha-session")).getByRole("img", { name: "Ready, unread" }),
    ).toBeTruthy();
    expect(ids()).not.toContain("child");
    expectTotal();
    act(() => {
      childConversation.streaming = false;
    });
    await user.click(mine.getByRole("button", { name: "Expand Shared title" }));

    act(() => root.navigationStore.selectCakeChat(betaChat));
    expect(root.workspaceNavigatorStore.projectPath).toBe(beta);
    expect(ids().slice(0, 4)).toEqual(first);
    expectTotal();
    const search = mine.getByRole("searchbox", { name: "Search sessions" });
    await user.type(search, "Nested task");
    expect(ids()).toEqual(["alpha-session", "child"]); // search retains family context, not headings
    expectTotal();
    await user.click(mine.getByRole("button", { name: "Clear search sessions" }));

    const model = root.sessionRegistry.load("alpha-session", alpha).model;
    act(() =>
      applyConversationSnapshot(model, {
        sessionId: "alpha-session",
        sessionFile: "/alpha/session.jsonl",
        parts: [],
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: [],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      }),
    );
    await user.click(
      within(fixture.row("alpha-session")).getByRole("button", { name: /^Shared title Alpha/ }),
    );
    await waitFor(() =>
      expect(root.appShellStore.activeConversation?.sessionId).toBe("alpha-session"),
    );
    expect(root.workspaceNavigatorStore.projectPath).toBe(alpha);
    expect(root.workspaceNavigatorStore.companionTab).toBe("chat");
  });

  it("starts families collapsed at each depth, without paging or hiding descendant search matches", async () => {
    using fixture = renderSessions(alpha, 40, true);
    const { root, models, user } = fixture;
    const ids = () => fixture.ids("[data-session-id]");
    const family = ["alpha-session", "child", "grandchild", "sibling"];
    act(() => {
      const catalog = models.sessionCatalog;
      catalog.find("alpha-session")!.modifiedAt = "2026-01-02T00:00:00Z";
      catalog.find("alpha-session")!.familyChildSessionIds = ["sibling", "child"];
      catalog.find("child")!.familyChildOrder = 0;
      catalog.find("child")!.familyChildSessionIds = ["grandchild"];
      catalog.sessions.push(
        SessionSummary.create(
          sessionSummary({
            sessionId: "grandchild",
            title: "Deep match",
            projectPath: alpha,
            purpose: "delegated",
            familyParentSessionId: "child",
          }),
        ),
        SessionSummary.create(
          sessionSummary({
            sessionId: "sibling",
            projectPath: alpha,
            familyChildOrder: 1,
            purpose: "delegated",
            familyParentSessionId: "alpha-session",
          }),
        ),
      );
      for (let index = 0; index < 10; index++)
        catalog.find(`extra-${index}`)!.modifiedAt = "2026-01-03T00:00:00Z";
    });
    await user.click(screen.getByRole("button", { name: /^My Sessions,/ }));
    const mine = within(screen.getByRole("region", { name: "My Sessions" }));
    const button = (name: string, expanded?: boolean) =>
      mine.getByRole("button", { name, expanded });
    const collapsedList = ids();
    expect(collapsedList).toHaveLength(42);
    expect(collapsedList[10]).toBe("alpha-session");
    for (const id of family.slice(1)) expect(collapsedList).not.toContain(id);
    expect(mine.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual(
      expect.arrayContaining([
        { projectPath: alpha, resolved: false },
        { projectPath: beta, resolved: false },
      ]),
    );
    expect(
      root.sidebarStore.sessionListStore.projectSessionCatalogQueries.every(
        (query) => !query.resolved && query.limit === undefined,
      ),
    ).toBe(true);
    await user.click(button("Expand Shared title", false));
    expect(ids().slice(10, 13)).toEqual(["alpha-session", "child", "sibling"]);
    expect(ids()).not.toContain("grandchild");
    await user.click(button("Expand Nested task", false));
    const fullList = ids();
    expect(fullList).toHaveLength(45);
    expect(fullList.slice(10, 14)).toEqual(family);
    expect(fixture.row("grandchild").dataset.depth).toBe("2");
    expect(
      fixture
        .row("grandchild")
        .querySelector('[data-slot="depth-rails"]')
        ?.getAttribute("data-depth"),
    ).toBe("2");
    await user.click(button("Collapse Shared title", true));
    expect(ids()).toEqual(collapsedList);
    // Project Sessions retains its own expansion state.
    await user.click(screen.getByRole("button", { name: /^Project Sessions,/ }));
    expect(ids()).toContain("grandchild");
    await user.click(screen.getByRole("button", { name: /^My Sessions,/ }));
    expect(button("Expand Shared title", false)).toBeTruthy();

    const search = mine.getByRole("searchbox", { name: "Search sessions" });
    await user.type(search, "Deep match");
    expect(ids()).toEqual(family.slice(0, 3));
    expect(mine.queryByRole("button", { name: "Show more" })).toBeNull();
    await user.click(button("Collapse Nested task", true));
    expect(ids()).toEqual(["alpha-session", "child"]);
    await user.click(button("Clear search sessions"));
    expect(ids()).toEqual(collapsedList);
    // Clearing search restores the closed root and the open nested parent beneath it.
    await user.click(button("Expand Shared title", false));
    expect(ids()).toEqual(fullList);
    await user.click(button("Collapse Nested task", true));
    act(() => root.navigationStore.selectProjectSession("grandchild"));
    expect(ids()).toEqual(fullList.filter((id) => id !== "grandchild"));
    await user.click(button("Expand Nested task", false));
    expect(fixture.row("grandchild").dataset.navigationActive).toBe("true");
  });

  it("honors explicit My Sessions disclosure from older window snapshots", async () => {
    const legacy: StoreSnapshot = {
      children: {
        conversationNavigatorStore: {
          state: { mySessionsCollapsed: { [conversationNavigationKey("alpha-session")]: false } },
        },
      },
    };
    let saved: StoreSnapshot | undefined;
    {
      using fixture = renderSessions(alpha, 0, false, { snapshot: legacy });
      await fixture.user.click(screen.getByRole("button", { name: /^My Sessions,/ }));
      expect(fixture.ids("[data-session-id]")).toContain("child");
      await fixture.user.click(screen.getByRole("button", { name: "Collapse Shared title" }));
      saved = toSnapshot(fixture.root);
    }
    expect(saved).toBeDefined();
    using restored = renderSessions(alpha, 0, false, { snapshot: saved });
    await restored.user.click(screen.getByRole("button", { name: /^My Sessions,/ }));
    expect(restored.ids("[data-session-id]")).toEqual(["alpha-session", "beta-session"]);
    await restored.user.click(screen.getByRole("button", { name: "Expand Shared title" }));
    expect(restored.ids("[data-session-id]")).toContain("child");
  });

  it("shows a family that was collapsed in the old sidebar, and forgets that state", () => {
    const sidebar: StoreSnapshot = {
      state: { navigationMode: "activity" },
      children: {
        sessionListStore: {
          state: {
            collapsedFamilies: { "alpha-session": true },
            expandedActiveGroups: { [alpha]: false },
          },
        },
      },
    };
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    using fixture = renderSessions(alpha, 0, false, {
      snapshot: { children: { sidebarStore: sidebar } },
    });
    warn.mockRestore();
    expect(fixture.ids("[data-session-id]")).toEqual([alphaChat, "alpha-session", "child"]);
    expect(JSON.stringify(toSnapshot(fixture.root))).not.toMatch(
      /collapsedFamilies|expandedActiveGroups|navigationMode/,
    );
  });

  it("resolves the hovered My Sessions root in another project with the shared family guardrails", async () => {
    const resolve = vi.fn<Client["projectSessions"]["resolve"]>();
    using fixture = renderSessions(alpha, 0, true, { resolve });
    const { root, models, user } = fixture;
    const catalog = models.sessionCatalog;
    resolve.mockImplementation(async ({ sessionId }) => {
      const target = catalog.find(sessionId)!;
      // Publish the same family transition an authoritative resolve returns.
      for (const session of catalog.sessions)
        if (session === target || (target.familyId && session.familyId === target.familyId))
          session.resolved = true;
    });
    act(() => {
      catalog.find("alpha-session")!.familyId = "alpha-family";
      catalog.find("child")!.familyId = "alpha-family";
      catalog.find("beta-session")!.title = "Peer session";
    });
    const ids = () => fixture.ids("[data-session-id]");
    const expectResolve = (id: string, title: string) =>
      within(fixture.row(id)).getByRole("button", { name: `Resolve ${title}` });
    const expectChildGuard = () =>
      expect(within(fixture.row("child")).queryByRole("button", { name: /^Resolve / })).toBeNull();
    expect(expectResolve("alpha-session", "Shared title")).toBeTruthy();
    expectChildGuard();

    await user.click(
      screen.getByRole("button", { name: "My Sessions, 2 total across all projects" }),
    );
    await user.click(screen.getByRole("button", { name: "Expand Shared title" }));
    expectChildGuard();
    // A running root keeps Resolve; the backend decides whether its work can stop.
    expect(expectResolve("beta-session", "Peer session")).toBeTruthy();
    act(() => {
      catalog.find("beta-session")!.running = false;
    });
    await user.hover(fixture.row("beta-session").querySelector(".session-item")!);
    await user.click(expectResolve("beta-session", "Peer session"));
    expect(resolve).toHaveBeenLastCalledWith(
      { sessionId: "beta-session", workingDirectory: beta, userInitiated: true },
      expect.anything(),
    );
    expect(root.workspaceNavigatorStore.projectPath).toBe(alpha);
    expect(ids()).toEqual(["alpha-session", "child"]);
    expect(fixture.row("child").dataset.depth).toBe("1");
    expect(
      screen.getByRole("button", { name: "My Sessions, 1 total across all projects" }),
    ).toBeTruthy();

    act(() => root.navigationStore.selectCakeChat(betaChat));
    await user.hover(fixture.row("alpha-session").querySelector(".session-item")!);
    await user.click(expectResolve("alpha-session", "Shared title"));
    expect(resolve).toHaveBeenLastCalledWith(
      { sessionId: "alpha-session", workingDirectory: alpha, userInitiated: true },
      expect.anything(),
    );
    expect(resolve).toHaveBeenCalledTimes(2);
    // The last session takes its tab along; the current project's list and tab take over.
    const mineTab = () => screen.queryByRole("button", { name: /^My Sessions,/ });
    const projectTab = screen.getByRole("button", { name: /^Project Sessions,/ });
    expect(mineTab()).toBeNull();
    expect(screen.getByRole("region", { name: "Project Sessions" })).toBeTruthy();
    expect(projectTab.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(projectTab);

    // Its return offers the tab without taking the pane back.
    act(() => {
      catalog.find("beta-session")!.resolved = false;
    });
    expect(mineTab()?.textContent).toBe("My Sessions 1");
    expect(mineTab()?.getAttribute("aria-pressed")).toBe("false");
    expect(projectTab.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(projectTab);
  });

  it("leaves focus and other tabs alone when My Sessions empties in the background", async () => {
    using fixture = renderSessions(alpha);
    const { root, models, user } = fixture;
    const empty = () =>
      act(() => {
        for (const session of models.sessionCatalog.sessions) session.resolved = true;
      });
    await user.click(screen.getByRole("button", { name: /^To-dos/ }));
    const outside = document.body.appendChild(document.createElement("input"));
    outside.focus();
    empty();
    expect(screen.queryByRole("button", { name: /^My Sessions,/ })).toBeNull();
    expect(root.workspaceNavigatorStore.mode).toBe("todos");
    expect(document.activeElement).toBe(outside);
    outside.remove();

    // Asking for the hidden tab, as an agent can, shows the project list instead.
    act(() => root.workspaceNavigatorStore.show("my-sessions"));
    expect(root.workspaceNavigatorStore.mode).toBe("sessions");
    expect(screen.getByRole("region", { name: "Project Sessions" })).toBeTruthy();
  });

  it("preserves active and resolved filtering, matching ancestors and disclosure when searching globally", () => {
    using fixture = renderSessions();
    const homeKey = conversationNavigationKey(alphaChat);
    act(() => fixture.navigator.toggleExpanded(undefined, homeKey));
    expect(screen.queryByText("Nested task")).toBeNull();
    act(() => fixture.navigator.setQuery(undefined, "Nested task"));
    expect(fixture.row("child")).toBeTruthy();
    expect(fixture.row("alpha-session")).toBeTruthy();
    expect(fixture.row(alphaChat)).toBeTruthy();
    expect(screen.getAllByText("Alpha", { exact: true })).toHaveLength(1);
    expect(fixture.row("child").querySelector('[data-slot="session-source"]')).toBeNull();
    expect(fixture.ids('[data-session-id="beta-session"]')).toEqual([]);
    act(() => fixture.navigator.setQuery(undefined, ""));
    expect(screen.queryByText("Nested task")).toBeNull();
    const list = fixture.root.sidebarStore.sessionListStore;
    act(() => {
      fixture.navigator.toggleExpanded(undefined, homeKey);
      list.setArchiveExpanded(alpha, true);
      list.setArchiveExpanded(beta, true);
    });
    expect(
      within(screen.getByRole("region", { name: "Alpha" })).getByText("Archived Alpha"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Beta" })).getByText("Archived Beta"),
    ).toBeTruthy();
    act(() => fixture.navigator.setQuery(undefined, "Archived Beta"));
    expect(screen.queryByText("Archived Alpha")).toBeNull();
    expect(screen.getByRole("region", { name: "Resolved sessions" }).textContent).toContain(
      "Archived Beta",
    );
    expect(fixture.navigator.query(alpha)).toBe("");
  });

  it("reveals an externally selected active root outside the current page without advancing it", () => {
    using fixture = renderSessions(undefined, 40);
    const id = fixture.navigator.tree(beta).roots.at(-1)!.target.sessionId;
    expect(fixture.ids(`[data-session-id="${id}"]`)).toEqual([]);
    act(() => fixture.root.navigationStore.selectProjectSession(id));
    expect(fixture.row(id).dataset.navigationActive).toBe("true");
    expect(fixture.root.sidebarStore.sessionListStore.sessionLimit(beta, "user")).toBe(40);
  });

  it("paginates global project roots and resolved history independently and bypasses pagination for search", async () => {
    using fixture = renderSessions(undefined, 81);
    const showMore = () => screen.queryByRole("button", { name: "Show more" });
    const betaRows = () =>
      fixture.ids('[data-session-id="beta-session"], [data-session-id^="extra-"]');
    expect(betaRows()).toHaveLength(40);
    await fixture.user.click(showMore()!);
    expect(betaRows()).toHaveLength(80);
    act(() => fixture.navigator.setQuery(undefined, "extra-"));
    expect(betaRows()).toHaveLength(81);
    expect(showMore()).toBeNull();
    act(() => fixture.navigator.setQuery(undefined, ""));
    await fixture.user.click(showMore()!);
    expect(betaRows()).toHaveLength(82);
    expect(showMore()).toBeNull();
    expect(fixture.root.sidebarStore.sessionListStore.sessionLimit(beta, "resolved")).toBe(10);
    const list = fixture.root.sidebarStore.sessionListStore;
    act(() => {
      list.setArchiveExpanded(beta, true);
      fixture.models.sessionCatalog.resolvedHasMoreByProject[beta] = true;
    });
    act(() => list.showMoreSessions(beta, "resolved"));
    expect(list.sessionLimit(beta, "resolved")).toBe(20);
    expect(list.sessionLimit(alpha, "resolved")).toBe(10);
  });

  it("demands only the focused project's metadata and expanded archive without loading transcripts", () => {
    using fixture = renderSessions(alpha);
    const load = vi.spyOn(fixture.root.sessionRegistry, "load");
    const ids = () => fixture.navigator.metadataTargets(alpha).map((target) => target.sessionId);
    expect(new Set(ids())).toEqual(new Set([alphaChat, "alpha-session", "child"]));
    expect(ids()).not.toContain("beta-resolved");
    act(() => fixture.root.sidebarStore.sessionListStore.setArchiveExpanded(alpha, true));
    expect(ids()).toContain("alpha-resolved");
    expect(ids()).not.toContain("beta-resolved");
    expect(fixture.row("alpha-resolved")).toBeTruthy();
    expect(fixture.ids('[data-session-id="beta-resolved"]')).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    expect(fixture.models.projectConversations).toHaveLength(0);
  });

  it("shows the archive count before expansion and retains zero after closing an empty archive", async () => {
    using fixture = renderSessions(alpha);
    const project = within(screen.getByRole("region", { name: "Alpha" }));
    const archive = project.getByRole("button", { name: "Resolved sessions", expanded: false });
    const count = () => archive.querySelector('[data-slot="group-count"]')?.textContent;
    act(() => {
      fixture.models.sessionCatalog.resolvedTotalByProject[alpha] = 1;
    });
    expect(count()).toBe("1");
    expect(project.queryByText("Archived Alpha")).toBeNull();
    expect(project.queryByRole("button", { name: "My Sessions" })).toBeNull();
    expect(project.queryByRole("button", { name: "Delegated" })).toBeNull();

    await fixture.user.click(archive);
    expect(archive.getAttribute("aria-expanded")).toBe("true");
    expect(project.getByText("Archived Alpha")).toBeTruthy();
    act(() => {
      fixture.models.sessionCatalog.resolvedTotalByProject[alpha] = 0;
      const catalog = fixture.models.sessionCatalog;
      catalog.sessions.splice(
        catalog.sessions.findIndex((session) => session.sessionId === "alpha-resolved"),
        1,
      );
    });
    expect(count()).toBe("0");
    await fixture.user.click(archive);
    expect(archive.getAttribute("aria-expanded")).toBe("false");
    expect(count()).toBe("0");
    expect(fixture.root.sidebarStore.sessionListStore.projectSessionCatalogQueries).toEqual([
      { projectPath: alpha, resolved: false },
      { projectPath: alpha, resolved: true, limit: 0 },
    ]);
  });

  it("keeps metadata and lineage identities stable for activity but not ownership labels", () => {
    using fixture = renderSessions();
    const metadata: object[] = [];
    const lineages: object[] = [];
    const stopMetadata = effect(() => {
      metadata.push(fixture.navigator.metadataTargets());
    });
    const stopLineage = effect(() => {
      lineages.push(fixture.navigator.lineageFor("alpha-session"));
    });
    try {
      const session = fixture.models.sessionCatalog.find("alpha-session")!;
      act(() => {
        session.running = true;
        session.unread = true;
      });
      expect(metadata).toHaveLength(1);
      expect(lineages).toHaveLength(1);
      act(() => {
        session.title = "Renamed";
      });
      expect(metadata).toHaveLength(1);
      expect(lineages).toHaveLength(2);
      expect(fixture.navigator.lineageFor("alpha-session").at(-1)?.title).toBe("Renamed");
    } finally {
      stopMetadata();
      stopLineage();
    }
  });

  it("reacts to project registration and removal instead of retaining an old scope", () => {
    using fixture = renderSessions();
    act(() =>
      fixture.models.projects.projects.push(
        Project.create(projectRecord({ path: "/removed", name: "New project" })),
      ),
    );
    expect(screen.getByText("Unregistered project")).toBeTruthy();
    act(() =>
      fixture.models.projects.projects.splice(
        fixture.models.projects.projects.findIndex((project) => project.path === beta),
        1,
      ),
    );
    expect(
      fixture.navigator.tree(undefined).byKey.has(conversationNavigationKey("beta-session")),
    ).toBe(false);
    expect(
      fixture.navigator.metadataTargets().some((target) => target.sessionId === "beta-session"),
    ).toBe(false);
  });
});
