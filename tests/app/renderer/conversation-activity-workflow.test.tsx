/** @vitest-environment jsdom */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotIcon, SubagentIcon, UserIcon } from "../../../src/renderer/components/ui/icons";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { ProjectConversationSurface } from "../../../src/renderer/components/project-conversation-surface";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { applySubagentUpdate } from "./fixtures/subagent-projection-fixture";
import {
  projectRecord,
  sessionSummary,
  type SessionSummaryFixture,
} from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { withTooltip } from "./tooltip-query";
import { workerActivity } from "./subagent-activity-workflow-fixture";
import {
  SubagentHandleId,
  type SubagentActivity,
} from "../../../src/contracts/subagents/subagent-data";

const parentId = "10000000-0000-4000-8000-000000000010";
const childId = "10000000-0000-4000-8000-000000000011";
const otherId = "10000000-0000-4000-8000-000000000012";
const grandchildId = "10000000-0000-4000-8000-000000000013";

function snapshot(sessionId: string): ConversationSnapshot {
  return {
    sessionId,
    sessionFile: `/project/${sessionId}.jsonl`,
    parts: [
      {
        id: "request",
        kind: "text",
        role: "user",
        text: "Check the shared components",
        status: "complete",
      },
    ],
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  };
}

const child = (overrides: Partial<SessionSummaryFixture> = {}) =>
  sessionSummary({
    sessionId: childId,
    title: "Activity UI review",
    projectPath: "/project",
    familyId: "activity-family",
    familyParentSessionId: parentId,
    running: true,
    ...overrides,
  });

