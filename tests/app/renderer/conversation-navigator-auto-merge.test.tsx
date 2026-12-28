/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MergeQueue } from "../../../src/contracts/worktrees/auto-merge";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ProjectSettings,
} from "../../../src/contracts/application/application-data";
import type { Client } from "../../../src/renderer/client/Client";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { SubagentHandleId } from "../../../src/contracts/subagents/subagent-data";
import { ConversationActivity } from "../../../src/renderer/components/conversation-activity";
import { WorkspaceNavigatorContent } from "../../../src/renderer/components/workspace-navigator-content";
import { applySubagentUpdate } from "./fixtures/subagent-projection-fixture";
import { applyWorktreeOperationCatalogUpdate } from "../../../src/renderer/reducers/WorktreeOperationReducer";
import { fixtureTimestamp, projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { workerActivity } from "./subagent-activity-workflow-fixture";

const cake = "/cake";
const other = "/other";
const cakeChat = `project-chat:${"a".repeat(64)}`;
const otherChat = `project-chat:${"b".repeat(64)}`;
const projects = [projectRecord({ path: cake, name: "Cake" }), projectRecord({ path: other })];
const sessions = [
  sessionSummary({ sessionId: "my-session", projectPath: cake, purpose: "user" }),
  sessionSummary({ sessionId: "worker", projectPath: cake, purpose: "delegated" }),
  sessionSummary({ sessionId: "my-other-session", projectPath: other, purpose: "user" }),
];

function setup() {
  const setAutoMerge = vi.fn(async (projectPath: string, enabled: boolean) => {
    act(() =>
      publish(
        fixture.models.worktreeOperations.autoMergeProjects.map((item) =>
          item.projectPath === projectPath ? { ...item, enabled } : item,
        ),
      ),
    );
  });
  const startMergeBatch = vi.fn(async (_projectPath: string) => undefined);
  const saveProject = (path: string, settings: Partial<ProjectSettings>, manager?: string) =>
    act(() =>
      applySnapshot(fixture.models.projects, {
        projects: fixture.models.projects.projects.map((item) => ({
          ...projectRecord({ path: item.path, name: item.name }),
          settings: { ...item.settings, ...(item.path === path ? settings : null) },
          ...(item.path === path && manager ? { mergeManagerSessionId: manager } : null),
        })),
      }),
    );
  const setProjectSettings = vi.fn<Client["workspaces"]["setProjectSettings"]>(
    async (path, settings) => {
      saveProject(path, settings);
      return defaultApplicationState();
    },
  );
  const fixture = createRendererStoreFixture({
    projects,
    sessions,
    client: {
      managedWorktrees: { setAutoMerge, startMergeBatch },
      workspaces: { setProjectSettings },
      projectSessions: { open: async () => undefined },
    },
  });
  const showQueue = (queue?: MergeQueue) =>
    act(() =>
      applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
        operations: [],
        autoMergeProjects: [...fixture.models.worktreeOperations.autoMergeProjects],
        mergeQueues: queue ? [queue] : [],
      }),
    );
  const publish = (autoMergeProjects: typeof fixture.models.worktreeOperations.autoMergeProjects) =>
    applyWorktreeOperationCatalogUpdate(fixture.models.worktreeOperations, {
      operations: [],
      autoMergeProjects,
      mergeQueues: [...fixture.models.worktreeOperations.mergeQueues],
    });
  publish([
    { projectPath: cake, enabled: true, epoch: "one", status: "On" },
    { projectPath: other, enabled: false, epoch: "two", status: "Off" },
  ]);
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      ...[
        [cakeChat, cake],
        [otherChat, other],
      ].map(([sessionId, projectPath]) => ({
        sessionId,
        projectPath,
        title: "Project Chat",
        createdAt: fixtureTimestamp,
        modifiedAt: fixtureTimestamp,
        messageCount: 1,
        resolved: false,
        unread: false,
      })),
    ],
  });
  fixture.root.workspaceNavigatorStore.show("sessions");
  fixture.root.navigationStore.selectCakeChat(cakeChat);
  return {
    ...fixture,
    setAutoMerge,
    startMergeBatch,
    setProjectSettings,
    saveProject,
    showQueue,
    user: userEvent.setup(),
    select: (sessionId: string) =>
      act(() => fixture.root.navigationStore.selectCakeChat(sessionId)),
    [Symbol.dispose]() {
      cleanup();
      fixture[Symbol.dispose]();
    },
  };
}

