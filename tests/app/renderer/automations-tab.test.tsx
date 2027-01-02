/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  AutomationId,
  AutomationRunId,
  type AutomationSessionSummary,
  type AutomationSummary,
} from "../../../src/contracts/automations/automation-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import type { Client } from "../../../src/renderer/client/Client";
import { openFromCakeMenu } from "../../../src/renderer/commands/cake-menu";
import { App } from "../../../src/renderer/components/app";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applyAutomationCatalogUpdate } from "../../../src/renderer/reducers/AutomationReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";
import {
  automation,
  automationDefinition,
  automationOccurrence,
  automationRun,
  automationSession,
  automationSummary,
} from "./fixtures/automation-fixtures";
import { projectRecord } from "./fixtures/catalog-fixtures";

const cake = "/work/cake";
const web = "/work/web";
const cakeChat = `project-chat:${"a".repeat(64)}`;
const webChat = `project-chat:${"b".repeat(64)}`;
const idle = { runningSessions: 0, queuedOccurrences: 0 };
const id = (index: number) => AutomationId.make(`10000000-0000-4000-8000-00000000000${index}`);
const runId = (index: number) =>
  AutomationRunId.make(`20000000-0000-4000-8000-00000000000${index}`);
const at = (minute: number) => `2026-01-01T09:${String(minute).padStart(2, "0")}:00.000Z`;

const item = (
  index: number,
  name: string,
  rest: Partial<AutomationSummary> = {},
): AutomationSummary =>
  automationSummary({
    id: id(index),
    name,
    context: { _tag: "Project", projectPath: cake },
    activity: idle,
    ...rest,
  });
const run = (
  index: number,
  of: number,
  rest: Partial<AutomationSessionSummary> = {},
): AutomationSessionSummary =>
  automationSession({
    identity: {
      ...automationSession().identity,
      sessionId: `run-${index}`,
      runId: runId(index),
      automationId: id(of),
      context: { _tag: "Project", projectPath: cake },
    },
    running: false,
    ...rest,
  });
const failed = (index: number, minute: number, reason: string) => ({
  lastRun: { runId: runId(index), outcome: "failed", finishedAt: at(minute), reason } as const,
});
const completed = (index: number, minute: number) => ({
  lastRun: { runId: runId(index), outcome: "completed", finishedAt: at(minute) } as const,
});

/** One of each group in Cake, one in the other project, and one without a project. */
const automations = [
  item(1, "Hourly triage", { state: { _tag: "paused" }, ...completed(9, 1) }),
  item(2, "Nightly update", completed(2, 2)),
  item(3, "Test speed", failed(3, 3, "The suite stopped after 12 minutes")),
  item(4, "Watch main", { activity: { runningSessions: 1, queuedOccurrences: 0 } }),
  item(5, "Weekly report", { nextScheduledAt: "2035-01-01T09:00:00.000Z" }),
  item(6, "Web checks", {
    context: { _tag: "Project", projectPath: web },
    state: { _tag: "suspended", reason: "The model is not available" },
  }),
  item(7, "Morning brief", { context: { _tag: "Global" } }),
];
const sessions = [
  run(2, 2, { keptForReviewAt: at(2) }),
  run(3, 3),
  run(4, 4, { running: true, createdAt: new Date(Date.now() - 12 * 60_000).toISOString() }),
];

