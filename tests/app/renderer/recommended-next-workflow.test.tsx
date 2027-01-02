/** @vitest-environment jsdom */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Effect, Layer, ManagedRuntime, PubSub, Stream } from "effect";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  emptyProjectTodos,
  type ProjectTodo,
  type ProjectTodoUserMutation,
} from "../../../src/contracts/projects/project-todos";
import type { ChatSubjectTarget } from "../../../src/contracts/cake-chats/chat-memory";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import {
  answer,
  composerRecommendation,
  discuss,
  discussed,
  recommend,
} from "../../../src/domain/projects/projectTodoRecommendation";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import { observeCatalog } from "../../../src/domain/projects/projects";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { applyProjectCatalogUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import type {
  CakeSessionHandle,
  CakeSessionRuntimes,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../../src/services/storage/ChatMemoryStorage";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { ask } from "../helpers/permanentChatFixture";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import { linkedSessionLayer, workLayer } from "../helpers/workLayer";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const scope = "/project";
const chat = projectChatSessionId(scope);
const id = (index: number) => `00000000-0000-4000-8000-0000000000${index}`;
const todo = (index: number, title: string, fields: Partial<ProjectTodo> = {}): ProjectTodo => ({
  id: id(index),
  title,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  createdAt: `2026-11-0${index % 10}T12:00:00.000Z`,
  ...fields,
});
type Submit = CakeSessionHandle["submit"];
type LiveSessions = Effect.Success<ReturnType<CakeSessionRuntimes["Service"]["liveSessions"]>>;

/** Cake's real to-dos, chat memory and recommendations, with nothing but the agents faked. */
async function backend(items: ProjectTodo[]) {
  const directory = await mkdtemp(join(tmpdir(), "cake-recommended-next-"));
  let live: LiveSessions = [];
  const liveChanges = Effect.runSync(PubSub.unbounded<void>());
  /** The to-dos whose message the busy chat has in its queue. */
  let queued: readonly string[] = [];
  const queue = (todoIds: readonly string[]) => {
    queued = todoIds;
    Effect.runSync(PubSub.publish(liveChanges, undefined));
  };
  const accept: Submit = (input) =>
    Effect.sync(() => {
      if (input.internal?._tag === "RecommendedTodo") queue([...queued, input.internal.todoId]);
      return input.turnId;
    });
  const submit = vi.fn<Submit>(accept);
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      linkedSessionLayer(),
      makeChatMemoryStorageLive(directory),
      projectTodoLayer({ initialTodos: { ...emptyProjectTodos(), items } }),
      WorktreeLandingCoordinatorLive,
      fakeManagedWorktrees({ records: () => Effect.succeed([]) }),
      workLayer({
        // SAFETY: opening a recommendation only sends one message through the handle.
        acquireSession: () =>
          Effect.succeed({ profile: "CakeChatSession", submit } as unknown as CakeSessionHandle),
        liveSessions: () =>
          Effect.sync(() => [
            ...live,
            {
              sessionId: chat,
              workingDirectory: scope,
              working: false,
              lastEventAt: 0,
              openedTodoIds: queued,
            },
          ]),
        liveSessionChanges: () =>
          Stream.concat(Stream.succeed(undefined), Stream.fromPubSub(liveChanges)),
      }),
    ),
  );
  onTestFinished(async () => {
    await runtime.dispose();
    await rm(directory, { force: true, recursive: true });
  });
  await runtime.runPromise(
    Effect.flatMap(ChatMemoryStorage, (memory) =>
      memory.startSource({
        chatId: chat,
        sessionId: "source",
        integration: "pi",
        startedAt: 1,
        reason: "first",
      }),
    ),
  );
  let messages = 0;

  /** One window, in its own part of the document. */
  const openWindow = async (now?: number) => {
    const fixture = createRendererStoreFixture({
      client: {
        projectTodos: {
          answerRecommendation: ({ id, choice, skips }) =>
            runtime.runPromise(answer(scope, id, choice, skips)),
          discussRecommendation: ({ id }) => runtime.runPromise(discuss(scope, id)),
          mutateUser: ({ mutation }) =>
            runtime.runPromise(projectTodos.mutateUser(scope, mutation)),
        },
      },
    });
    const updates = runtime.runFork(
      Effect.flatMap(observeCatalog(), (stream) =>
        Stream.runForEach(stream, (update) =>
          Effect.sync(() => act(() => applyProjectCatalogUpdate(fixture.models.projects, update))),
        ),
      ),
    );
    await waitFor(() => expect(fixture.models.projects.find(scope)).toBeDefined());
    applySnapshot(fixture.models.cakeChatCatalog, {
      loaded: true,
      sessions: [{ sessionId: chat, title: "Project Chat", projectPath: scope }],
    });
    const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
    // Start the controlled clock after the catalog has loaded, before the first render.
    if (now !== undefined) {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
      onTestFinished(() => void vi.useRealTimers());
    }
    const view = render(
      <StoreProvider store={fixture.root}>
        <CakeChatComposerHeader session={session} />
      </StoreProvider>,
    );
    onTestFinished(() => {
      updates.interruptUnsafe();
      view.unmount();
      fixture[Symbol.dispose]();
    });
    const ui = within(view.container);
    /** The one bar, while it has this label. */
    const bar = (label: "Suggested" | "Needs you") => () => {
      const group = ui.queryByRole("group", { name: "Next to-do" });
      return group && within(group).queryByText(label) ? group : null;
    };
    const pill = bar("Suggested");
    const next = bar("Needs you");
    return {
      session,
      fixture,
      ui,
      pill,
      /** The line of the to-do that needs attention. */
      next,
      attends: (title: string) =>
        waitFor(() => expect(next()?.textContent ?? "").toContain(title), { timeout: 3000 }),
      focusRequests: () =>
        session.conversationSessionStore.composerStore.draftStore.focusRequestRevision,
      /** The to-do it recommends or asks about, once it is this one. */
      shows: (title: string) =>
        waitFor(() => expect(pill()?.textContent ?? "").toContain(title), { timeout: 3000 }),
      showsNothing: () => waitFor(() => expect(pill()).toBeNull()),
      press: async (name: string) => {
        const button = () => ui.getByRole("button", { name });
        // Shortly after a to-do appears it ignores clicks.
        await waitFor(() => expect(button().ariaDisabled).not.toBe("true"));
        fireEvent.click(button());
      },
    };
  };
  return {
    submit,
    accept,
    openWindow,
    run: runtime.runPromise,
    /** The user writes about this, which makes it what the chat is about. */
    talkAbout: (subject: ChatSubjectTarget) =>
      runtime.runPromise(
        ask({ chatId: chat }, `turn-${++messages}`, Date.now() + messages, {
          subject,
          sourceSessionId: "source",
        }),
      ),
    /** The user removes everything from the queue. */
    clearQueue: () => queue([]),
    /** The chat's agent answers what waits. */
    runQueue: async () => {
      for (const todoId of queued) await runtime.runPromise(discussed(scope, todoId));
      queue([]);
    },
    change: (mutation: ProjectTodoUserMutation) =>
      runtime.runPromise(projectTodos.mutateUser(scope, mutation)),
    working: (...sessionIds: string[]) => {
      live = sessionIds.map((sessionId) => ({
        sessionId,
        workingDirectory: scope,
        working: true,
        lastEventAt: 0,
      }));
      Effect.runSync(PubSub.publish(liveChanges, undefined));
    },
  };
}