function project(path: string) {
  return within(
    screen
      .getByRole("region", { name: /^(?:Project|All) Sessions$/ })
      .querySelector<HTMLElement>(`[data-project-path="${path}"]`)!,
  );
}

const delegated = (path: string) =>
  within(project(path).getByRole("region", { name: "Delegated" }));

afterEach(cleanup);

it("shows only the selected project's switch, beside Delegated or in its place, never in session rows", async () => {
  using fixture = setup();
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  expect(delegated(cake).queryByRole("button", { name: "Delegated" })).toBeNull();
  const toggle = delegated(cake).getByRole("switch", { name: "Auto-merge: on" });
  expect(screen.getAllByRole("switch")).toEqual([toggle]);
  expect(
    screen
      .getByRole("region", { name: /^(?:Project|All) Sessions$/ })
      .querySelector(`[data-project-path="${other}"]`),
  ).toBeNull();
  expect(toggle.parentElement?.closest("button, [role=button]")).toBeNull();

  await fixture.user.click(delegated(cake).getByText("Auto-merge", { exact: true }));
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe(cakeChat);
  expect(delegated(cake).getByText("worker", { exact: true })).toBeTruthy();
  expect(screen.getAllByRole("switch")).toEqual([toggle]);

  fixture.select(otherChat);
  expect(
    screen
      .getByRole("region", { name: /^(?:Project|All) Sessions$/ })
      .querySelector(`[data-project-path="${cake}"]`),
  ).toBeNull();
  expect(project(other).queryByRole("heading", { name: "Delegated" })).toBeNull();
  const peer = project(other).getByRole("switch", { name: "Auto-merge: off" });
  expect(screen.getAllByRole("switch")).toEqual([peer]);
  await fixture.user.click(peer);
  await waitFor(() => expect(peer.getAttribute("aria-checked")).toBe("true"));

  fixture.select(CAKE_CHAT_SESSION_ID);
  expect(screen.queryByRole("switch")).toBeNull();
  fixture.select(cakeChat);
  expect(delegated(cake).getByRole("switch", { name: "Auto-merge: off" })).toBeTruthy();
  expect(fixture.setAutoMerge.mock.calls).toEqual([
    [cake, false],
    [other, true],
  ]);
});

it("shows the project's merge queue under Delegated and starts it", async () => {
  using fixture = setup();
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  const show = fixture.showQueue;
  const button = () => delegated(cake).getByRole("button", { name: /^Merge queue/ });
  const waiting = {
    projectPaths: [cake],
    sessions: [{ sessionId: "worker", inBatch: false }],
  };
  expect(delegated(cake).queryByRole("button", { name: /^Merge queue/ })).toBeNull();

  show({ ...waiting, startsAt: Date.now() + 12.5 * 60_000 });
  expect(button().getAttribute("aria-label")).toBe("Merge queue: 1 waiting · starts in 13 min");
  await fixture.user.click(button());
  const dialog = within(screen.getByRole("dialog", { name: "Merge queue" }));
  expect(within(dialog.getByRole("region", { name: "Waiting" })).getByText("worker")).toBeTruthy();
  await fixture.user.click(dialog.getByRole("button", { name: "Start now" }));
  expect(fixture.startMergeBatch.mock.calls).toEqual([[cake]]);

  show({
    projectPaths: [cake],
    sessions: [{ sessionId: "worker", inBatch: true }],
    activity: "checking",
  });
  expect(button().getAttribute("aria-label")).toBe("Merge queue: Checking 1");
  expect(dialog.getByRole("button", { name: "Start now" })).toHaveProperty("disabled", true);

  show({ ...waiting, managers: [{ projectPath: cake, sessionId: "my-session" }] });
  expect(button().getAttribute("aria-label")).toBe("Merge queue: 1 waiting · managed");
  expect(dialog.getByText("my-session decides what merges and when.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Start now" })).toHaveProperty("disabled", false);

  show({
    ...waiting,
    managers: [{ projectPath: cake, sessionId: "my-session", problem: "it is resolved" }],
  });
  expect(button().getAttribute("aria-label")).toBe("Merge queue: 1 waiting · manager closed");
  expect(dialog.getByText(/cannot decide any more: it is resolved\. Nothing merges/)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Start now" })).toHaveProperty("disabled", false);

  show({ ...waiting, problem: { summary: "Check fails on main", detail: "Repair main." } });
  expect(button().textContent).toContain("Check fails on main · 1 waiting");
  expect(dialog.getByText("Repair main.")).toBeTruthy();

  show(undefined);
  expect(delegated(cake).queryByRole("button", { name: /^Merge queue/ })).toBeNull();
});