function setup({
  chat = cakeChat,
  catalog = { automations, sessions },
  client = {},
}: {
  /** What is open at first. Without it, Cake Chat. */
  chat?: string | null;
  catalog?: {
    automations: readonly AutomationSummary[];
    sessions: readonly AutomationSessionSummary[];
  };
  client?: TestClientOverrides;
} = {}) {
  let revision = 0;
  const publish = (next: typeof catalog) =>
    applyAutomationCatalogUpdate(fixture.models.automations, {
      _tag: "Snapshot",
      snapshot: {
        revision: ++revision,
        automations: next.automations,
        unresolvedSessions: next.sessions,
      },
    });
  const project = (path: string, name: string) => ({
    ...projectRecord({ path, name }),
    todos: emptyProjectTodos(),
  });
  const fixture = createRendererStoreFixture({
    projects: [project(cake, "Cake"), project(web, "Web")],
    client: {
      ...client,
      automations: {
        inspect: async ({ automationId }) => ({
          automation: automation({
            id: automationId,
            definition: automationDefinition({
              name: automations.find((each) => each.id === automationId)?.name ?? "",
              trigger: {
                _tag: "Schedule",
                schedule: {
                  _tag: "Calendar",
                  expression: "0 18 * * 5",
                  timeZone: "UTC",
                  startsAt: at(0),
                },
              },
            }),
          }),
          activity: idle,
        }),
        ...client.automations,
      },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: cakeChat, title: "Project Chat", projectPath: cake },
      { sessionId: webChat, title: "Project Chat", projectPath: web },
    ],
  });
  for (const sessionId of [CAKE_CHAT_SESSION_ID, cakeChat, webChat])
    applyConversationUpdate(fixture.models.cakeChatConversation(sessionId), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        sessionId,
        sessionFile: `/sessions/${sessionId}.jsonl`,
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
      },
    });
  publish(catalog);
  const { root } = fixture;
  if (chat) root.navigationStore.selectCakeChat(chat);
  const view = render(
    <StoreProvider store={root}>
      <App />
    </StoreProvider>,
  );
  return {
    ...fixture,
    publish: (next: typeof catalog) => act(() => publish(next)),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
type Fixture = ReturnType<typeof setup>;

const workspace = () => within(screen.getByRole("complementary", { name: "Workspace" }));
const tab = () => workspace().getByRole("button", { name: /^Automations:/ });
const openTab = () => fireEvent.click(tab());
const list = () => screen.getByRole("region", { name: "Automations" });
/** The names in each section of the list. */
const sections = () =>
  within(list())
    .getAllByRole("region")
    .map((section) => [
      section.getAttribute("aria-label"),
      ...within(section)
        .queryAllByRole("listitem")
        .map((row) => within(row).getByRole("button").textContent),
    ]);
const openRow = (name: string) => fireEvent.click(within(list()).getByRole("button", { name }));
const opened = (name: string) => screen.findByRole("region", { name: `Automation ${name}` });
/** Clicks once the line takes clicks: shortly after an item appears it ignores them. */
async function press(name: string) {
  const button = () => screen.getByRole("button", { name });
  await waitFor(() => expect(button().ariaDisabled).not.toBe("true"));
  await act(async () => fireEvent.click(button()));
}
const activeChat = ({ root }: Fixture) => root.appShellStore.activeConversation?.sessionId;

afterEach(cleanup);

it("groups a project's automations by what they need, and says how each last run ended", () => {
  using fixture = setup();
  openTab();
  expect(sections()).toEqual([
    ["Needs review", "Nightly update"],
    ["Failed", "Test speed"],
    ["Running", "Watch main"],
    ["Waiting", "Weekly report"],
    ["Paused", "Hourly triage"],
  ]);
  const text = (name: string) =>
    within(list()).getByRole("button", { name }).closest("li")?.textContent;
  expect(text("Nightly update")).toMatch(/Needs review Ran /);
  expect(text("Test speed")).toMatch(/Last run failed .*The suite stopped after 12 minutes/);
  expect(text("Watch main")).toMatch(/Running 12 min/);
  expect(text("Weekly report")).toMatch(/In \d+d/);
  expect(text("Hourly triage")).toMatch(/Paused Last run completed /);

  fireEvent.change(screen.getByRole("searchbox", { name: "Search automations" }), {
    target: { value: "WEEK" },
  });
  expect(sections()).toEqual([["Waiting", "Weekly report"]]);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search automations" }), {
    target: { value: "nothing" },
  });
  expect(screen.getByText("No matching automations.")).toBeTruthy();
  expect(fixture.root.automationsStore.signs.running).toBe(1);
});