it("adds the automatic date to a visible suggestion at 24 elapsed hours, not at midnight", async () => {
  const cake = await backend([todo(11, "Icons", { remainingWork: "Check contrast." })]);
  const window = await cake.openWindow(Date.parse("2026-11-02T11:59:59.999Z"));
  const button = window.ui.getByRole("button", { name: "Suggested: Icons" });
  const check = (details: string) => {
    expect(button.textContent).toBe(`SuggestedIcons${details}`);
    expect(button.dataset.tooltip).toBe(`Icons — ${details}`);
    expect(button.getAttribute("aria-description")).toBe(details);
  };
  check("Still to do: Check contrast.");
  await act(() => vi.advanceTimersByTimeAsync(1));
  check("Open since Nov 1, 2026. Still to do: Check contrast.");
});

it("keeps a recent to-do's ranked reason until outdated, then shows only the next step", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-02T12:05:00Z") });
  onTestFinished(() => void vi.useRealTimers());
  const cake = await backend([todo(11, "Icons"), todo(12, "Search")]);
  const window = await cake.openWindow();
  const entry = {
    id: id(12),
    reason: "Open since the last release and blocking sign-in.",
    nextStep: "Try it.",
  };
  await act(() => cake.run(recommend(scope, { items: [entry] })));
  await window.shows(`Search${entry.reason} ${entry.nextStep}`);
  await act(() =>
    cake.run(
      projectTodos.update(scope, {
        id: id(12),
        expectedRevision: 0,
        description: "Updated.",
      }),
    ),
  );
  await window.shows("SearchStart it, or close it if it is no longer needed.");
});