const checkCommand = { mergeCheckCommand: "pnpm test" };
const queueButton = () => delegated(cake).getByRole("button", { name: /^Merge queue/ });
const queueDialog = () => within(screen.getByRole("dialog", { name: "Merge queue" }));

it("pauses and resumes the merge queue with the project's Auto-merge", async () => {
  using fixture = setup();
  fixture.saveProject(cake, checkCommand);
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  const sessions = [{ sessionId: "worker", inBatch: false }];
  fixture.showQueue({ projectPaths: [cake], sessions, startsAt: Date.now() + 60_000 });
  await fixture.user.click(queueButton());
  await fixture.user.click(queueDialog().getByRole("button", { name: "Pause" }));
  await waitFor(() =>
    expect(delegated(cake).getByRole("switch", { name: "Auto-merge: off" })).toBeTruthy(),
  );
  fixture.showQueue({ projectPaths: [cake], sessions });
  expect(queueButton().getAttribute("aria-label")).toBe("Merge queue: Paused · 1 waiting");
  expect(queueDialog().getByText(/Nothing merges until you resume/)).toBeTruthy();
  expect(queueDialog().getByRole("button", { name: "Start now" })).toHaveProperty("disabled", true);

  // An empty queue still says that it is paused, and still resumes.
  fixture.showQueue();
  expect(queueButton().getAttribute("aria-label")).toBe("Merge queue: Paused");
  await fixture.user.click(queueDialog().getByRole("button", { name: "Resume" }));
  await waitFor(() =>
    expect(delegated(cake).getByRole("switch", { name: "Auto-merge: on" })).toBeTruthy(),
  );
  expect(queueButton().getAttribute("aria-label")).toBe("Merge queue: empty");
  expect(queueButton().textContent).toBe("Merge queue");
  expect(fixture.setAutoMerge.mock.calls).toEqual([
    [cake, false],
    [cake, true],
  ]);
});

it("changes how long the merge queue collects, and offers no time to a merge manager's project", async () => {
  using fixture = setup();
  fixture.saveProject(cake, { ...checkCommand, customInstructions: "Keep me" });
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  const field = () =>
    queueDialog().getByRole<HTMLInputElement>("textbox", { name: "Minutes to collect sessions" });
  const saved = () =>
    fixture.setProjectSettings.mock.calls.map(([, settings]) => settings.mergeBatchMinutes);
  const type = async (text: string) => {
    await fixture.user.clear(field());
    await fixture.user.type(field(), text);
  };
  await fixture.user.click(queueButton());
  expect(field().value).toBe("30");
  await type("10{Enter}");
  await waitFor(() => expect(saved()).toEqual([10]));
  expect(fixture.setProjectSettings.mock.calls[0]).toMatchObject([
    cake,
    { ...checkCommand, customInstructions: "Keep me" },
  ]);
  expect(field().value).toBe("10");

  await type("2000{Enter}");
  expect(field().getAttribute("aria-invalid")).toBe("true");
  await type("20{Escape}");
  expect(screen.queryByRole("dialog", { name: "Merge queue" })).toBeNull();
  expect(saved()).toEqual([10]);

  await fixture.user.click(queueButton());
  expect(field().value).toBe("10");
  await type("5");
  await fixture.user.click(screen.getByRole("searchbox", { name: "Search sessions" }));
  await waitFor(() => expect(saved()).toEqual([10, 5]));

  fixture.saveProject(cake, {}, "my-session");
  await fixture.user.click(queueButton());
  expect(queueDialog().queryByRole("textbox")).toBeNull();
});