function renderActivity(
  kind: "project" | "cake-chat",
  sessions: SessionSummaryFixture[] = [],
  splitSessionId?: string,
) {
  const openSession = vi.fn(async () => undefined);
  const ownerId = kind === "cake-chat" ? CAKE_CHAT_SESSION_ID : parentId;
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Cake" })],
    sessions: [
      sessionSummary({ sessionId: parentId, title: "Parent review", projectPath: "/project" }),
      ...sessions,
    ],
    client: {
      projectSessions: { open: openSession },
      cakeChats: { open: async () => undefined },
      workspaces: { registerProject: async () => defaultApplicationState() },
    },
  });
  fixture.root.settingsStore.appearance.setSessionAvatarsEnabled(false);
  for (const summary of fixture.root.sessionCatalogStore.sessions) {
    const session = fixture.root.sessionRegistry.load(summary.sessionId, summary.workingDirectory);
    applyConversationSnapshot(session.model, snapshot(summary.sessionId));
  }
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" }],
  });
  const cakeChat = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  applyConversationSnapshot(cakeChat.model, snapshot(CAKE_CHAT_SESSION_ID));
  if (kind === "cake-chat") {
    fixture.root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
    fixture.root.cakeChatCollectionStore.sessionLayoutStore.showSession(CAKE_CHAT_SESSION_ID);
  } else {
    fixture.root.navigationStore.selectProjectSession(parentId);
    fixture.root.projectWorkbenchStore.showLoadedSession(parentId);
    fixture.root.sessionLayoutStore.showSession(parentId);
    if (splitSessionId) {
      fixture.root.sessionLayoutStore.showSession(splitSessionId);
      fixture.root.navigationStore.selectProjectSession(splitSessionId);
    }
  }
  const catalog = fixture.models.subagentCatalog(ownerId);
  const view = render(
    <StoreProvider store={fixture.root}>
      <>{kind === "cake-chat" ? <CakeChatSurface /> : <ProjectConversationSurface />}</>
    </StoreProvider>,
  );
  let revision = 0;
  const publishWorkers = (activities: SubagentActivity[]) =>
    act(() =>
      applySubagentUpdate(catalog, ownerId, {
        _tag: "Snapshot",
        revision: ++revision,
        parentSessionId: ownerId,
        activities,
        backgroundActive: activities.some((activity) => activity.status === "running"),
      }),
    );
  return {
    fixture,
    openSession,
    user: userEvent.setup(),
    publishWorkers,
    publishWorker(status?: SubagentActivity["status"], released = false) {
      const activity = workerActivity({
        parentSessionId: ownerId,
        status: status ?? "complete",
        streaming: status === "running",
      });
      act(() => {
        applySubagentUpdate(catalog, ownerId, {
          _tag: "Snapshot",
          revision: ++revision,
          parentSessionId: ownerId,
          activities: status ? [activity] : [],
          backgroundActive: status === "running",
        });
        const owner =
          kind === "cake-chat" ? cakeChat : fixture.root.sessionRegistry.findSession(ownerId);
        for (const chat of owner?.subagentActivityStore.chatStores ?? [])
          chat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
        if (released)
          applySubagentUpdate(catalog, ownerId, {
            _tag: "Removed",
            revision: ++revision,
            parentSessionId: ownerId,
            handleId: activity.handleId,
          });
      });
    },
    publishSessions(next: SessionSummaryFixture[]) {
      act(() =>
        applySnapshot(fixture.models.sessionCatalog, {
          sessions: [
            sessionSummary({
              sessionId: parentId,
              title: "Parent review",
              projectPath: "/project",
            }),
            ...next,
          ],
          resolvedHasMoreByProject: {},
        }),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it.each(["project", "cake-chat"] as const)(
  "%s bubble excludes all workers, including released history",
  async (kind) => {
    using view = renderActivity(kind);
    for (const status of ["queued", "running", "complete"] as const) {
      view.publishWorker(status);
      expect(screen.queryByRole("button", { name: /^Side chats, / })).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Open side chats" })).toBeNull();
    }
    view.publishWorker("complete", true);
    expect(screen.queryByRole("button", { name: /^Side chats, / })).toBeNull();
  },
);

it.each(["project", "cake-chat"] as const)(
  "%s pill shows running but not queued subagents, inspects their chat, and disappears on release",
  async (kind) => {
    using view = renderActivity(kind);
    expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
    view.publishWorker("queued");
    expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
    view.publishWorker("running");
    const trigger = screen.getByRole("button", { name: "1 working" });
    expect(trigger.closest('[data-slot="composer-dock"]')).not.toBeNull();
    expect(trigger.closest("form")).toBeNull();
    await view.user.click(trigger);
    const menu = screen.getByRole("region", { name: "Background activity" });
    expect(within(menu).getByRole("img", { name: "Temporary subagent" })).toBeTruthy();
    expect(
      within(menu)
        .getByRole("button", { name: "Inspect subagent: Inspect the boundary" })
        .querySelector(".bg-accent"),
    ).not.toBeNull();
    await view.user.click(
      within(menu).getByRole("button", { name: "Inspect subagent: Inspect the boundary" }),
    );
    const panel = screen.getByRole("complementary", { name: "Subagent" });
    expect(within(panel).getByText("Inspecting now")).toBeTruthy();
    view.publishWorker("running", true);
    expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
    expect(within(panel).getByText("Inspecting now")).toBeTruthy();
  },
);

it("caps a long subagent prompt to a medium preview while keeping the full prompt reachable", async () => {
  using view = renderActivity("project");
  const task = `Read-only investigation.\n\n${"Trace every caller of the Activity row and report findings. ".repeat(20)}FINAL-SENTINEL`;
  view.publishWorkers([
    workerActivity({ parentSessionId: parentId, status: "running", streaming: true, task }),
  ]);
  await view.user.click(screen.getByRole("button", { name: "1 working" }));
  const menu = screen.getByRole("region", { name: "Background activity" });
  const row = within(menu).getByRole("button", { name: /^Inspect subagent: Read-only/ });
  const label = row.getAttribute("aria-label")!;
  expect(label).not.toContain("FINAL-SENTINEL");
  expect(label.endsWith("…")).toBe(true);
  const preview = within(row).getByText(/^Read-only investigation\. Trace/);
  expect(preview.textContent).not.toContain("\n");
  expect(preview.textContent!.length).toBeLessThanOrEqual(240);
  expect(preview.textContent!.endsWith("…")).toBe(true);
  // The full prompt stays in the hover title; the row still opens the subagent itself.
  expect(row.getAttribute("data-tooltip")).toContain("FINAL-SENTINEL");
  await view.user.click(row);
  expect(screen.getByRole("complementary", { name: "Subagent" })).toBeTruthy();
});

it("labels a subagent row with its generated title once it arrives, keeping the preview until then", async () => {
  using view = renderActivity("project");
  const task = `Read-only investigation.\n\n${"Trace every caller of the Activity row and report findings. ".repeat(20)}FINAL-SENTINEL`;
  const running = { parentSessionId: parentId, status: "running" as const, streaming: true, task };
  view.publishWorkers([workerActivity(running)]);
  await view.user.click(screen.getByRole("button", { name: "1 working" }));
  const menu = screen.getByRole("region", { name: "Background activity" });
  // Pending: the trimmed preview is the label; the row is usable immediately.
  expect(within(menu).getByText(/^Read-only investigation\. Trace/)).toBeTruthy();
  view.publishWorkers([
    workerActivity({ ...running, revision: 2, title: "Trace Activity row callers" }),
  ]);
  const row = within(menu).getByRole("button", {
    name: "Inspect subagent: Trace Activity row callers",
  });
  expect(within(row).getByText("Trace Activity row callers")).toBeTruthy();
  expect(within(row).queryByText(/^Read-only investigation/)).toBeNull();
  // The full prompt remains reachable from the hover title.
  expect(row.getAttribute("data-tooltip")).toContain("FINAL-SENTINEL");
  // Re-rendering with the same saved title keeps it; nothing reverts to the preview.
  view.publishWorkers([
    workerActivity({ ...running, revision: 3, title: "Trace Activity row callers" }),
  ]);
  expect(within(menu).getByText("Trace Activity row callers")).toBeTruthy();
});

it("counts sessions, subagents and background jobs on the pill, and lists them", async () => {
  using view = renderActivity("project");
  const counts = () =>
    [...screen.getByRole("button", { name: /working/ }).querySelectorAll("[data-kind]")].map(
      (kind) => `${kind.textContent} ${kind.getAttribute("data-kind")}`,
    );
  const worker = (index: number) =>
    workerActivity({
      parentSessionId: parentId,
      handleId: SubagentHandleId.make(`20000000-0000-4000-8000-00000000000${index}`),
      task: `Worker ${index}`,
      status: "running",
      streaming: true,
    });
  expect(document.querySelector('[data-slot="activity-pill"]')).toBeNull();

  view.publishWorkers([worker(1)]);
  const pill = screen.getByRole("button", { name: "1 working" });
  // One kind shows its icon beside the total, not the same number again.
  expect(pill.textContent).toBe("1working");
  expect(withTooltip("Subagent", pill)).toHaveLength(1);
  expect(pill.getAttribute("aria-description")).toBe("1 subagent");

  view.publishSessions([
    child({ purpose: "delegated" }),
    child({ sessionId: otherId, title: "Second review", purpose: "delegated" }),
  ]);
  view.publishWorkers([worker(1), worker(2), worker(3)]);
  expect(screen.getByRole("button", { name: "5 working" })).toBe(pill);
  expect(counts()).toEqual(["2 sessions", "3 subagents"]);
  expect(pill.getAttribute("aria-description")).toBe("2 sessions, 3 subagents");

  await view.user.click(pill);
  const list = screen.getByRole("region", { name: "Background activity" });
  expect(within(list).getAllByRole("button", { name: /^Open session:/ })).toHaveLength(2);
  expect(within(list).queryByRole("button", { name: /more$/ })).toBeNull();
  expect(within(list).getAllByRole("button", { name: /^Inspect subagent:/ })).toHaveLength(3);

  view.publishWorkers([]);
  expect(pill.textContent).toBe("2working");
  expect(withTooltip("Delegated Session", pill)).toHaveLength(1);
  view.publishSessions([]);
  expect(document.querySelector('[data-slot="activity-pill"]')).toBeNull();
});

const many = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    child({
      sessionId: `child-${index}`,
      title: `Child ${index}`,
      createdAt: `2026-01-01T00:00:${59 - index}.000Z`,
    }),
  );
const rowNames = () =>
  within(screen.getByRole("region", { name: "Working now" }))
    .getAllByRole("button", { name: /^Open session:/ })
    .map((row) => row.textContent);

it("lists every working session and keeps their order while sessions start, work and finish", async () => {
  const sessions = many(12);
  using view = renderActivity("project", sessions);
  await view.user.click(screen.getByRole("button", { name: "12 working" }));
  const names = sessions.map(({ title }) => title);
  expect(rowNames()).toEqual(names);
  expect(screen.queryByRole("button", { name: /^Show \d+ more$/ })).toBeNull();

  const started = child({
    sessionId: "started",
    title: "Just started",
    createdAt: "2026-01-01T00:01:00.000Z",
  });
  view.publishSessions([
    started,
    ...sessions.map((session, index) =>
      index === 7
        ? { ...session, modifiedAt: "2026-01-02T00:00:00.000Z" }
        : { ...session, running: index !== 2 },
    ),
  ]);
  expect(rowNames()).toEqual(["Just started", ...names.filter((name) => name !== "Child 2")]);
});

it("reaches every working session with the arrows, also when the focused one finishes", async () => {
  const sessions = many(6);
  using view = renderActivity("project", sessions);
  await view.user.click(screen.getByRole("button", { name: "6 working" }));
  const focused = () => document.activeElement?.textContent;
  // The list is before its button.
  await view.user.tab({ shift: true });
  const up = [focused()];
  for (let step = 0; step < 6; step++) {
    await view.user.keyboard("{ArrowUp}");
    up.push(focused());
  }
  expect(up).toEqual([5, 4, 3, 2, 1, 0, 0].map((index) => `Child ${index}`));
  await view.user.keyboard("{ArrowDown}{ArrowDown}");
  expect(focused()).toBe("Child 2");

  const finish = (...finished: number[]) =>
    view.publishSessions(
      sessions.map((session, index) => ({ ...session, running: !finished.includes(index) })),
    );
  finish(0);
  expect(focused()).toBe("Child 2");
  finish(0, 2);
  expect(focused()).toBe("Child 3");
  finish(0, 2, 5);
  await view.user.keyboard("{ArrowDown}");
  expect(focused()).toBe("Child 4");
  finish(0, 2, 4, 5);
  expect(focused()).toBe("Child 3");
  await view.user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Background activity" })).toBeNull();

  // Elsewhere, the focus stays where the user put it.
  await view.user.click(screen.getByRole("button", { name: "2 working" }));
  const input = screen.getByRole("combobox");
  act(() => input.focus());
  finish(0, 1, 2, 4, 5);
  expect(document.activeElement).toBe(input);
});

it.each(["project", "cake-chat"] as const)(
  "%s activity toggles from its button and keyboard and closes on a click in the composer but not on typing",
  async (kind) => {
    using view = renderActivity(kind);
    view.publishWorker("running");
    const trigger = screen.getByRole("button", { name: "1 working" });
    const dock = trigger.closest('[data-slot="composer-dock"]')!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Background activity" })).toBeNull();

    expect(trigger.textContent).toBe("1working");
    await view.user.click(trigger);
    const details = screen.getByRole("region", { name: "Background activity" });
    expect(details.id).toBe(trigger.getAttribute("aria-controls"));
    expect(
      within(dock as HTMLElement).queryAllByRole("switch", { name: /^Auto-merge:/ }),
    ).toHaveLength(kind === "project" ? 1 : 0);
    expect(dock.contains(details)).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const input = within(dock as HTMLElement).getByRole("combobox");
    act(() => input.focus());
    await view.user.keyboard("Keep this ");
    expect(screen.getByRole("region", { name: "Background activity" })).toBe(details);
    await view.user.click(input);
    expect(screen.queryByRole("region", { name: "Background activity" })).toBeNull();
    expect(document.activeElement).toBe(input);
    await view.user.keyboard("draft");
    await view.user.click(trigger);

    await view.user.click(within(trigger).getByText("working"));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Background activity" })).toBeNull();
    await view.user.keyboard("{Enter}");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await view.user.keyboard(" ");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await view.user.click(trigger);
    await view.user.keyboard("{Escape}");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect((input as HTMLTextAreaElement).value).toBe("Keep this draft");
  },
);

it("keeps worktree tools apart from the activity button when workers appear and finish", async () => {
  using view = renderActivity("project");
  act(() =>
    applySnapshot(view.fixture.models.worktrees, {
      worktrees: [
        {
          projectPath: "/project",
          worktreePath: "/project",
          branch: "agent/activity-bar-above-input",
          baseBranch: "main",
          createdAt: "2026-01-01T00:00:00Z",
          state: "active",
        },
      ],
    }),
  );
  const worktree = screen.getByTestId("worktree-pill");
  expect(within(worktree).getByText("activity-bar-above-input")).toBeTruthy();
  expect(within(worktree).getByRole("button", { name: "Merge" })).toBeTruthy();
  view.publishWorker("running");
  const trigger = screen.getByRole("button", { name: "1 working" });
  expect(worktree.contains(trigger)).toBe(false);
  await view.user.click(trigger);
  expect(worktree.contains(screen.getByRole("region", { name: "Background activity" }))).toBe(
    false,
  );
  view.publishWorker("complete");
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
  expect(screen.queryByRole("region", { name: "Background activity" })).toBeNull();
  expect(within(worktree).getByRole("button", { name: "Merge" })).toBeTruthy();
});

it("regular sessions show only running direct children and open the selected session", async () => {
  using view = renderActivity("project", [
    child(),
    child({ sessionId: otherId, title: "Idle child", running: false }),
    child({ sessionId: grandchildId, familyParentSessionId: childId, title: "Grandchild" }),
    child({ sessionId: "unrelated", familyParentSessionId: "another-parent", title: "Other work" }),
  ]);
  await view.user.click(screen.getByRole("button", { name: "1 working" }));
  const menu = screen.getByRole("region", { name: "Background activity" });
  expect(
    within(menu)
      .getAllByRole("button", { name: /^(Open session|Inspect subagent):/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Open session: Activity UI review"]);
  await view.user.click(
    within(menu).getByRole("button", { name: "Open session: Activity UI review" }),
  );
  await waitFor(() =>
    expect(view.openSession).toHaveBeenCalledWith(
      { sessionId: childId, workingDirectory: "/project" },
      expect.anything(),
    ),
  );
  expect(
    document.querySelector(`[data-slot="session-pane"][data-session-id="${childId}"]`),
  ).not.toBeNull();
});

it.each(
  (["project", "cake-chat"] as const).flatMap((kind) =>
    (["user", "delegated"] as const).map((purpose) => ({ kind, purpose })),
  ),
)(
  "$kind counts only running rows with $purpose and subagent identity icons",
  async ({ kind, purpose }) => {
    const launch =
      kind === "cake-chat"
        ? {
            requesterSessionId: CAKE_CHAT_SESSION_ID,
            launchedAt: "2026-01-01T00:00:00Z",
          }
        : undefined;
    const running = child({ cakeChatLaunch: launch, purpose });
    const nonRunning = (
      ["completed", "stopped", "failed", "interrupted", "blocked", undefined] as const
    ).map((status, index) =>
      child({
        sessionId: `settled-${index}`,
        title: `Non-running session ${index}`,
        running: false,
        cakeChatLaunch: {
          requesterSessionId: CAKE_CHAT_SESSION_ID,
          launchedAt: "2026-01-01T00:00:00Z",
          ...(status
            ? {
                lastReport: {
                  status,
                  summary: "Still unresolved",
                  reportedAt: "2026-01-01T00:01:00Z",
                },
              }
            : {}),
        },
      }),
    );
    using view = renderActivity(kind, [
      running,
      ...nonRunning,
      child({
        sessionId: otherId,
        title: "Outside scope",
        familyParentSessionId: "another-parent",
      }),
    ]);
    const statuses = ["running", "queued", "complete", "aborted", "error"] as const;
    view.publishWorkers(
      statuses.map((status, index) =>
        workerActivity({
          parentSessionId: kind === "cake-chat" ? CAKE_CHAT_SESSION_ID : parentId,
          handleId: SubagentHandleId.make(`20000000-0000-4000-8000-00000000000${index}`),
          task: `Worker ${status}`,
          status,
          streaming: status === "running",
        }),
      ),
    );
    await view.user.click(screen.getByRole("button", { name: "2 working" }));
    const menu = screen.getByRole("region", { name: "Background activity" });
    const rows = within(menu).getAllByRole("button", { name: /^(Open session|Inspect subagent):/ });
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Open session: Activity UI review",
      "Inspect subagent: Worker running",
    ]);
    // Type is conveyed independently of each running status dot.
    const sessionIcon = within(rows[0]!).getByRole("img", { name: "Project Session" });
    const workerIcon = within(rows[1]!).getByRole("img", { name: "Temporary subagent" });
    const referenceIcons = render(
      <>
        {purpose === "user" ? <UserIcon /> : <BotIcon />}
        <SubagentIcon />
      </>,
    ).container.querySelectorAll("svg");
    expect(sessionIcon.querySelector("svg")?.innerHTML).toBe(referenceIcons[0]!.innerHTML);
    expect(workerIcon.querySelector("svg")?.innerHTML).toBe(referenceIcons[1]!.innerHTML);
    for (const row of rows) {
      expect(row.querySelector(".bg-accent")).not.toBeNull();
      expect(row.getAttribute("aria-description")).toMatch(
        /^(Project Session|Temporary subagent), Running/,
      );
    }
    expect(within(menu).queryByText("Inspect", { exact: true })).toBeNull();
    view.publishSessions(nonRunning);
    expect(screen.getByRole("button", { name: "1 working" })).toBeTruthy();
    expect(
      within(menu).getAllByRole("button", { name: /^(Open session|Inspect subagent):/ }),
    ).toHaveLength(1);
    view.publishWorker("complete");
    expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Background activity" })).toBeNull();
  },
);

it("a resumed Cake Chat launch runs without its earlier failure report", async () => {
  using view = renderActivity("cake-chat", [
    child({
      cakeChatLaunch: {
        requesterSessionId: CAKE_CHAT_SESSION_ID,
        launchedAt: "2026-01-01T00:00:00Z",
        lastReport: {
          status: "failed",
          summary: "Daily premium model limit reached",
          reportedAt: "2026-01-01T00:01:00Z",
        },
      },
    }),
  ]);
  await view.user.click(screen.getByRole("button", { name: "1 working" }));
  const row = within(screen.getByRole("region", { name: "Background activity" })).getByRole(
    "button",
    { name: "Open session: Activity UI review" },
  );
  expect(row.getAttribute("aria-description")).toBe("Project Session, Running in project");
  expect(row.textContent).not.toContain("Daily premium model limit reached");
});

it.each(
  (["project", "cake-chat"] as const).flatMap((kind) =>
    (["completed", "stopped", "failed", "interrupted", "blocked"] as const).map((status) => ({
      kind,
      status,
    })),
  ),
)("unresolved $status sessions alone never keep $kind Activity visible", ({ kind, status }) => {
  using view = renderActivity(kind, [
    child({
      running: false,
      cakeChatLaunch: {
        requesterSessionId: CAKE_CHAT_SESSION_ID,
        launchedAt: "2026-01-01T00:00:00Z",
        lastReport: { status, summary: "Still unresolved", reportedAt: "2026-01-01T00:01:00Z" },
      },
    }),
  ]);
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
  view.publishWorker("running");
  expect(screen.getByRole("button", { name: "1 working" })).toBeTruthy();
  view.publishWorker("complete");
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
});

it.each(["complete", "aborted", "error"] as const)(
  "a %s subagent alone does not keep Activity visible",
  (status) => {
    using view = renderActivity("project");
    view.publishWorker(status);
    expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
    view.publishWorker("running");
    expect(screen.getByRole("button", { name: "1 working" })).toBeTruthy();
    view.publishWorker(status);
    expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
  },
);

it("an idle child alone does not keep Activity visible, and resolving active children removes their activity", async () => {
  using view = renderActivity("project", [child({ running: false })]);
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
  view.publishSessions([child()]);
  expect(screen.getByRole("button", { name: "1 working" })).toBeTruthy();
  view.publishSessions([child({ resolved: true })]);
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
});

it("does not show another conversation's running activity in the focused Session", () => {
  using view = renderActivity(
    "project",
    [child({ sessionId: otherId, title: "Another Session", running: false })],
    otherId,
  );
  view.publishWorker("running");
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
});

it("workers belonging to another conversation do not appear in this session's activity", () => {
  using view = renderActivity("project");
  const foreign = workerActivity({ parentSessionId: CAKE_CHAT_SESSION_ID });
  act(() =>
    applySubagentUpdate(
      view.fixture.models.subagentCatalog(CAKE_CHAT_SESSION_ID),
      CAKE_CHAT_SESSION_ID,
      {
        _tag: "Snapshot",
        revision: 1,
        parentSessionId: CAKE_CHAT_SESSION_ID,
        activities: [foreign],
        backgroundActive: true,
      },
    ),
  );
  expect(screen.queryByRole("button", { name: /^\d+ working/ })).toBeNull();
});