it("moves an automation out of Needs review and Failed once those runs are resolved", () => {
  using fixture = setup();
  openTab();
  fixture.publish({ automations, sessions: sessions.filter(({ running }) => running) });
  expect(sections()).toEqual([
    ["Running", "Watch main"],
    ["Waiting", "Weekly report", "Nightly update", "Test speed"],
    ["Paused", "Hourly triage"],
  ]);
});

it("keeps what ran once and then archived itself in view until its run is resolved", () => {
  const once = item(1, "Once", { state: { _tag: "archived" }, ...completed(1, 1) });
  using fixture = setup({
    catalog: { automations: [once], sessions: [run(1, 1, { keptForReviewAt: at(1) })] },
  });
  openTab();
  expect(sections()).toEqual([["Needs review", "Once"]]);
  fixture.publish({ automations: [once], sessions: [] });
  expect(sections()).toEqual([["Archived"]]);
  fireEvent.click(screen.getByRole("button", { name: /^Archived/ }));
  expect(sections()).toEqual([["Archived", "Once"]]);
});

it("shows on the tab what runs or needs someone while another tab is open", () => {
  using fixture = setup();
  const sign = () =>
    [...tab().querySelectorAll("[data-sign]")].map((dot) => dot.getAttribute("data-sign"));
  expect(workspace().getByRole("button", { name: /^To-dos/ }).ariaPressed).toBe("true");
  expect(tab().ariaPressed).toBe("false");
  expect(tab().dataset.tooltip).toBe(
    "Automations: 1 running, 1 needs review, 1 failed, 1 waiting, 1 paused",
  );
  expect(within(tab()).getByRole("img", { name: "1 running" })).toBeTruthy();
  expect(sign()).toEqual(["failed"]);

  const only = (automation: AutomationSummary, ...kept: AutomationSessionSummary[]) =>
    fixture.publish({ automations: [automation], sessions: kept });
  only(automations[1]!, sessions[0]!);
  expect(sign()).toEqual(["attention"]);
  only(automations[0]!);
  expect(tab().dataset.tooltip).toBe("Automations: 1 paused");
  expect(sign()).toEqual(["paused"]);
  only(automations[4]!);
  expect(sign()).toEqual([]);
  // Another project's automation is not this tab's business.
  only(automations[5]!);
  expect(tab().dataset.tooltip).toBe("Automations: none");
});

it("lists every project in Cake Chat, and what has no project at the end", async () => {
  using fixture = setup({ chat: null });
  openTab();
  expect(sections()).toEqual([
    ["Cake", "Nightly update", "Test speed", "Watch main", "Weekly report", "Hourly triage"],
    ["Web", "Web checks"],
    ["No project", "Morning brief"],
  ]);
  openRow("Web checks");
  const detail = await opened("Web checks");
  expect(detail.textContent).toContain("The model is not available");
  expect(within(detail).getByRole("button", { name: "Retry activation" })).toBeTruthy();

  // A project's tab does not show what belongs to another one.
  await act(async () => fixture.root.navigationStore.openProjectChat(cake));
  expect(sections()[0]).toEqual(["Needs review", "Nightly update"]);
});