it("opens a session of the merge queue in place of the popup", async () => {
  using fixture = setup();
  fixture.saveProject(cake, checkCommand);
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  fixture.showQueue({
    projectPaths: [cake],
    sessions: [{ sessionId: "worker", inBatch: true }],
    activity: "checking",
  });
  act(() => queueButton().focus());
  await fixture.user.keyboard("{Enter}");
  const session = queueDialog().getByRole("button", { name: "worker" });
  while (document.activeElement !== session) await fixture.user.tab();
  await fixture.user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog", { name: "Merge queue" })).toBeNull();
  await waitFor(() =>
    expect(fixture.root.appShellStore.activeConversation?.sessionId).toBe("worker"),
  );
});

it("shows which projects of a shared merge queue are paused, and changes only its own", async () => {
  using fixture = setup();
  fixture.saveProject(cake, checkCommand);
  fixture.saveProject(other, { ...checkCommand, mergeBatchMinutes: 5 });
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
    </StoreProvider>,
  );
  fixture.showQueue({
    projectPaths: [cake, other],
    sessions: [
      { sessionId: "worker", inBatch: false },
      { sessionId: "my-other-session", inBatch: false },
    ],
    startsAt: Date.now() + 60_000,
  });
  expect(queueButton().getAttribute("aria-label")).toBe("Merge queue: 1 waiting · starts in 1 min");
  await fixture.user.click(queueButton());
  const group = (name: string) => within(queueDialog().getByRole("region", { name }));
  expect(group("Waiting").getAllByRole("button")).toHaveLength(1);
  expect(group("Paused: other").getByRole("button", { name: "my-other-session" })).toBeTruthy();
  expect(queueDialog().queryByText(/collects for/)).toBeNull();

  await fixture.user.click(queueDialog().getByRole("button", { name: "Pause Cake" }));
  await fixture.setAutoMerge(other, true);
  expect(queueButton().getAttribute("aria-label")).toBe("Merge queue: Paused · 1 waiting");
  expect(group("Not paused: other").getByRole("button", { name: "my-other-session" })).toBeTruthy();
  expect(queueDialog().getByText(/other collects for 5 min/)).toBeTruthy();
  expect(fixture.setAutoMerge.mock.calls[0]).toEqual([cake, false]);
});