it("always recommends one, goes on with Skip, and shows the same in every window", async () => {
  const cake = await backend([todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")]);
  const first = await cake.openWindow();
  const second = await cake.openWindow();
  const both = async (title: string) => {
    await first.shows(title);
    await second.shows(title);
  };
  await both("Icons");
  expect(first.pill()?.textContent).toContain("Open since Nov 1, 2026.");
  // One button, and no menu behind it.
  expect(
    within(first.pill()!)
      .getAllByRole("button")
      .map((button) => button.ariaLabel ?? button.textContent),
  ).toEqual(["Suggested: Icons", "Skip"]);
  // The second skip puts each last too. Nothing asks before its turn comes again.
  for (const turn of ["Icons", "Search", "Build", "Icons", "Search", "Build"]) {
    await both(`Suggested${turn}Open since`);
    await first.press("Skip");
  }
  await both("IconsClose it?");
  expect(first.ui.queryByRole("button", { name: "Skip" })).toBeNull();
  await second.press("Keep");
  await both("SearchClose it?");
  await second.press("Close");
  await both("BuildClose it?");
  await first.press("Close");
  // The only one left. Skipping it could show nothing else.
  await both("SuggestedIconsOpen since");
  const skip = first.ui.getByRole("button", { name: "Skip" });
  await waitFor(() =>
    expect(first.ui.getByRole("button", { name: "Suggested: Icons" }).ariaDisabled).not.toBe(
      "true",
    ),
  );
  expect(skip.ariaDisabled).toBe("true");
  expect(skip.dataset.tooltip).toBe("There is no other to-do to suggest");
  fireEvent.click(skip);
  expect(first.session.recommendationBusy).toBe(false);
  expect(first.fixture.models.projects.find(scope)?.todoRecommendations.skips).toEqual({});
  expect(cake.submit).not.toHaveBeenCalled();
});

it("keeps a skipped to-do last when the chat's agent ranks it, until the user asks for it", async () => {
  const cake = await backend([todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")]);
  const window = await cake.openWindow();
  const entry = (index: number) => ({ id: id(index), reason: "Asked.", nextStep: "Try it." });
  const rank = (...items: (ReturnType<typeof entry> & { bringBack?: boolean })[]) =>
    act(() => cake.run(recommend(scope, { items })));
  await window.shows("Icons");
  await window.press("Skip");
  await window.shows("Search");

  const ranked = await rank(entry(11), entry(13));
  expect(ranked.order.map(({ title }) => title)).toEqual(["Build", "Search", "Icons"]);
  expect(ranked).toMatchObject({
    shown: id(13),
    skippedByUser: [{ id: id(11), title: "Icons" }],
  });
  await window.shows("Build");

  const back = await rank({ ...entry(11), bringBack: true });
  expect(back.shown).toBe(id(11));
  expect(back).not.toHaveProperty("skippedByUser");
  await window.shows("IconsAsked. Try it.");
  // It is saved like any other entry.
  expect(window.fixture.models.projects.find(scope)?.todoRecommendations).toEqual({
    ranked: [11, 13].map((index) => ({ ...entry(index), revision: 0 })),
    later: [],
    skips: {},
  });

  // Once its turn came and the user discussed it, the agent can rank it again.
  for (const title of ["Icons", "Build", "Search"]) {
    await window.shows(title);
    await window.press("Skip");
  }
  await window.press("Suggested: Icons");
  await window.shows("Build");
  await act(() => cake.runQueue());
  expect((await rank(entry(11))).shown).toBe(id(11));
  await window.shows("Icons");
});

it.each(["the rule", "the chat's agent"])(
  "replaces what %s recommends at once when it closes, is snoozed, needs attention or starts running",
  async (by) => {
    const linked = {
      associations: [{ kind: "session" as const, sessionId: "worker", title: "Work" }],
    };
    const cake = await backend([
      todo(11, "Closes"),
      todo(12, "Snoozes"),
      todo(13, "Runs", linked),
      todo(14, "Last"),
    ]);
    const window = await cake.openWindow();
    const entry = (index: number) => ({ id: id(index), reason: "Asked.", nextStep: "Try it." });
    if (by !== "the rule")
      await act(() =>
        cake.run(recommend(scope, { items: [11, 12, 13, 14].map((index) => entry(index)) })),
      );
    const revision = async (index: number) =>
      (await cake.run(projectTodos.read(scope, id(index)))).revision;
    await window.shows("Closes");
    await cake.change({ _tag: "SetState", id: id(11), expectedRevision: 0, state: "done" });
    await window.shows("Snoozes");
    await cake.change({
      _tag: "Snooze",
      id: id(12),
      expectedRevision: await revision(12),
      until: "2030-01-01T00:00:00.000Z",
    });
    await window.shows("Runs");
    cake.working("worker");
    await window.shows("Last");
    cake.working();
    await window.shows("Runs");
    cake.working("worker");
    await window.shows("Last");
    // Needs attention has its own line. Nothing else is left to recommend.
    await cake.run(
      projectTodos.update(scope, {
        id: id(14),
        expectedRevision: await revision(14),
        needsAttention: true,
        attentionReason: "Choose a color",
      }),
    );
    await window.showsNothing();
    expect(window.ui.getByRole("button", { name: "Open attention: Last" })).toBeTruthy();
  },
);

it("shows only Needs attention while there is some, then the same recommendation again", async () => {
  const cake = await backend([
    todo(11, "Icons"),
    todo(12, "Search"),
    todo(13, "Decide", { needsAttention: true, attentionReason: "Choose a color" }),
  ]);
  const window = await cake.openWindow();
  const saved = () => window.fixture.models.projects.find(scope)?.todoRecommendations;
  const flag = async (index: number) =>
    cake.run(
      projectTodos.update(scope, {
        id: id(index),
        expectedRevision: (await cake.run(projectTodos.read(scope, id(index)))).revision,
        needsAttention: true,
        attentionReason: "Look at the result",
        attentionRequestId: "result",
      }),
    );
  const attention = (name: string) => window.ui.findByRole("button", { name });
  await attention("Open attention: Decide");
  expect(window.pill()).toBeNull();

  await window.press("Clear attention: Decide");
  await window.shows("Icons");
  await window.press("Skip");
  await window.shows("Search");
  const order = saved();
  expect(order).toMatchObject({ later: [id(11)], skips: { [id(11)]: 1 } });

  // One arrives while a recommendation shows, then a second one.
  await flag(11);
  await attention("Open attention: Icons");
  await window.showsNothing();
  await flag(13);
  // The new one waits behind it.
  await attention("1 of 2 to-dos that need you");
  expect(window.next()?.textContent).toContain("Icons");
  await cake.change({
    _tag: "SetState",
    id: id(13),
    expectedRevision: (await cake.run(projectTodos.read(scope, id(13)))).revision,
    state: "done",
  });
  await attention("Open attention: Icons");
  expect(window.pill()).toBeNull();
  // The section leaves a snoozed one out, so it hides nothing.
  await cake.change({
    _tag: "Snooze",
    id: id(11),
    expectedRevision: (await cake.run(projectTodos.read(scope, id(11)))).revision,
    until: "2030-01-01T00:00:00.000Z",
  });
  await window.shows("Search");
  expect(window.ui.queryByRole("button", { name: /attention/i })).toBeNull();
  expect(saved()).toEqual(order);
});

const about = (index: number): ChatSubjectTarget => ({ _tag: "Todo", id: id(index), chatId: chat });
const aboutTopic = (topic: string): ChatSubjectTarget => ({
  _tag: "NewTopic",
  id: `topic-${topic}`,
  title: topic,
});

it("suggests the next one while the chat is about the first, in the bar and to the agent", async () => {
  const cake = await backend([todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")]);
  const entry = (index: number) => ({ id: id(index), reason: "Asked.", nextStep: "Try it." });
  await cake.run(recommend(scope, { items: [entry(11), entry(12)] }));
  await cake.talkAbout(about(11));
  // Known at the first render, although no session of the chat is open.
  const window = await cake.openWindow();
  const saved = () => window.fixture.models.projects.find(scope)?.todoRecommendations;
  const order = saved();
  const suggests = async (index: number, title: string) => {
    await window.shows(title);
    const read = await cake.run(recommend(scope, {}));
    expect(read.shown).toBe(id(index));
    expect(read.order.map((item) => item.title)).toEqual(["Icons", "Search", "Build"]);
    expect((await cake.run(composerRecommendation(scope)))?.id).toBe(id(index));
  };
  expect(window.pill()?.textContent).toContain("Search");
  await suggests(12, "Search");
  // A window that still showed it can't open it again.
  expect(await cake.run(discuss(scope, id(11)))).toBeNull();
  await cake.talkAbout(about(12));
  await suggests(11, "Icons");
  await cake.talkAbout(aboutTopic("lunch"));
  await suggests(11, "Icons");
  // None of this counted as a skip or changed the order.
  expect(saved()).toEqual(order);
  expect(order).toMatchObject({ later: [], skips: {} });
});

it("has no bar while the only to-do is what the chat is about, unless it needs attention", async () => {
  const cake = await backend([todo(11, "Icons")]);
  const window = await cake.openWindow();
  await window.shows("Icons");
  await cake.talkAbout(about(11));
  await window.showsNothing();
  expect(window.ui.queryByRole("group", { name: "Next to-do" })).toBeNull();
  expect((await cake.run(recommend(scope, {}))).shown).toBeNull();
  await cake.run(
    projectTodos.update(scope, {
      id: id(11),
      expectedRevision: 0,
      needsAttention: true,
      attentionReason: "Choose a color",
    }),
  );
  await window.attends("Icons");
  await window.press("Clear attention: Icons");
  await window.showsNothing();
  await cake.talkAbout(aboutTopic("lunch"));
  await window.shows("Icons");
});

it("does not offer to resume the topic that the chat is about", async () => {
  const cake = await backend([todo(11, "Icons")]);
  const window = await cake.openWindow();
  await cake.talkAbout(aboutTopic("drawing"));
  await cake.talkAbout(aboutTopic("lunch"));
  const resume = {
    subjectId: "topic-drawing",
    reason: "Crops agreed.",
    nextStep: "Ready to build?",
  } as const;
  await cake.run(
    Effect.flatMap(ChatMemoryStorage, (memory) => recommend(scope, { resume }, memory)),
  );
  await window.shows("drawing");
  await cake.talkAbout({ _tag: "Topic", id: "topic-drawing" });
  await window.shows("Icons");
  expect((await cake.run(recommend(scope, {}))).shown).toBe(id(11));
  // The only other suggestion is what the chat is about, so there is nothing to skip to.
  expect(window.ui.getByRole("button", { name: "Skip" }).ariaDisabled).toBe("true");
  await cake.talkAbout({ _tag: "Topic", id: "topic-lunch" });
  await window.shows("drawing");
});

const waiting = (index: number, title: string) =>
  todo(index, title, {
    needsAttention: true,
    attentionReason: `Decide about ${title}`,
    attentionSequence: index,
  });

it("dismisses one after another in the same place, but not one the user has not seen", async () => {
  const cake = await backend([
    waiting(11, "Icons"),
    waiting(12, "Search"),
    waiting(13, "Build"),
    todo(14, "Later"),
  ]);
  const window = await cake.openWindow();
  await window.attends("Icons");
  expect(window.next()?.textContent).toContain("Decide about Icons");
  await window.press("Clear attention: Icons");
  expect(window.focusRequests()).toBe(1);
  await window.attends("Search");
  // The second click of a double-click: aimed at Icons, but Search is there now.
  fireEvent.click(window.ui.getByRole("button", { name: "Clear attention: Search" }));
  fireEvent.click(window.ui.getByRole("button", { name: "Open attention: Search" }));
  fireEvent.click(window.ui.getByRole("button", { name: "Later" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(window.focusRequests()).toBe(1);
  await window.press("Clear attention: Search");
  await window.attends("Build");
  expect((await cake.run(projectTodos.read(scope, id(13)))).needsAttention).toBe(true);
  await window.press("Clear attention: Build");
  // The recommendation takes the place, and is protected in the same way.
  await window.shows("Icons");
  fireEvent.click(window.ui.getByRole("button", { name: "Skip" }));
  await window.press("Skip");
  await window.shows("Search");
  expect(window.fixture.models.projects.find(scope)?.todoRecommendations.skips).toEqual({
    [id(11)]: 1,
  });
  expect(cake.submit).not.toHaveBeenCalled();
});

it("snoozes to the next one; the request returns behind the one that shows", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-01T12:00:00Z") });
  onTestFinished(() => void vi.useRealTimers());
  const cake = await backend([
    waiting(11, "Icons"),
    waiting(12, "Search"),
    waiting(13, "Build"),
    todo(14, "Later"),
  ]);
  const window = await cake.openWindow();
  const snooze = async (time: string) => {
    await window.press("Later");
    fireEvent.click(await screen.findByRole("menuitem", { name: time }));
  };
  await window.attends("Icons");
  await snooze("15 minutes");
  await window.attends("Search");
  expect(window.focusRequests()).toBe(1);
  expect(await cake.run(projectTodos.read(scope, id(11)))).toMatchObject({
    snoozedUntil: "2026-12-01T12:15:00.000Z",
    needsAttention: true,
  });
  // The picker of the to-do list, for any other time.
  await snooze("Custom");
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Custom" })).getByRole("button", {
      name: "Snooze",
    }),
  );
  await window.attends("Build");
  expect(window.focusRequests()).toBe(2);

  vi.setSystemTime(Date.parse("2026-12-01T12:15:00Z"));
  await act(() => cake.run(projectTodos.expireOverdue()));
  const count = await window.ui.findByRole("button", { name: "1 of 2 to-dos that need you" });
  expect(count.ariaExpanded).toBe("false");
  expect(window.next()?.textContent).toContain("Build");
  await window.press("Clear attention: Build");
  await window.attends("Decide about Icons");
  await snooze("1 day");

  // Then the recommendation, which has no Later. The to-do list still snoozes it.
  await window.shows("Build");
  expect(window.ui.queryByRole("button", { name: "Later" })).toBeNull();
  expect(window.fixture.models.projects.find(scope)?.todoRecommendations).toMatchObject({
    later: [],
    skips: {},
  });
});

it("reaches and uses every control of the line with the keyboard", async () => {
  const user = userEvent.setup();
  const cake = await backend([waiting(11, "Icons"), waiting(12, "Search"), todo(13, "Later")]);
  const window = await cake.openWindow();
  await window.attends("Icons");
  const names = [
    "Open attention: Icons",
    "1 of 2 to-dos that need you",
    "Later",
    "Clear attention: Icons",
  ];
  for (const name of names) {
    await user.tab();
    expect(document.activeElement).toBe(window.ui.getByRole("button", { name }));
  }
  await user.tab({ shift: true });
  await user.keyboard("{Enter}");
  expect((await screen.findByRole("menuitem", { name: "15 minutes" })).matches(":focus")).toBe(
    true,
  );
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(window.ui.getByRole("button", { name: "Later" }));
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: "15 minutes" });
  await user.keyboard("{ArrowDown}{Enter}");
  await window.attends("Search");
});

it("takes the order of the chat's agent, also while Needs attention hides it", async () => {
  const cake = await backend([
    todo(11, "Icons"),
    todo(12, "Search"),
    todo(13, "Decide", { needsAttention: true, attentionReason: "Choose a color" }),
  ]);
  const window = await cake.openWindow();
  const items = [{ id: id(12), reason: "You asked for it.", nextStep: "Try the new search." }];
  // It hears what the user sees: no recommendation yet.
  expect((await act(() => cake.run(recommend(scope, { items })))).shown).toBeNull();
  expect(window.pill()).toBeNull();
  await window.press("Clear attention: Decide");
  await window.shows("You asked for it. Try the new search.");
});

it("brings back what the user removes from the queue, in every window, until it ran", async () => {
  const cake = await backend([todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")]);
  const first = await cake.openWindow();
  const second = await cake.openWindow();
  const both = async (text: string) => {
    await first.shows(text);
    await second.shows(text);
  };
  const saved = () => first.fixture.models.projects.find(scope)?.todoRecommendations;
  const items = [{ id: id(12), reason: "You asked for it.", nextStep: "Try the new search." }];
  await act(() => cake.run(recommend(scope, { items })));
  const pick = "SearchYou asked for it. Try the new search.";
  await both(pick);

  await first.press("Suggested: Search");
  await both("Icons");
  // A window opened now, as after a restart, hears of the queue too.
  const third = await cake.openWindow();
  await third.shows("Icons");
  await second.press("Suggested: Icons");
  await both("Build");
  cake.clearQueue();
  await both(pick);
  await third.shows(pick);
  expect(saved()).toMatchObject({ later: [], skips: {} });

  // Skip puts it last, also after that.
  await first.press("Skip");
  await both("Icons");
  expect(saved()).toMatchObject({ later: [id(12)], skips: { [id(12)]: 1 } });

  await second.press("Suggested: Icons");
  await both("Build");
  await act(() => cake.runQueue());
  await waitFor(() => expect(saved()?.later).toEqual([id(12), id(11)]));
  await both("Build");
  expect(saved()?.skips).toEqual({ [id(12)]: 1 });

  // Closed while its message waited, so there is nothing to bring back.
  await first.press("Suggested: Build");
  await both("Search");
  await cake.change({ _tag: "SetState", id: id(13), expectedRevision: 0, state: "done" });
  cake.clearQueue();
  await both("Search");
});

it("opens one discussion, shows the next at once and leaves the draft alone", async () => {
  const cake = await backend([todo(11, "Icons"), todo(12, "Search")]);
  const window = await cake.openWindow();
  const { session, fixture } = window;
  const conversation = session.conversationSessionStore;
  const navigator = fixture.root.workspaceNavigatorStore;
  navigator.close();
  const draft = conversation.composerStore.draftStore;
  draft.setText("Keep this draft");
  draft.addPastedText("Keep this attachment");
  const attachments = draft.submissionAttachments;
  await window.shows("Icons");
  // The chat takes a moment to accept the message.
  const accepted = Promise.withResolvers<void>();
  cake.submit.mockImplementationOnce((input) =>
    Effect.promise(() => accepted.promise).pipe(Effect.andThen(cake.accept(input))),
  );
  const open = window.ui.getByRole("button", { name: "Suggested: Icons" });
  await waitFor(() => expect(open.ariaDisabled).not.toBe("true"));
  fireEvent.click(open);
  fireEvent.click(open);
  await window.shows("Search");
  await act(async () => accepted.resolve());
  await waitFor(() =>
    expect(conversation.chatStore.transcriptInteraction.resultReveal?.responseTurnId).toBe(
      cake.submit.mock.calls[0]?.[0].turnId,
    ),
  );
  await window.shows("Search");
  expect(cake.submit).toHaveBeenCalledOnce();
  expect(cake.submit.mock.calls[0]?.[0]).toMatchObject({
    delivery: "follow-up",
    internal: { _tag: "RecommendedTodo", todoId: id(11) },
  });
  expect(navigator.visible).toBe(false);
  expect(session.todos.focusedItems).toEqual([]);
  expect(session.todos.paneRequest).toBeUndefined();
  expect(draft.text).toBe("Keep this draft");
  expect(draft.submissionAttachments).toEqual(attachments);
  expect(attachments).toHaveLength(1);

  // A chat that can't take the message leaves the recommendation where it was.
  cake.submit.mockImplementationOnce(() => Effect.die("Chat is broken"));
  await window.press("Suggested: Search");
  await waitFor(() =>
    expect(fixture.root.toastStore.toasts.map(({ title }) => title)).toContain(
      "Could not open recommendation",
    ),
  );
  await window.shows("Search");
  expect(screen.queryByText(/^Close it\?/)).toBeNull();
});