it("opens an automation with its facts, runs and notes, and goes back to the list", async () => {
  const history = vi.fn<Client["automations"]["history"]>(async () => ({
    occurrences: [
      automationOccurrence({
        automationId: id(2),
        disposition: { _tag: "started", runId: runId(2) },
      }),
    ],
    runs: [
      automationRun({
        id: runId(2),
        automationId: id(2),
        sessionId: "run-2",
        context: { _tag: "Project", projectPath: cake },
        status: { _tag: "completed", finishedAt: at(2) },
      }),
    ],
    total: 1,
    nextOffset: null,
  }));
  const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () => undefined);
  using fixture = setup({ client: { automations: { history }, projectSessions: { resolve } } });
  openTab();
  // The list itself reads no history.
  expect(history).not.toHaveBeenCalled();
  openRow("Nightly update");
  const detail = within(await opened("Nightly update"));
  expect(await detail.findByText(/^Every Friday at (6:00.p\.?m\.?|18:00)$/i)).toBeTruthy();
  expect(detail.getByText("Keep for review")).toBeTruthy();
  expect(history).toHaveBeenLastCalledWith(
    { automationId: id(2), offset: 0, limit: 20 },
    expect.anything(),
  );
  // A new run shows up by itself.
  fixture.publish({ automations, sessions });
  await waitFor(() => expect(history).toHaveBeenCalledTimes(2));

  fireEvent.click(await detail.findByRole("button", { name: /^Open run/ }));
  expect(activeChat(fixture)).toBe("run-2");
  // The run keeps its project's tab beside it.
  expect(tab().dataset.tooltip).toContain("1 needs review");
  const crumbs = within(screen.getByRole("navigation", { name: "Automation identity" }));
  expect(crumbs.getByRole("button", { name: "Cake" })).toBeTruthy();
  expect(crumbs.getByRole("button", { name: "Nightly update" })).toBeTruthy();

  await act(async () =>
    fireEvent.click(within(await opened("Nightly update")).getAllByText("Resolve")[0]!),
  );
  expect(resolve).toHaveBeenCalledWith(
    { sessionId: "run-2", userInitiated: true },
    expect.anything(),
  );
  // The tab leads back to its list, as its name does.
  openTab();
  expect(sections()[0]).toEqual(["Needs review", "Nightly update"]);
});

it("puts an example into the chat when there are no automations", async () => {
  using fixture = setup({ catalog: { automations: [], sessions: [] } });
  openTab();
  expect(screen.getByText("No automations yet.")).toBeTruthy();
  const example = screen.getByRole("button", { name: /^Every Friday at six/ });
  await act(async () => fireEvent.click(example));
  expect(
    fixture.root.cakeChatCollectionStore.registry.load(cakeChat).conversationSessionStore
      .composerStore.draftStore.text,
  ).toBe(example.textContent);
});

