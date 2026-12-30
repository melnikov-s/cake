/** @vitest-environment jsdom */
import { virtualTimers, restoreTimers } from "./virtual-timers";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { SubagentHandleId } from "../../../src/contracts/subagents/subagent-data";
import type { Client } from "../../../src/renderer/client/Client";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { snapshot } from "../helpers/piRuntimeFixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { workerMetadataFixture } from "./fixtures/subagent-projection-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

afterEach(cleanup);

const chatId = "01957936-0000-7000-8000-0000aaaa0001";
const rankingId = "01957936-0000-7000-8000-00001c9648c5";
const rankingTitle = "Recommend work that only waits for the user first";
const unloadedId = "01957936-0000-7000-8000-0000bbbb0002";
const todoId = "ed7e3267-19ed-4e44-8a9b-3c44dd8f790c";
const doneTodoId = "ed7e3267-19ed-4e44-8a9b-3c44dd8f7911";
const workerId = "10000000-0000-4000-8000-0000cccc0003";

const todo = (id: string, title: string, extra: Partial<ProjectTodo> = {}): ProjectTodo => ({
  id,
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  associations: [],
  ...extra,
});

function renderMessage(
  text: string,
  client: TestClientOverrides = {},
  items = [todo(todoId, "Tidy the `ranking` list")],
) {
  const fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/project" }),
        todos: {
          ...emptyProjectTodos(),
          archiveRevision: "v1",
          items,
        },
      },
    ],
    sessions: [
      sessionSummary({ sessionId: chatId, projectPath: "/project", title: "Chat" }),
      sessionSummary({
        sessionId: rankingId,
        projectPath: "/project",
        title: rankingTitle,
        resolved: true,
      }),
    ],
    client: {
      ...client,
      projectSessions: { open: async () => undefined, ...client.projectSessions },
      workspaces: { loadStagedSlashCommands: async () => [] },
      artifacts: { effective: async () => [] },
    },
  });
  const workers = fixture.models.subagentCatalog(chatId);
  workers.metadataLoaded = true;
  workers.metadata.push(
    workerMetadataFixture({
      parentSessionId: chatId,
      handleId: SubagentHandleId.make(workerId),
      task: "Measure the ranking",
      status: "running",
    }),
  );
  const { root } = fixture;
  applyConversationUpdate(root.sessionRegistry.load(chatId, "/project").model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      ...snapshot,
      sessionId: chatId,
      parts: [{ id: "answer", kind: "text", role: "assistant", status: "complete", text }],
    },
  });
  root.navigationStore.selectProjectSession(chatId);
  root.projectWorkbenchStore.showLoadedSession(chatId);
  root.sessionLayoutStore.ensureSession(chatId);
  const opened = { session: vi.fn(), subagent: vi.fn(), todo: vi.fn() };
  const view = render(
    <RendererRoot
      rootStore={root}
      openExternalUrl={vi.fn()}
      openSession={opened.session}
      openSubagent={opened.subagent}
      openTodo={opened.todo}
    />,
  );
  return {
    opened,
    discussed: fixture.models.discussedTodos,
    // jsdom has no layout, so the transcript never reports that it settled.
    user: userEvent.setup({ pointerEventsCheck: 0 }),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const isPill = (link: HTMLElement) => link.className.includes("bg-accent/12");
const tooltip = () => screen.findByRole("tooltip").then((bubble) => bubble.textContent);

it.each([
  ["session", "cake://session/1c9648c5", `${rankingTitle}, Resolved`],
  ["to-do", "cake://todo/dd8f790c", "Tidy the `ranking` list, Open"],
  ["subagent", `cake://subagent/${chatId}/cccc0003`, "Measure the ranking, Running"],
] as const)(
  "keeps a %s link with other words in the sentence",
  async (_kind, href, description) => {
    using fixture = renderMessage(
      `It is a small addition to [the work already fixing this](${href}). Do you want it?`,
    );
    const link = await screen.findByRole("link", { name: "the work already fixing this" });
    expect(isPill(link)).toBe(false);
    expect(link.querySelector("svg")).toBeNull();
    expect(link.closest("p")?.textContent).toBe(
      "It is a small addition to the work already fixing this. Do you want it?",
    );
    await fixture.user.hover(link);
    expect(await tooltip()).toBe(description);
    expect(link.getAttribute("aria-description")).toBe(description);
  },
);

it.each([
  ["its title", `[${rankingTitle}](cake://session/1c9648c5)`, rankingTitle],
  ["a generic word", "[Session](cake://session/1c9648c5)", rankingTitle],
  ["its short ID", "[1c9648c5](cake://session/1c9648c5)", rankingTitle],
  ["nothing", "Before [](cake://session/1c9648c5)", rankingTitle],
  [
    "its rendered title",
    "[Tidy the `ranking` list](cake://todo/dd8f790c)",
    "Tidy the `ranking` list",
  ],
  ["its address", `<cake://todo/${todoId}>`, "Tidy the `ranking` list"],
  [
    "a subagent's title",
    `[Measure the ranking](cake://subagent/${chatId}/${workerId})`,
    "Measure the ranking",
  ],
])("shows a pill with the whole title for a link labelled with %s", async (_label, text, title) => {
  using fixture = renderMessage(text);
  const link = await waitFor(() => {
    const found = screen.getAllByRole("link").find((item) => item.textContent?.trim() === title);
    if (!found) throw new Error("The pill is not here yet");
    return found;
  });
  expect(isPill(link)).toBe(true);
  expect(link.querySelector("svg")).not.toBeNull();
  expect(link.outerHTML).not.toMatch(/truncate|line-clamp|max-w-/);
  virtualTimers();
  try {
    await userEvent
      .setup({ pointerEventsCheck: 0, advanceTimers: vi.advanceTimersByTimeAsync })
      .hover(link);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
  } finally {
    restoreTimers();
  }
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(link.hasAttribute("aria-description")).toBe(false);
});

it("applies the same rule in lists, table cells and bold text", async () => {
  using _fixture = renderMessage(
    [
      "- [the ranking session](cake://session/1c9648c5)",
      `| Work |\n| --- |\n| [the ranking session](cake://session/1c9648c5) |\n| [Session](cake://session/1c9648c5) |`,
      `**[the ranking session](cake://session/1c9648c5)** and **[Session](cake://session/1c9648c5)**`,
    ].join("\n\n"),
  );
  const words = await screen.findAllByRole("link", { name: "the ranking session" });
  expect(words.map(isPill)).toEqual([false, false, false]);
  const titles = screen.getAllByRole("link").filter((link) => link.textContent === rankingTitle);
  expect(titles.map(isPill)).toEqual([true, true]);
  expect(within(screen.getByRole("table")).getAllByRole("link")).toHaveLength(2);
});

it("opens links by click and keyboard and shows the tooltip on keyboard focus", async () => {
  using fixture = renderMessage(
    `Ask [the ranking session](cake://session/1c9648c5?message=entry-42), [the list](cake://todo/dd8f790c) or [the worker](cake://subagent/${chatId}/${workerId}).`,
  );
  const session = await screen.findByRole("link", { name: "the ranking session" });
  expect(session.getAttribute("href")).toBe(`cake://session/${rankingId}?message=entry-42`);
  await fixture.user.click(session);
  expect(fixture.opened.session).toHaveBeenLastCalledWith("1c9648c5", "entry-42");
  // Tab itself moves to the message box, so reach the link as a reader's own navigation would.
  act(() => screen.getByRole("link", { name: "the list" }).focus());
  expect(await tooltip()).toBe("Tidy the `ranking` list, Open");
  await fixture.user.keyboard("{Enter}");
  expect(fixture.opened.todo).toHaveBeenLastCalledWith("dd8f790c");
  await fixture.user.click(screen.getByRole("link", { name: "the worker" }));
  expect(fixture.opened.subagent).toHaveBeenLastCalledWith(chatId, workerId, undefined);
});

it("looks up the title of an item that the window has not loaded only when the link is inspected", async () => {
  const lookup = vi.fn<Client["projectSessions"]["lookup"]>(async ({ sessionId }) =>
    sessionSummary({ sessionId, projectPath: "/project", title: "Remember resolved work" }),
  );
  const lookupTodos = vi.fn<Client["projectTodos"]["lookup"]>(async ({ ids }) =>
    ids.includes(doneTodoId) ? [todo(doneTodoId, "Ship the old list", { state: "done" })] : [],
  );
  using fixture = renderMessage(
    `See [the older session](cake://session/${unloadedId}) and [the shipped one](cake://todo/${doneTodoId}).`,
    { projectSessions: { lookup }, projectTodos: { lookup: lookupTodos } },
  );
  const link = await screen.findByRole("link", { name: "the older session" });
  expect(link.hasAttribute("aria-description")).toBe(false);
  expect(lookup.mock.calls.filter(([input]) => input.sessionId === unloadedId)).toEqual([]);
  await fixture.user.hover(link);
  expect(await tooltip()).toBe("Remember resolved work");
  expect(isPill(link)).toBe(false);
  await fixture.user.hover(screen.getByRole("link", { name: "the shipped one" }));
  await waitFor(() => expect(screen.getByRole("tooltip").textContent).toBe("Ship the old list"));
});

it("keeps the link usable when its title cannot be found", async () => {
  const lookup = vi.fn<Client["projectSessions"]["lookup"]>(async () => {
    throw new Error("No such session");
  });
  using fixture = renderMessage(`See [Session](cake://session/${unloadedId}).`, {
    projectSessions: { lookup },
  });
  const link = await screen.findByRole("link", { name: "Session" });
  await waitFor(() => expect(lookup).toHaveBeenCalled());
  await fixture.user.click(link);
  expect(fixture.opened.session).toHaveBeenCalledWith(unloadedId);
});

const emptyTodoTooltip = "Tidy the `ranking` list, Open, no messages yet";
const todoText = (name: string) =>
  screen.findByText(name).then((element) => {
    const reference = element.closest<HTMLElement>("[data-slot='todo-reference']");
    if (!reference) throw new Error("Not a to-do reference");
    return reference;
  });

it("shows a to-do without messages as text that opens nothing, with its tooltip", async () => {
  using fixture = renderMessage(
    "I made [a to-do to fix it](cake://todo/dd8f790c): [To-do](cake://todo/dd8f790c).",
  );
  act(() => fixture.discussed.apply({ _tag: "Snapshot", ids: [] }));
  const words = await todoText("a to-do to fix it");
  const pill = await todoText("Tidy the `ranking` list");
  expect(words.className).toContain("decoration-dashed");
  expect(isPill(pill)).toBe(true);
  expect(pill.className).toContain("outline-dashed");
  expect(screen.queryByRole("link", { name: /to-do|ranking/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /to-do|ranking/ })).toBeNull();
  for (const reference of [words, pill]) {
    // Within reach of Tab, although Enter and a click do nothing.
    expect(reference.tabIndex).toBe(0);
    expect(reference.getAttribute("aria-description")).toBe(emptyTodoTooltip);
    act(() => reference.focus());
    expect(await tooltip()).toBe(emptyTodoTooltip);
    await fixture.user.keyboard("{Enter}");
    await fixture.user.click(reference);
    act(() => reference.blur());
    await fixture.user.unhover(reference);
    await fixture.user.hover(reference);
    expect(await tooltip()).toBe(emptyTodoTooltip);
    await fixture.user.unhover(reference);
  }
  expect(fixture.opened.todo).not.toHaveBeenCalled();
});

it("turns into a link when the first message arrives, and keeps the reader's focus", async () => {
  using fixture = renderMessage("I made [a to-do to fix it](cake://todo/dd8f790c).");
  // Until Cake knows, it is the link that it has always been.
  const reference = await screen.findByRole("link", { name: "a to-do to fix it" });
  expect(reference.className).not.toContain("dashed");
  act(() => fixture.discussed.apply({ _tag: "Snapshot", ids: [doneTodoId] }));
  expect(screen.queryByRole("link", { name: "a to-do to fix it" })).toBeNull();
  act(() => reference.focus());
  act(() => fixture.discussed.apply({ _tag: "Changed", added: [todoId], removed: [] }));
  const link = screen.getByRole("link", { name: "a to-do to fix it" });
  expect(link).toBe(reference);
  expect(document.activeElement).toBe(link);
  expect(link.className).not.toContain("dashed");
  expect(link.getAttribute("aria-description")).toBe("Tidy the `ranking` list, Open");
  await fixture.user.keyboard("{Enter}");
  expect(fixture.opened.todo).toHaveBeenLastCalledWith("dd8f790c");
  // A new connection repeats what is known.
  act(() => fixture.discussed.apply({ _tag: "Snapshot", ids: [todoId] }));
  expect(screen.getByRole("link", { name: "a to-do to fix it" })).toBe(link);
  // Its last message can go, also while the window is not connected.
  act(() => fixture.discussed.apply({ _tag: "Changed", added: [], removed: [todoId] }));
  expect(screen.queryByRole("link", { name: "a to-do to fix it" })).toBeNull();
  act(() => fixture.discussed.apply({ _tag: "Snapshot", ids: [todoId] }));
  expect(screen.getByRole("link", { name: "a to-do to fix it" })).toBe(link);
  act(() => fixture.discussed.apply({ _tag: "Snapshot", ids: [doneTodoId] }));
  expect(screen.queryByRole("link", { name: "a to-do to fix it" })).toBeNull();
});

it("opens a to-do whose conversation shows a linked message, but not one that links its own chat", async () => {
  const source = (ref: string) => ({
    associations: [{ kind: "source" as const, ref, title: "Report" }],
  });
  using fixture = renderMessage(
    `See [the reported one](cake://todo/${todoId}) and [the planned one](cake://todo/${doneTodoId}).`,
    {},
    [
      todo(todoId, "Reported", source(`cake://session/${rankingId}?message=entry-1`)),
      todo(doneTodoId, "Planned", source(`cake://session/${CAKE_CHAT_SESSION_ID}?message=entry-2`)),
    ],
  );
  act(() => fixture.discussed.apply({ _tag: "Snapshot", ids: [] }));
  expect(await screen.findByRole("link", { name: "the reported one" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "the planned one" })).toBeNull();
});

it("draws many to-do links without a request", async () => {
  const items = Array.from({ length: 200 }, (_, index) =>
    todo(`ed7e3267-19ed-4e44-8a9b-3c44${String(index).padStart(8, "0")}`, `Work ${index}`),
  );
  const requests: string[] = [];
  const count =
    <A,>(name: string, answer: A) =>
    async () => {
      requests.push(name);
      return answer;
    };
  using fixture = renderMessage(
    items.map(({ id }, index) => `- [item ${index}](cake://todo/${id.slice(-8)})`).join("\n"),
    {
      projectTodos: {
        lookup: count("lookup", []),
        related: count("related", []),
        focus: count("focus", { ranges: [], before: null, linkedRefs: [] }),
      },
      sessionChats: { fullLink: count("fullLink", "") },
    },
    items,
  );
  await screen.findByRole("link", { name: "item 199" });
  act(() =>
    fixture.discussed.apply({ _tag: "Snapshot", ids: items.slice(100).map(({ id }) => id) }),
  );
  expect(screen.getAllByRole("link", { name: /^item / })).toHaveLength(100);
  expect(document.querySelectorAll("[data-slot='todo-reference']")).toHaveLength(200);
  expect(requests).toEqual([]);
});
