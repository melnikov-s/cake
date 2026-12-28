/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Effect, Layer, ManagedRuntime, PubSub, Stream } from "effect";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  emptyProjectTodos,
  type ProjectTodo,
  type ProjectTodoUserMutation,
} from "../../../src/contracts/projects/project-todos";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { answer, discuss, recommend } from "../../../src/domain/projects/projectTodoRecommendation";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import { observeCatalog } from "../../../src/domain/projects/projects";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { applyProjectCatalogUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import type {
  CakeSessionHandle,
  CakeSessionRuntimes,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import { workLayer } from "../helpers/workLayer";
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

/** Cake's real to-dos and recommendations, with nothing but the agents faked. */
async function backend(items: ProjectTodo[]) {
  const submit = vi.fn<Submit>((input) => Effect.succeed(input.turnId));
  let live: LiveSessions = [];
  const liveChanges = Effect.runSync(PubSub.unbounded<void>());
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      projectTodoLayer({ initialTodos: { ...emptyProjectTodos(), items } }),
      fakeManagedWorktrees({ records: () => Effect.succeed([]) }),
      workLayer({
        // SAFETY: opening a recommendation only sends one message through the handle.
        acquireSession: () =>
          Effect.succeed({ profile: "CakeChatSession", submit } as unknown as CakeSessionHandle),
        liveSessions: () => Effect.sync(() => live),
        liveSessionChanges: () =>
          Stream.concat(Stream.succeed(undefined), Stream.fromPubSub(liveChanges)),
      }),
    ),
  );
  onTestFinished(() => runtime.dispose());

  /** One window, in its own part of the document. */
  const openWindow = async () => {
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
    const pill = () => ui.queryByRole("group", { name: /^(Recommendation|Close this to-do\?)/ });
    return {
      session,
      fixture,
      ui,
      pill,
      /** The to-do it recommends or asks about, once it is this one. */
      shows: (title: string) =>
        waitFor(() => expect(pill()?.textContent ?? "").toContain(title), { timeout: 3000 }),
      showsNothing: () => waitFor(() => expect(pill()).toBeNull()),
      press: async (name: string) => {
        const button = () => ui.getByRole("button", { name });
        await waitFor(() => expect(button().matches(":disabled")).toBe(false));
        fireEvent.click(button());
      },
    };
  };
  return {
    submit,
    openWindow,
    run: runtime.runPromise,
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

it("always recommends one, goes on with X, and shows the same in every window", async () => {
  const cake = await backend([todo(11, "Icons"), todo(12, "Search"), todo(13, "Build")]);
  const first = await cake.openWindow();
  const second = await cake.openWindow();
  const both = async (title: string) => {
    await first.shows(title);
    await second.shows(title);
  };
  await both("Icons");
  expect(first.pill()?.textContent).toContain("Open since Nov 1, 2026.");
  expect(first.ui.getByRole("img", { name: "3 open to-dos left" })).toBeTruthy();
  await first.press("Skip for now");
  await both("Search");
  await second.press("Skip for now");
  await both("Build");
  await first.press("Skip for now");
  // Each was skipped once, so they come around again. A second X asks whether to close it.
  await both("Icons");
  await second.press("Skip for now");
  await waitFor(() => expect(first.ui.getByRole("button", { name: "Keep" })).toBeTruthy());
  await both("Close this to-do?Icons");
  expect(first.ui.queryByRole("button", { name: "Skip for now" })).toBeNull();
  await first.press("Keep");
  await both("Search");
  await first.press("Skip for now");
  await both("Close this to-do?Search");
  await second.press("Close");
  await both("Build");
  expect(first.ui.getByRole("img", { name: "2 open to-dos left" })).toBeTruthy();
  // Kept, so it takes two skips again.
  await first.press("Skip for now");
  await both("Close this to-do?Build");
  await first.press("Close");
  await both("Icons");
  await first.press("Skip for now");
  await waitFor(() => expect(first.ui.getByRole("button", { name: "Skip for now" })).toBeTruthy());
  await both("Recommended nextIcons");
  expect(cake.submit).not.toHaveBeenCalled();
});

it("replaces it at once when it closes, is snoozed, needs attention or starts running", async () => {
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
});

it("stays below Needs attention, and takes the order of the chat's agent", async () => {
  const cake = await backend([
    todo(11, "Icons"),
    todo(12, "Search"),
    todo(13, "Decide", { needsAttention: true, attentionReason: "Choose a color" }),
  ]);
  const window = await cake.openWindow();
  await window.shows("Icons");
  const attention = window.ui.getByRole("button", { name: "Open attention: Decide" });
  expect(
    attention.compareDocumentPosition(window.pill()!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await act(() =>
    cake.run(
      recommend(scope, {
        items: [{ id: id(12), reason: "You asked for it.", nextStep: "Try the new search." }],
      }),
    ),
  );
  await window.shows("You asked for it. Try the new search.");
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
    Effect.promise(() => accepted.promise).pipe(Effect.as(input.turnId)),
  );
  const open = window.ui.getByRole("button", { name: "Recommended next: Icons" });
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
  await window.press("Recommended next: Search");
  await waitFor(() =>
    expect(fixture.root.toastStore.toasts.map(({ title }) => title)).toContain(
      "Could not open recommendation",
    ),
  );
  await window.shows("Search");
  expect(screen.queryByText("Close this to-do?")).toBeNull();
});