it("keeps an unsaved form while the user looks at a chat, and drops it on Cancel", async () => {
  using fixture = setup();
  openTab();
  fireEvent.click(screen.getByRole("button", { name: "New automation" }));
  const name = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Automation name" });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).value).toBe(cake);
  fireEvent.change(name(), { target: { value: "Half done" } });
  // The list stays beside the form, for the same project.
  expect(sections()[0]).toEqual(["Needs review", "Nightly update"]);
  await act(async () => fixture.root.navigationStore.openProjectChat(cake));
  expect(screen.queryByRole("textbox", { name: "Automation name" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New automation" }));
  expect(name().value).toBe("Half done");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(activeChat(fixture)).toBe(cakeChat);
  fireEvent.click(screen.getByRole("button", { name: "New automation" }));
  expect(name().value).toBe("New automation");
});

it("asks for the user with each finished run that is kept, until it is resolved", async () => {
  const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () =>
    fixture.publish({ automations, sessions: sessions.slice(1) }),
  );
  using fixture = setup({ client: { projectSessions: { resolve } } });
  const next = () => screen.queryByRole("group", { name: "Next automation" });
  expect(next()?.textContent).toMatch(/^Needs you.*Nightly updateReview the run of /);
  // It is no to-do, so it has no Later, and opening it is not dealing with it.
  expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  await press("Open attention: Nightly update");
  expect(activeChat(fixture)).toBe("run-2");
  await act(async () => fixture.root.navigationStore.openProjectChat(cake));
  expect(next()).not.toBeNull();
  await press("Resolve: Nightly update");
  expect(resolve).toHaveBeenCalledWith(
    { sessionId: "run-2", userInitiated: true },
    expect.anything(),
  );
  // The failed run is in the tab, but asks for nobody.
  expect(next()).toBeNull();
});

it("asks for the user when Cake suspended an automation, in its own project only", async () => {
  using fixture = setup();
  await act(async () => fixture.root.navigationStore.openProjectChat(web));
  expect(screen.getByRole("group", { name: "Next automation" }).textContent).toContain(
    "Suspended: The model is not available",
  );
  await press("Open attention: Web checks");
  await opened("Web checks");
  expect(activeChat(fixture)).toBe(webChat);
  fixture.publish({
    automations: automations.map((each) =>
      each.id === id(6) ? { ...each, state: { _tag: "paused" } } : each,
    ),
    sessions,
  });
  expect(screen.queryByRole("group", { name: "Next automation" })).toBeNull();
});

it("lists to-dos that need the user before runs that do", async () => {
  using fixture = setup();
  const todo = {
    id: "00000000-0000-4000-8000-000000000011",
    title: "Choose shortcut",
    description: "",
    status: "",
    state: "open" as const,
    revision: 0,
    associations: [],
    needsAttention: true,
    attentionReason: "Which one?",
  };
  act(() =>
    applySnapshot(fixture.models.projects, {
      projects: [
        {
          ...projectRecord({ path: cake, name: "Cake" }),
          todos: { ...emptyProjectTodos(), items: [todo] },
        },
      ],
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "1 of 2 things that need you" }));
  const items = within(screen.getByRole("list", { name: "Needs attention items" }));
  expect(items.getAllByRole("listitem").map((each) => each.textContent)).toEqual([
    expect.stringContaining("Choose shortcut"),
    expect.stringMatching(/Nightly updateReview the run of .*Resolve/),
  ]);
  fireEvent.click(items.getByRole("button", { name: "Open attention: Nightly update" }));
  expect(activeChat(fixture)).toBe("run-2");
});

it("leads from every old way into the page to the tab", async () => {
  using fixture = setup();
  const { root } = fixture;
  expect(screen.queryByRole("button", { name: "Automations" })).toBeNull();

  act(() => root.navigationStore.showSettings());
  act(() => void openFromCakeMenu(root, "automations"));
  expect(activeChat(fixture)).toBe(cakeChat);
  expect(sections()[0]).toEqual(["Needs review", "Nightly update"]);

  // From elsewhere, such as the activity history: its own project's chat comes with it.
  await act(async () => root.navigationStore.openAutomation(id(6)));
  await opened("Web checks");
  expect(activeChat(fixture)).toBe(webChat);
  await act(async () => root.navigationStore.openAutomation(id(7)));
  await opened("Morning brief");
  expect(root.workspaceProjectPath).toBeUndefined();

  await act(async () => {
    await root.applicationControlStore.invoke({
      name: "app.workspace",
      arguments: { mode: "todos", visible: true },
    });
    expect(
      await root.applicationControlStore.invoke({
        name: "app.workspace",
        arguments: { mode: "automations", visible: true },
      }),
    ).toMatchObject({ ok: true, workspace: { visible: true, mode: "automations" } });
  });
  expect(tab().ariaPressed).toBe("true");
});

it("is one of the tabs of a phone or tablet held upright, with its sign and the way back to it", async () => {
  using fixture = setup();
  const { root } = fixture;
  act(() =>
    root.workspaceNavigatorStore.setLayout({ orientation: "vertical", touch: true, tabs: true }),
  );
  const views = () => within(screen.getByRole("group", { name: "Views" }));
  const automationsTab = () => views().getByRole("button", { name: /^Automations:/ });
  const chosen = () =>
    views()
      .getAllByRole("button", { pressed: true })
      .map((button) => button.textContent);
  fireEvent.click(views().getByRole("button", { name: "Chat" }));
  expect(automationsTab().querySelector('[data-sign="failed"]')).not.toBeNull();
  expect(within(automationsTab()).getByRole("img", { name: "1 running" })).toBeTruthy();

  fireEvent.click(automationsTab());
  openRow("Nightly update");
  const detail = within(await opened("Nightly update"));
  fireEvent.click(detail.getByRole("button", { name: "Task" }));
  fireEvent.click(await detail.findByRole("button", { name: "Edit" }));
  // The form takes the place of the chat, and Cancel leads back to the tab.
  expect(chosen()).toEqual(["Chat"]);
  const crumbs = within(screen.getByRole("navigation", { name: "Automation identity" }));
  expect(await crumbs.findByRole("button", { name: "Nightly update" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await opened("Nightly update");
  expect(automationsTab().ariaPressed).toBe("true");
  fireEvent.click(automationsTab());
  expect(sections()[0]).toEqual(["Needs review", "Nightly update"]);
});
