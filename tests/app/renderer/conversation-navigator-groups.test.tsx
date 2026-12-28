/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { ConversationNavigator } from "../../../src/renderer/components/conversation-navigator";
import { defaultProjectSettings } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import {
  fixtureTimestamp,
  projectRecord,
  sessionSummary,
  type SessionSummaryFixture,
} from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const projectPath = "/project";
const mine = (sessionId: string, extra: Partial<SessionSummaryFixture> = {}) =>
  sessionSummary({ sessionId, projectPath, purpose: "user", ...extra });
const delegated = (sessionId: string, extra: Partial<SessionSummaryFixture> = {}) =>
  sessionSummary({ sessionId, projectPath, purpose: "delegated", ...extra });
/** A delegated parent with one child: the group count includes both. */
const delegatedFamily = [
  delegated("lead", { familyId: "lead", familyChildSessionIds: ["helper"] }),
  delegated("helper", { familyId: "lead", familyParentSessionId: "lead" }),
];

const myFamily = [
  mine("mine", { familyId: "mine", familyChildSessionIds: ["child"] }),
  delegated("child", {
    familyId: "mine",
    familyParentSessionId: "mine",
    familyChildSessionIds: ["grandchild"],
  }),
  delegated("grandchild", {
    familyId: "mine",
    familyParentSessionId: "child",
    unread: true,
    latestTurnOutcome: "complete",
  }),
];