it("keeps composer Activity controls with their owning pane as selection and running work change", async () => {
  using fixture = setup();
  const cakeSession = fixture.root.sessionRegistry.load("my-session", cake);
  const otherSession = fixture.root.sessionRegistry.load("my-other-session", other);
  const globalChat = fixture.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  const owners = [cakeSession.sessionId, otherSession.sessionId, globalChat.sessionId];
  let revision = 0;
  const publishWorker = (sessionId: string, status: "running" | "complete") =>
    act(() =>
      applySubagentUpdate(fixture.models.subagentCatalog(sessionId), sessionId, {
        _tag: "Snapshot",
        revision: ++revision,
        parentSessionId: sessionId,
        backgroundActive: status === "running",
        activities: [
          workerActivity({
            parentSessionId: sessionId,
            handleId: SubagentHandleId.make(
              `10000000-0000-4000-8000-00000000000${owners.indexOf(sessionId) + 1}`,
            ),
            status,
            streaming: status === "running",
          }),
        ],
      }),
    );
  render(
    <StoreProvider store={fixture.root}>
      <WorkspaceNavigatorContent />
      <section aria-label="Cake pane">
        <ConversationActivity
          sessionId={cakeSession.sessionId}
          placement="strip"
          subagents={cakeSession.subagentActivityStore}
          sideChat={cakeSession.conversationSessionStore.sideChatStore}
          composerSections={[
            {
              id: "attention",
              label: "Needs attention",
              count: 1,
              icon: null,
              summary: "to-do",
              accessibleLabel: "Needs attention",
              regionLabel: "Needs attention",
              renderContent: () => "Review the work",
            },
          ]}
        />
      </section>
      <section aria-label="Other pane">
        <ConversationActivity
          sessionId={otherSession.sessionId}
          placement="composer"
          subagents={otherSession.subagentActivityStore}
          sideChat={otherSession.conversationSessionStore.sideChatStore}
        />
      </section>
      <section aria-label="Global pane">
        <ConversationActivity
          sessionId={globalChat.sessionId}
          placement="composer"
          subagents={globalChat.subagentActivityStore}
          sideChat={globalChat.conversationSessionStore.sideChatStore}
        />
      </section>
      <section aria-label="Cake header without composer">
        <ConversationActivity
          sessionId={cakeSession.sessionId}
          subagents={cakeSession.subagentActivityStore}
          sideChat={cakeSession.conversationSessionStore.sideChatStore}
        />
      </section>
    </StoreProvider>,
  );
  const pane = (name: string) => within(screen.getByRole("region", { name }));
  const cakePane = pane("Cake pane");
  const otherPane = pane("Other pane");
  const globalPane = pane("Global pane");
  expect(cakePane.getByRole("button", { name: "Needs attention" })).toBeTruthy();
  expect(cakePane.queryByRole("switch")).toBeNull();
  for (const owner of owners) publishWorker(owner, "running");
  // A click in one pane closes the lists of the others, so keys keep them all open.
  const press = async (control: HTMLElement, key: string) => {
    act(() => control.focus());
    await fixture.user.keyboard(key);
  };
  for (const scope of [cakePane, otherPane, globalPane, pane("Cake header without composer")]) {
    await press(scope.getByRole("button", { name: "Activity, 1 running" }), "{Enter}");
  }
  const cakeSwitch = within(
    cakePane.getByRole("region", { name: "Conversation activity" }),
  ).getByRole("switch", { name: "Auto-merge: on" });
  expect(otherPane.queryByRole("switch")).toBeNull();
  expect(globalPane.queryByRole("switch")).toBeNull();
  expect(pane("Cake header without composer").queryByRole("switch")).toBeNull();
  cakeSwitch.focus();
  await fixture.user.keyboard(" ");
  await waitFor(() =>
    expect(delegated(cake).getByRole("switch", { name: "Auto-merge: off" })).toBeTruthy(),
  );

  fixture.select(otherChat);
  expect(cakePane.getByRole("region", { name: "Conversation activity" })).toBeTruthy();
  expect(cakePane.queryByRole("switch")).toBeNull();
  const otherSwitch = otherPane.getByRole("switch", { name: "Auto-merge: off" });
  await press(project(other).getByRole("switch"), " ");
  await waitFor(() => expect(otherSwitch.getAttribute("aria-checked")).toBe("true"));

  fixture.select(CAKE_CHAT_SESSION_ID);
  expect(screen.queryByRole("switch")).toBeNull();
  fixture.select(otherChat);
  act(() =>
    applySnapshot(fixture.models.projects, {
      projects: [
        projects[0]!,
        projectRecord({
          path: other,
          settings: { ...defaultProjectSettings(), worktreeLanding: "pull-request" },
        }),
      ],
    }),
  );
  expect(screen.queryByRole("switch")).toBeNull();
  expect(fixture.root.autoMergeStore.forProject(other)?.enabled).toBe(true);
  fixture.select(cakeChat);
  expect(cakePane.getByRole("switch", { name: "Auto-merge: off" })).toBeTruthy();
  publishWorker(cakeSession.sessionId, "complete");
  await fixture.user.click(cakePane.getByRole("button", { name: "Needs attention" }));
  expect(cakePane.getByRole("region", { name: "Needs attention" }).textContent).toContain(
    "Review the work",
  );
  expect(cakePane.queryByRole("switch")).toBeNull();
  expect(fixture.setAutoMerge.mock.calls).toEqual([
    [cake, false],
    [other, true],
  ]);
});
