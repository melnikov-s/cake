/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const chat = `project-chat:${"a".repeat(64)}`;
const item: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000011",
  title: "Verify build",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
};
const pick = { id: item.id, reason: "Release blocker" };
const label = `Recommended next: ${item.title}`;

it("dismisses without sending, honors attention and stale picks, and keeps the draft during one chat handoff", async () => {
  const receipt = Promise.withResolvers<{ turnId: string; todoRevision: number }>();
  const discussRecommendation = vi.fn(() => receipt.promise);
  const project = (reason: string, needsAttention = false, revision = item.revision) => ({
    ...projectRecord({ path: "/project" }),
    todoRecommendation: { ...pick, reason },
    todos: {
      ...emptyProjectTodos(),
      items: [
        {
          ...item,
          revision,
          ...(needsAttention && { needsAttention: true, attentionReason: "Decide first" }),
        },
      ],
    },
  });
  using fixture = createRendererStoreFixture({
    projects: [project(pick.reason)],
    client: { projectTodos: { discussRecommendation } },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chat, title: "Project Chat", projectPath: "/project" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chat);
  const navigator = fixture.root.workspaceNavigatorStore;
  navigator.close();
  const conversation = session.conversationSessionStore;
  const draft = conversation.composerStore.draftStore;
  draft.setText("Keep this draft");
  draft.addPastedText("Keep this attachment");
  const attachments = draft.submissionAttachments;
  using view = unmountOnDispose(
    render(
      <StoreProvider store={fixture.root}>
        <CakeChatComposerHeader session={session} />
      </StoreProvider>,
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Dismiss recommendation" }));
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  await act(async () =>
    applySnapshot(fixture.models.projects, { projects: [project(pick.reason)] }),
  );
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  const reason = "Updated release priority";
  await act(async () => applySnapshot(fixture.models.projects, { projects: [project(reason)] }));
  await session.openRecommendedTodo(pick); // stale handler for the same task, different pick
  expect(discussRecommendation).not.toHaveBeenCalled();

  await act(async () =>
    applySnapshot(fixture.models.projects, { projects: [project(reason, true)] }),
  );
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  expect(screen.getByRole("button", { name: /^Needs attention ·/ })).toBeDefined();
  await session.openRecommendedTodo({ ...pick, reason });
  expect(discussRecommendation).not.toHaveBeenCalled();

  await act(async () => applySnapshot(fixture.models.projects, { projects: [project(reason)] }));
  fireEvent.click(screen.getByRole("button", { name: label }));
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(discussRecommendation).toHaveBeenCalledExactlyOnceWith(
    { scope: "/project", expected: { ...pick, reason } },
    expect.anything(),
  );
  // Admission saw an update the window hasn't projected yet. Repeat still reveals the same turn.
  await act(async () => receipt.resolve({ turnId: "discussion", todoRevision: item.revision + 1 }));
  fireEvent.click(screen.getByRole("button", { name: label }));
  await act(async () =>
    applySnapshot(fixture.models.projects, {
      projects: [project(reason, false, item.revision + 2)],
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(discussRecommendation).toHaveBeenCalledTimes(1); // still waiting for the same task's reply
  expect(conversation.chatStore.transcriptInteraction.resultReveal?.responseTurnId).toBe(
    "discussion",
  );
  expect(navigator.visible).toBe(false);
  expect(session.todos.focusedItems).toEqual([]);
  expect(session.todos.paneRequest).toBeUndefined();
  expect(draft.text).toBe("Keep this draft");
  expect(draft.submissionAttachments).toEqual(attachments);
  expect(attachments).toHaveLength(1);
});
