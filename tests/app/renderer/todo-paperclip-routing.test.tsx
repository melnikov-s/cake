/** @vitest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { Attachment } from "../../../src/contracts/conversations/session-contract";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { ProjectTodosPanel } from "../../../src/renderer/components/project-todos-panel";
import { WorkspaceNavigatorContent } from "../../../src/renderer/components/workspace-navigator-content";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const ownerId = `project-chat:${"a".repeat(64)}`;
const otherId = `project-chat:${"b".repeat(64)}`;
const item: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Investigate startup",
  description: "Compare warm and cold launches",
  state: "open",
  status: "",
  revision: 0,
  associations: [{ kind: "session", sessionId: "related", title: "Notes from another project" }],
};
const note = (name: string): Attachment => ({ kind: "text", name, text: `${name} content` });
const editorContext: Attachment = {
  kind: "source",
  name: "Selected source",
  location: { path: "/owner/startup.ts", range: { start: { line: 1 }, end: { line: 2 } } },
};
const quotedTodo = {
  replyTodo: { sessionId: ownerId, id: item.id },
  kind: "text",
  name: `To-do · ${item.title}`,
  text: expect.stringContaining("Project Chat (/owner)"),
};

function setup({ registerOwner = true } = {}) {
  const prompt = vi.fn();
  const f = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/owner" }),
        todos: { ...emptyProjectTodos(), items: [item] },
      },
      projectRecord({ path: "/other" }),
    ],
    sessions: [
      sessionSummary({ sessionId: "root", projectPath: "/owner" }),
      sessionSummary({
        sessionId: "child",
        projectPath: "/owner",
        familyParentSessionId: "root",
      }),
      sessionSummary({ sessionId: "related", projectPath: "/other" }),
    ],
    client: { sessionChats: { prompt } },
  });
  applySnapshot(f.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      ...(registerOwner
        ? [{ sessionId: ownerId, title: "Project Chat", projectPath: "/owner" }]
        : []),
      { sessionId: otherId, title: "Project Chat", projectPath: "/other" },
    ],
  });
  return { ...f, prompt };
}

const attach = () => screen.getByRole("button", { name: `Attach to-do as context: ${item.title}` });

it.each(["project session", "child session", "side chat", "subagent", "another project"] as const)(
  "stages the to-do only in its owning Project Chat from %s",
  async (surface) => {
    using f = setup();
    const { root } = f;
    const collection = root.cakeChatCollectionStore;
    const home = collection.registry.load(ownerId);
    const destination = home.conversationSessionStore.composerStore.draftStore;
    destination.setText("Project Chat draft");
    destination.appendAttachments([note("Project Chat note")]);
    const sourceSession =
      surface === "side chat"
        ? home
        : surface === "another project"
          ? collection.registry.load(otherId)
          : root.sessionRegistry.load(surface === "project session" ? "root" : "child", "/owner");
    if (surface === "side chat" || surface === "another project") {
      root.navigationStore.selectCakeChat(sourceSession.sessionId);
    } else {
      root.navigationStore.selectProjectSession(sourceSession.sessionId);
    }
    if (surface === "project session") home.showPresentation("browser");
    const source = sourceSession.conversationSessionStore;
    const sourceDraft = source.composerStore.draftStore;
    if (sourceDraft !== destination) {
      sourceDraft.setText("Source draft");
      sourceDraft.appendAttachments([note("Source note")]);
      sourceDraft.setEditorContextAttachment(editorContext);
    }
    // Use a real secondary composer, but seed the public target without launching a worker.
    const isSecondary = surface === "side chat" || surface === "subagent";
    const secondary = isSecondary
      ? root.sessionRegistry.load("secondary", "/owner").conversationSessionStore.chatStore
      : undefined;
    if (secondary) {
      secondary.setDraft("Secondary draft");
      secondary.addReplyContext("Secondary note", "A prior reply");
      source.sideChatStore.open({
        key: "test-secondary",
        title: "Secondary conversation",
        chatStore: secondary,
        owned: () => true,
        navigationTarget:
          surface === "side chat"
            ? { kind: "side-chat", sessionId: "side", parentSessionId: ownerId, threadId: "thread" }
            : { kind: "subagent", sessionId: sourceSession.sessionId, handleId: "worker" },
      });
    }
    root.workspaceNavigatorStore.show("todos");
    using view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          {surface === "another project" ? (
            // The live accessory is normally scoped to the current project. Invoke the actual
            // owning row from a separately bound list to exercise the cross-project guard.
            <ProjectTodosPanel store={home.todos} />
          ) : (
            <WorkspaceNavigatorContent />
          )}
        </StoreProvider>,
      ),
    );
    await userEvent.setup().click(attach());

    await waitFor(() =>
      expect(destination.attachments).toEqual([note("Project Chat note"), quotedTodo]),
    );
    expect(root.appShellStore.activeConversation).toEqual({
      kind: "cake-chat",
      sessionId: ownerId,
    });
    expect(home.presentationMode).toBe("normal");
    expect(home.conversationSessionStore.sideChatStore.target).toBeUndefined();
    expect(destination.text).toBe("Project Chat draft");
    expect(home.todos.focusedItems).toEqual([]);
    if (sourceDraft !== destination) {
      expect(sourceDraft.text).toBe("Source draft");
      expect(sourceDraft.attachments).toEqual([note("Source note")]);
      expect(sourceDraft.editorContextAttachment).toEqual(editorContext);
    }
    if (secondary) {
      expect(secondary.draft).toBe("Secondary draft");
      expect(secondary.attachments).toEqual([
        { kind: "text", name: "Secondary note", text: "A prior reply" },
      ]);
    }
    expect(f.prompt).not.toHaveBeenCalled();
  },
);

it("routes project replies from Global Cake Chat to the owning draft", async () => {
  using f = setup();
  const { root } = f;
  const collection = root.cakeChatCollectionStore;
  const global = collection.registry.load(CAKE_CHAT_SESSION_ID);
  const home = collection.registry.load(ownerId);
  root.navigationStore.selectCakeChat(global.sessionId);
  const draft = global.conversationSessionStore.composerStore.draftStore;
  const projectDraft = home.conversationSessionStore.composerStore.draftStore;
  draft.setText("Global draft");
  draft.appendAttachments([note("Global note")]);
  projectDraft.setText("Project Chat draft");
  root.workspaceNavigatorStore.show("todos");

  using view = unmountOnDispose(
    render(
      <StoreProvider store={root}>
        <WorkspaceNavigatorContent />
      </StoreProvider>,
    ),
  );
  await userEvent.setup().click(attach());
  await waitFor(() => expect(projectDraft.attachments).toEqual([quotedTodo]));
  expect(draft.text).toBe("Global draft");
  expect(draft.attachments).toEqual([note("Global note")]);
  expect(projectDraft.text).toBe("Project Chat draft");
  expect(root.appShellStore.activeConversation?.sessionId).toBe(ownerId);
  expect(f.prompt).not.toHaveBeenCalled();
});

it("reports a missing owning Project Chat rather than attaching to an unrelated draft", async () => {
  using f = setup({ registerOwner: false });
  const { root } = f;
  const global = root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  root.navigationStore.selectCakeChat(global.sessionId);
  // The project row is reachable from the aggregate list while a Global side chat is active.
  const secondary = global.messageCommentsStore.draftChatStore;
  global.conversationSessionStore.sideChatStore.open({
    key: "side",
    title: "Side chat",
    chatStore: secondary,
    owned: () => true,
  });
  root.workspaceNavigatorStore.show("todos");
  using view = unmountOnDispose(
    render(
      <StoreProvider store={root}>
        <WorkspaceNavigatorContent />
      </StoreProvider>,
    ),
  );
  await userEvent.setup().click(attach());
  await waitFor(() =>
    expect(root.toastStore.toasts).toContainEqual(
      expect.objectContaining({
        title: "Could not attach to-do",
        message: expect.stringContaining("could not find the Project Chat"),
      }),
    ),
  );
  expect(root.appShellStore.activeConversation?.sessionId).toBe(CAKE_CHAT_SESSION_ID);
  expect(global.conversationSessionStore.chatStore.attachments).toEqual([]);
  expect(secondary.attachments).toEqual([]);
  expect(f.prompt).not.toHaveBeenCalled();
});