function renderGroups(
  sessions: SessionSummaryFixture[],
  resolvedTotal?: number,
  global = true,
  showSessionContextMenu?: Client["electron"]["showSessionContextMenu"],
) {
  const fixture = createRendererStoreFixture({
    projects: [
      projectRecord({ path: projectPath }),
      projectRecord({
        path: "/other",
        settings: { ...defaultProjectSettings(), worktreeLanding: "pull-request" },
      }),
    ],
    sessions,
    client: {
      projectSessions: { open: async () => undefined },
      ...(showSessionContextMenu ? { electron: { showSessionContextMenu } } : null),
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      {
        sessionId: "project-chat",
        projectPath,
        title: "Project Chat",
        createdAt: fixtureTimestamp,
        modifiedAt: fixtureTimestamp,
        messageCount: 1,
        resolved: false,
        unread: false,
      },
    ],
  });
  // Openable rows: selection follows the opened conversation.
  for (const session of sessions) {
    fixture.root.sessionRegistry.load(session.sessionId, session.workingDirectory);
    applyConversationSnapshot(
      fixture.models.projectConversation(session.sessionId, session.workingDirectory),
      {
        sessionId: session.sessionId,
        sessionFile: `/sessions/${session.sessionId}.jsonl`,
        parts: [],
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      },
    );
  }
  if (resolvedTotal !== undefined) {
    applySessionCatalogGroupUpdate(
      fixture.models.sessionCatalog,
      { projectPath: "/other", resolved: true },
      { _tag: "Snapshot", revision: 1, sessions: [], hasMore: false, total: 0 },
    );
    applySessionCatalogGroupUpdate(
      fixture.models.sessionCatalog,
      { projectPath, resolved: true },
      { _tag: "Snapshot", revision: 1, sessions: [], hasMore: true, total: resolvedTotal },
    );
  }
  if (global) fixture.root.navigationStore.selectCakeChat("project-chat");
  const mount = () =>
    render(
      <StoreProvider store={fixture.root}>
        <ConversationNavigator projectPath={global ? undefined : projectPath} />
      </StoreProvider>,
    );
  let view = mount();
  const active = () => within(screen.getByRole("region", { name: "project" }));
  return {
    fixture,
    user: userEvent.setup(),
    active,
    header: (name: string) => active().getByRole("button", { name }),
    count: (name: string) =>
      (
        active().queryByRole("button", { name }) ?? active().getByRole("heading", { name })
      ).querySelector('[data-slot="group-count"]')?.textContent,
    sessionIds: () =>
      [
        ...view.container.querySelectorAll(
          '[data-relationship="grouped"], [data-relationship="family-child"]',
        ),
      ].map((row) => row.getAttribute("data-session-id")),
    selected: () =>
      view.container
        .querySelector('[data-navigation-active="true"]')
        ?.getAttribute("data-session-id"),
    publish(session: SessionSummaryFixture) {
      act(() =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          { _tag: "Event", revision: 1, event: { _tag: "Upserted", session } },
        ),
      );
    },
    remount() {
      view.unmount();
      view = mount();
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

afterEach(cleanup);

describe("Conversation navigator session groups", () => {
  it.each([false, true])(
    "opens a copy-only menu on previous peers without losing navigation (phone=%s)",
    async (phone) => {
      const menu = vi.fn<Client["electron"]["showSessionContextMenu"]>(async () => ({
        action: "rename",
      }));
      if (phone) {
        document.documentElement.dataset.host = "browser";
        vi.stubGlobal("matchMedia", (media: string) => ({
          media,
          matches: true,
          addEventListener() {},
          removeEventListener() {},
        }));
      }
      try {
        const handoff = { currentSessionId: "latest", currentIntegration: "pi", count: 2 };
        using view = renderGroups(
          [
            mine("earlier", { handoff: { ...handoff, index: 1 } }),
            mine("latest", { handoff: { ...handoff, index: 2 } }),
          ],
          undefined,
          false,
          menu,
        );
        async function openMenu(title: string) {
          if (phone)
            await view.user.click(screen.getByRole("button", { name: "Actions for " + title }));
          else await view.user.pointer({ target: screen.getByText(title), keys: "[MouseRight]" });
        }
        await openMenu("earlier");
        await waitFor(() =>
          expect(menu).toHaveBeenCalledWith(
            expect.objectContaining({ sessionId: "earlier", historical: true }),
          ),
        );
        expect(screen.queryByRole("textbox", { name: "Session name" })).toBeNull();
        await view.user.click(screen.getByText("earlier"));
        await waitFor(() => expect(view.selected()).toBe("earlier"));
        await openMenu("latest");
        expect(await screen.findByRole("textbox", { name: "Session name" })).toHaveProperty(
          "value",
          "latest",
        );
      } finally {
        if (phone) {
          delete document.documentElement.dataset.host;
          vi.unstubAllGlobals();
        }
      }
    },
  );

  it("projects an incoming handoff while list summaries are stale", async () => {
    const sessions = [mine("original"), mine("middle"), mine("latest")];
    using view = renderGroups(sessions, undefined, false);
    const { root, models } = view.fixture;
    const old = root.sessionRegistry.findSession("original")!;
    const chat = render(
      <StoreProvider store={root}>
        <Chat store={old.conversationSessionStore.chatStore} />
      </StoreProvider>,
    );
    try {
      act(() =>
        applySnapshot(models.sessionCatalog.signals, {
          loaded: true,
          sessions: sessions.map((session, index) => ({
            sessionId: session.sessionId,
            projectPath,
            workingDirectory: projectPath,
            running: false,
            unread: false,
            handoffFrom: sessions[index - 1]?.sessionId,
          })),
        }),
      );
      expect(root.conversationNavigatorStore.mySessionsTotal).toBe(1);
      await view.user.click(screen.getByRole("button", { name: "Open current session →" }));
      await waitFor(() => expect(view.selected()).toBe("latest"));
    } finally {
      chat.unmount();
    }
  });

  it("keeps handoff peers together by latest session, with read-only navigation directly to current", async () => {
    const handoff = (currentSessionId: string, index: number, count: number) => ({
      currentSessionId,
      index,
      count,
      currentIntegration: "pi",
    });
    using view = renderGroups(
      [
        mine("first", { handoff: handoff("current", 1, 3) }),
        delegated("old-work", { handoff: handoff("work", 1, 2) }),
        mine("current", { handoff: handoff("current", 3, 3) }),
        mine("other"),
        delegated("work", { handoff: handoff("work", 2, 2) }),
        mine("second", { handoff: handoff("current", 2, 3) }),
      ],
      undefined,
      false,
    );
    expect(view.count("My Sessions")).toBe("2");
    expect(view.count("Delegated")).toBe("1");
    const ids = view.sessionIds();
    expect(ids.slice(ids.indexOf("current"), ids.indexOf("current") + 3)).toEqual([
      "current",
      "second",
      "first",
    ]);
    expect(ids.slice(-2)).toEqual(["work", "old-work"]);
    const { root } = view.fixture;
    const mineRows = root.conversationNavigatorStore.mySessionsRows.map(
      (row) => row.node.target.sessionId,
    );
    expect(mineRows.slice(mineRows.indexOf("current"), mineRows.indexOf("current") + 3)).toEqual([
      "current",
      "second",
      "first",
    ]);
    await view.user.click(screen.getByText("first"));
    await waitFor(() => expect(view.selected()).toBe("first"));
    const old = root.sessionRegistry.findSession("first")!;
    const chat = render(
      <StoreProvider store={root}>
        <Chat store={old.conversationSessionStore.chatStore} />
      </StoreProvider>,
    );
    try {
      expect(screen.getByText("This session was handed off to Pi.")).toBeDefined();
      expect(chat.queryByRole("textbox")).toBeNull();
      await view.user.click(screen.getByRole("button", { name: "Open current session →" }));
      await waitFor(() => expect(view.selected()).toBe("current"));
    } finally {
      chat.unmount();
    }
    await view.user.type(screen.getByRole("searchbox", { name: "Search sessions" }), "second");
    expect(view.sessionIds()).toEqual(["current", "second", "first"]);
  });
  it.each([false, true])(
    "keeps a My session's delegated descendants in My sessions (global=%s)",
    async (global) => {
      using view = renderGroups(
        [
          { ...myFamily[0]!, unread: true },
          ...myFamily.slice(1),
          ...delegatedFamily.map((session) => ({
            ...session,
            cakeChatLaunch: { requesterSessionId: "project-chat" },
          })),
          delegated("global-assignment", {
            cakeChatLaunch: { requesterSessionId: CAKE_CHAT_SESSION_ID },
          }),
        ],
        undefined,
        global,
      );
      const ids = (name: string) =>
        [
          ...screen
            .getByRole("region", { name })
            .querySelectorAll('[data-slot="conversation-navigator-row"][data-session-id]'),
        ].map((row) => row.getAttribute("data-session-id"));
      expect(ids("My Sessions")).toEqual(["mine", "child", "grandchild"]);
      if (global) {
        expect(ids("Delegated")).toEqual([]);
        await view.user.click(view.header("Delegated"));
      } else {
        expect(view.active().getByRole("heading", { name: "Delegated" })).toBeDefined();
        expect(view.active().queryByRole("button", { name: "Delegated" })).toBeNull();
        expect(view.active().queryByRole("button", { name: "My Sessions" })).toBeNull();
      }
      expect(ids("Delegated")).toEqual(["global-assignment", "lead", "helper"]);
      expect(view.count("My Sessions")).toBe("1");
      expect(view.count("Delegated")).toBe("3");
      // Grouping is presentation only: children retain their delegated purpose/relationship cues.
      expect(view.fixture.root.sessionCatalogStore.find("child")?.purpose).toBe("delegated");
      expect(
        within(screen.getByRole("region", { name: "My Sessions" })).getAllByRole("img", {
          name: "Delegated Session",
        }),
      ).toHaveLength(2);

      if (global) {
        await view.user.click(view.header("Delegated"));
        expect(view.sessionIds()).toEqual(["mine", "child", "grandchild"]);
        await view.user.click(view.header("My Sessions"));
        expect(view.sessionIds()).toEqual([]);
        expect(
          within(view.header("My Sessions")).getByRole("img", {
            name: "Ready, unread",
            hidden: true,
          }),
        ).toBeDefined();
        expect(within(view.header("Delegated")).queryByRole("img", { hidden: true })).toBeNull();

        // An external selection must reveal the inherited kind, not the child's own purpose.
        act(() => view.fixture.root.navigationStore.selectProjectSession("grandchild"));
        await waitFor(() => expect(view.selected()).toBe("grandchild"));
        expect(view.header("My Sessions").getAttribute("aria-expanded")).toBe("true");
        expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("false");
        expect(view.sessionIds()).toEqual(["mine", "child", "grandchild"]);

        await view.user.click(view.header("Delegated"));
      }
      act(() =>
        view.fixture.root.conversationNavigatorStore.setQuery(
          global ? undefined : projectPath,
          "grandchild",
        ),
      );
      expect(ids("My Sessions")).toEqual(["mine", "child", "grandchild"]);
      if (global) expect(view.active().queryByRole("region", { name: "Delegated" })).toBeNull();
      else expect(ids("Delegated")).toEqual([]);
    },
  );

  it("keeps a family with a user-owned member visible, including after a child moves to My sessions", () => {
    using view = renderGroups(delegatedFamily);
    expect(view.sessionIds()).toEqual([]);
    view.publish({ ...delegatedFamily[1]!, purpose: "user", unread: true });
    expect(view.sessionIds()).toEqual(["lead", "helper"]);
    expect(view.fixture.root.conversationNavigatorStore.summaryCounts(projectPath).unread).toBe(1);
    expect(view.fixture.root.conversationNavigatorStore.projectUnread(projectPath)).toBe(true);
    expect(view.count("My Sessions")).toBe("1");
    expect(view.active().queryByRole("heading", { name: "Delegated" })).toBeNull();
  });

  it("hides each empty section of a focused project on its own, keeping the Auto-merge switch", () => {
    using view = renderGroups([mine("mine-a")], 4, false);
    const headings = () =>
      view
        .active()
        .getAllByRole("heading")
        .map((heading) => heading.getAttribute("aria-label"));
    const toggle = () => view.active().getByRole("switch", { name: /^Auto-merge:/ });
    const original = toggle();
    original.focus();
    expect(headings()).toEqual(["My Sessions", "Resolved sessions"]);
    expect(view.active().queryByRole("region", { name: "Delegated" })).toBeNull();

    view.publish(delegated("work-a"));
    expect(headings()).toEqual(["My Sessions", "Delegated", "Resolved sessions"]);
    view.publish(mine("mine-a", { resolved: true }));
    expect(headings()).toEqual(["Delegated", "Resolved sessions"]);
    expect(view.count("Delegated")).toBe("1");
    view.publish(delegated("work-a", { resolved: true }));
    expect(headings()).toEqual(["Resolved sessions"]);
    // The same switch stays in place, so its keyboard focus survives the heading.
    expect(toggle()).toBe(original);
    expect(document.activeElement).toBe(original);

    view.publish(mine("mine-b"));
    expect(headings()).toEqual(["My Sessions", "Resolved sessions"]);
  });

  it("keeps a focused project's sections in place while a search matches neither", () => {
    using view = renderGroups([mine("mine-a")], undefined, false);
    const store = view.fixture.root.conversationNavigatorStore;
    act(() => store.setQuery(projectPath, "no such session"));
    expect(view.active().getByRole("heading", { name: "My Sessions" })).toBeDefined();
    expect(view.count("My Sessions")).toBe("1");
    expect(view.active().queryByRole("heading", { name: "Delegated" })).toBeNull();
    expect(view.active().getByRole("switch", { name: /^Auto-merge:/ })).toBeDefined();
  });

  it.each([
    ["missing", []],
    ["resolved", [mine("mine", { resolved: true, familyChildSessionIds: ["child"] })]],
    [
      "another project",
      [mine("mine", { projectPath: "/other", familyChildSessionIds: ["child"] })],
    ],
  ])("uses a child's own purpose when its parent is %s in this list", async (_, parents) => {
    using view = renderGroups([
      mine("independent"),
      ...parents,
      delegated("child", { familyParentSessionId: "mine" }),
    ]);
    expect(view.count("Delegated")).toBe("1 delegated, 0 running");
    await view.user.click(view.header("Delegated"));
    expect(
      within(screen.getByRole("region", { name: "Delegated" })).getByText("child"),
    ).toBeDefined();
    expect(view.count("My Sessions")).toBe("1");
    expect(view.count("Delegated")).toBe("1");
  });

  it("moves descendant counts and rows with their root's purpose changes", () => {
    using view = renderGroups([...myFamily, ...delegatedFamily]);
    view.publish(delegated("mine", { familyId: "mine", familyChildSessionIds: ["child"] }));
    expect(view.active().queryByRole("heading", { name: "My Sessions" })).toBeNull();
    expect(
      view.fixture.root.sidebarStore.sessionListStore.activeSessionKindCounts(projectPath),
    ).toEqual({
      user: 0,
      delegated: 5,
    });
    view.publish(myFamily[0]!);
    expect(view.count("My Sessions")).toBe("1");
    expect(view.count("Delegated")).toBe("2 delegated, 0 running");
  });
  it("counts only actually running delegated sessions, not their idle parents or a user's title", async () => {
    using view = renderGroups(
      [
        mine("mine-a", { title: "Delegated worker", running: true }),
        mine("mine-b"),
        delegatedFamily[0]!,
        { ...delegatedFamily[1]!, running: true },
        delegated("other-worker", { running: true }),
        delegated("settled-error", { latestTurnOutcome: "failed", unread: true }),
        delegated("blocked", { recoveryIssue: "Interrupted" }),
        delegated("archive", { resolved: true, running: true }),
      ],
      7,
    );
    expect(view.active().getByRole("heading", { name: "My Sessions" })).toBeDefined();
    expect(view.active().getByRole("heading", { name: "Delegated" })).toBeDefined();
    expect(view.count("My Sessions")).toBe("2");
    expect(view.count("Delegated")).toBe("5 delegated, 2 running");
    expect(view.count("Resolved sessions")).toBe("7");
    expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("false");
    expect(view.header("My Sessions").getAttribute("aria-expanded")).toBe("true");
    expect(view.header("Delegated").getAttribute("aria-describedby")).toBeTruthy();
    expect(
      within(view.header("Delegated"))
        .getAllByRole("img", { hidden: true })
        .map((dot) => dot.getAttribute("aria-label")),
    ).toEqual(["Needs your input"]);
    expect(view.sessionIds()).toEqual(["mine-a", "mine-b"]);
    view.publish(delegated("other-worker"));
    expect(view.count("Delegated")).toBe("5 delegated, 1 running");
    await view.user.click(view.header("Delegated"));
    expect(
      within(screen.getByRole("region", { name: "Delegated" })).getAllByRole("img", {
        name: "Delegated Session",
      }).length,
    ).toBe(5);
  });

  it("finds collapsed delegated rows in search without changing their normal disclosure", async () => {
    using view = renderGroups([delegated("only-a"), delegated("only-b")]);
    expect(view.count("Delegated")).toBe("2 delegated, 0 running");
    expect(view.sessionIds()).toEqual([]);
    const search = screen.getByRole("searchbox", { name: "Search sessions" });
    await view.user.type(search, "only-b");
    expect(view.sessionIds()).toEqual(["only-b"]);
    await view.user.clear(search);
    expect(view.sessionIds()).toEqual([]);
  });

  it("remembers disclosure but does not surface hidden delegated unread state", async () => {
    using view = renderGroups([
      mine("mine-a"),
      delegated("unread-work", { unread: true, latestTurnOutcome: "complete" }),
      delegated("quiet-work"),
    ]);
    const list = view.fixture.root.sidebarStore.sessionListStore;
    await view.user.click(view.header("Delegated"));
    await view.user.click(view.header("Delegated"));
    expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("false");
    expect(view.sessionIds()).toEqual(["mine-a"]);
    expect(view.count("Delegated")).toBe("2 delegated, 0 running");
    expect(within(view.header("Delegated")).queryByRole("img", { hidden: true })).toBeNull();
    expect(list.isSessionKindGroupExpanded("/other", "delegated")).toBe(false);

    await view.user.click(view.header("My Sessions"));
    expect(view.sessionIds()).toEqual([]);
    expect(view.header("My Sessions").getAttribute("aria-expanded")).toBe("false");
    expect(within(view.header("My Sessions")).queryByRole("img", { hidden: true })).toBeNull();

    view.remount();
    expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("false");
    expect(view.header("My Sessions").getAttribute("aria-expanded")).toBe("false");

    await view.user.click(view.header("My Sessions"));
    expect(view.sessionIds()).toEqual(["mine-a"]);
    await view.user.click(view.header("Delegated"));
    expect(view.sessionIds()).toEqual(["mine-a", "quiet-work", "unread-work"]);
    expect(within(view.header("Delegated")).queryByRole("img", { hidden: true })).toBeNull();
  });

  it.each([false, true])(
    "ends each long group with its own Show more, above Resolved sessions (global=%s)",
    async (global) => {
      using view = renderGroups(
        [
          ...Array.from({ length: 41 }, (_, index) => mine(`mine-${index}`)),
          ...Array.from({ length: 81 }, (_, index) => delegated(`work-${index}`)),
        ],
        12,
        global,
      );
      // Role queries over this many rows take seconds; these read the same elements directly.
      const group = (name: string) =>
        document.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
      const rows = (name: string) =>
        group(name).querySelectorAll('[data-slot="conversation-navigator-row"]').length;
      const showMore = (name: string) => within(group(name)).queryByText("Show more");
      const buttons = () => screen.queryAllByText("Show more", { selector: "button" });

      if (global) {
        // The collapsed group keeps its full count and offers nothing to extend.
        expect(view.count("Delegated")).toBe("81 delegated, 0 running");
        expect(buttons()).toEqual([showMore("My Sessions")]);
        await view.user.click(view.header("Delegated"));
      }
      expect([rows("My Sessions"), rows("Delegated")]).toEqual([40, 40]);
      expect(view.count("Delegated")).toBe("81");
      expect(buttons()).toEqual([showMore("My Sessions"), showMore("Delegated")]);
      const resolved = view.header("Resolved sessions");
      for (const name of ["My Sessions", "Delegated"]) {
        expect(group(name).lastElementChild).toBe(showMore(name));
        expect(
          showMore(name)!.compareDocumentPosition(resolved) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }

      await view.user.click(showMore("Delegated")!);
      expect([rows("My Sessions"), rows("Delegated")]).toEqual([40, 80]);
      await view.user.click(showMore("Delegated")!);
      expect([rows("My Sessions"), rows("Delegated")]).toEqual([40, 81]);
      expect(buttons()).toEqual([showMore("My Sessions")]);

      const search = (query: string) =>
        act(() =>
          view.fixture.root.conversationNavigatorStore.setQuery(
            global ? undefined : projectPath,
            query,
          ),
        );
      search("mine");
      expect(rows("My Sessions")).toBe(41);
      expect(buttons()).toEqual([]);
      search("");
      expect(rows("My Sessions")).toBe(40);

      if (global) {
        await view.user.click(view.header("My Sessions"));
        expect(buttons()).toEqual([]);
      }
    },
  );

  it("counts a family once toward its group's limit and never splits it", () => {
    using view = renderGroups(
      [...delegatedFamily, ...Array.from({ length: 40 }, (_, index) => delegated(`work-${index}`))],
      undefined,
      false,
    );
    expect(view.sessionIds()).toHaveLength(41);
    expect(view.sessionIds()).toEqual(expect.arrayContaining(["lead", "helper"]));
    expect(screen.getByRole("button", { name: "Show more" })).toBeDefined();
  });

  it("offers nothing more when the selected session is the only one past the limit", () => {
    using view = renderGroups(
      Array.from({ length: 41 }, (_, index) => delegated(`work-${index}`)),
      undefined,
      false,
    );
    const shown = new Set(view.sessionIds());
    const hidden = Array.from({ length: 41 }, (_, index) => `work-${index}`).find(
      (id) => !shown.has(id),
    )!;
    expect(screen.getByRole("button", { name: "Show more" })).toBeDefined();
    act(() => view.fixture.root.navigationStore.selectProjectSession(hidden));
    expect(view.sessionIds()).toHaveLength(41);
    expect(view.selected()).toBe(hidden);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("pages each project of the all-projects list on its own", async () => {
    using view = renderGroups(
      [projectPath, "/other"].flatMap((path) =>
        Array.from({ length: 45 }, (_, index) =>
          delegated(`${path}-${index}`, { projectPath: path }),
        ),
      ),
    );
    act(() => {
      for (const path of [projectPath, "/other"])
        view.fixture.root.sidebarStore.sessionListStore.setSessionKindGroupExpanded(
          path,
          "delegated",
          true,
        );
    });
    const other = within(screen.getByRole("region", { name: "other" }));
    // Without sessions of the user's own, a project starts collapsed and offers no button.
    expect(other.queryByRole("button", { name: "Show more" })).toBeNull();
    await view.user.click(other.getByRole("button", { name: "other" }));
    const shown = (path: string) =>
      view.sessionIds().filter((id) => id!.startsWith(`${path}-`)).length;
    expect([shown(projectPath), shown("/other")]).toEqual([40, 40]);
    await view.user.click(other.getByRole("button", { name: "Show more" }));
    expect([shown(projectPath), shown("/other")]).toEqual([40, 45]);
    expect(view.active().getByRole("button", { name: "Show more" })).toBeDefined();
    expect(other.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("brings labels back when the second kind appears, keeping the selection visible", async () => {
    using view = renderGroups([delegated("work-a"), delegated("work-b")]);
    await view.user.click(view.header("Delegated"));
    await view.user.click(screen.getByRole("button", { name: /^work-b / }));
    await waitFor(() => expect(view.selected()).toBe("work-b"));
    const row = document.querySelector('[data-session-id="work-b"]');
    view.publish(mine("mine-new"));
    expect(view.active().getByRole("heading", { name: "My Sessions" })).toBeDefined();
    expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("true");
    expect(view.selected()).toBe("work-b");
    // Stable group keys keep the existing row mounted rather than rebuilding it.
    expect(document.querySelector('[data-session-id="work-b"]')).toBe(row);
    await view.user.click(view.header("Delegated"));
    expect(view.sessionIds()).toEqual(["mine-new"]);
    act(() => view.fixture.root.navigationStore.selectProjectSession("work-a"));
    expect(view.selected()).toBe("work-a");
    expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("true");
  });

  it.each([false, true])(
    "lists resolved sessions together in date order without touching active groups (global=%s)",
    async (global) => {
      using view = renderGroups(
        [
          mine("mine-active"),
          delegated("work-active"),
          mine("archive-z", { resolved: true }),
          delegated("archive-a", { resolved: true }),
          delegated("archive-middle", {
            resolved: true,
            modifiedAt: "2026-02-01T00:00:00.000Z",
          }),
          mine("archive-newest", {
            resolved: true,
            modifiedAt: "2026-03-01T00:00:00.000Z",
          }),
        ],
        undefined,
        global,
      );

      const toggle = view.header("Resolved sessions");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("region", { name: "Resolved sessions" })).toBeNull();
      await view.user.click(toggle);

      expect(view.header("Resolved sessions").getAttribute("aria-expanded")).toBe("true");
      const resolved = screen.getByRole("region", { name: "Resolved sessions" });
      const archivedIds = () =>
        Array.from(resolved.querySelectorAll('[data-slot="conversation-navigator-row"]'), (row) =>
          row.getAttribute("data-session-id"),
        );
      expect(archivedIds()).toEqual(["archive-newest", "archive-middle", "archive-a", "archive-z"]);
      expect(within(resolved).queryAllByRole("heading")).toEqual([]);
      expect(within(resolved).queryAllByRole("region")).toEqual([]);
      expect(view.active().getByRole("heading", { name: "My Sessions" })).toBeDefined();
      expect(view.active().getByRole("heading", { name: "Delegated" })).toBeDefined();
      if (global) {
        expect(view.header("Delegated").getAttribute("aria-expanded")).toBe("false");
        expect(view.sessionIds()).not.toContain("work-active");
      } else {
        expect(view.active().queryByRole("button", { name: "Delegated" })).toBeNull();
        expect(view.sessionIds()).toContain("work-active");
      }

      await view.user.type(screen.getByRole("searchbox", { name: "Search sessions" }), "archive-a");
      expect(archivedIds()).toEqual(["archive-a"]);
    },
  );
});
