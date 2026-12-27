/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderTranscriptContent as render } from "./render-transcript-content";
import userEvent from "@testing-library/user-event";
import { observer, StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { ConversationNavigator } from "../../../src/renderer/components/conversation-navigator";
import { WorktreePill } from "../../../src/renderer/components/worktree-pill";
import { fixtureTimestamp, projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

const projectPath = "/project";
const sessionId = "10000000-0000-4000-8000-000000000001";
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function renderNewSession(client: TestClientOverrides) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: projectPath, name: "Project" })],
    client: {
      ...client,
      workspaces: { loadStagedSlashCommands: async () => [], ...client.workspaces },
      managedWorktrees: { landing: async () => ({}), ...client.managedWorktrees },
    },
  });
  const { root } = fixture;
  const session = root.sessionRegistry.pendingSessions.prepareStaged(projectPath, sessionId);
  root.sessionLayoutStore.ensureSession(sessionId);
  root.navigationStore.selectProjectSession(sessionId);
  root.projectWorkbenchStore.showLoadedSession(sessionId);
  root.sidebarStore.sessionListStore.setArchiveExpanded(projectPath, true);
  const { chatStore, composerStore } = session.conversationSessionStore;
  chatStore.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
  const Surface = observer(function Surface() {
    return (
      <>
        <aside>
          <ConversationNavigator projectPath={projectPath} />
        </aside>
        <Chat
          store={chatStore}
          compact
          embedded
          composerFocusEnabled={false}
          composerHeader={
            <WorktreePill
              creation={root.projectSessionCreationStore.worktrees}
              actions={session.worktreeStore}
              sessionId={sessionId}
              projectPath={projectPath}
              record={root.sessionCatalogStore.managedWorktree(session.workspacePath)}
              configuring={root.sessionRegistry.pendingSessions.isTemporary(sessionId)}
              onConfigured={() => composerStore.draftStore.requestFocus()}
            />
          }
        />
      </>
    );
  });
  const view = render(
    <StoreProvider store={root}>
      <Surface />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    publishTitle(title: string) {
      // This is the live-title authority delivery used by the renderer Model observer.
      act(() => {
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          { _tag: "Event", revision: 1, event: { _tag: "TitleChanged", sessionId, title } },
        );
        root.sessionRegistry.pendingSessions.applyLiveTitle(sessionId, title);
      });
    },
    publishCatalog(title: string) {
      act(() =>
        applySessionCatalogGroupUpdate(
          fixture.models.sessionCatalog,
          { projectPath, resolved: false },
          {
            _tag: "Snapshot",
            revision: 1,
            sessions: [
              sessionSummary({
                sessionId,
                projectPath,
                title,
                messageCount: 1,
                modifiedAt: fixtureTimestamp,
              }),
            ],
          },
        ),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
function sidebar() {
  return within(screen.getByRole("complementary"));
}
function input() {
  return screen.getByRole("combobox", { name: "Message" });
}
beforeEach(() => vi.stubGlobal("PointerEvent", MouseEvent));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Naming a new session", () => {
  it("keeps a name entered before the first message", async () => {
    const generate = vi.fn<Client["workspaces"]["generateSessionTitle"]>(
      async () => "Unwanted title",
    );
    const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000002"),
    );
    using fixture = await renderNewSession({
      projectSessions: { start },
      workspaces: { generateSessionTitle: generate },
    });
    await fixture.user.type(input(), "/name My explicit name{Enter}");
    await waitFor(() => expect(input()).toHaveProperty("value", ""));
    await fixture.user.type(input(), "Investigate naming");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ name: "My explicit name", text: "Investigate naming" }),
        expect.anything(),
      ),
    );
    expect(sidebar().getByText("My explicit name")).toBeDefined();
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "delivers a title after startup succeeds (catalog registered: %s)",
    async (cataloged) => {
      const generated = deferred<string>();
      const generate = vi.fn<Client["workspaces"]["generateSessionTitle"]>(() => generated.promise);
      const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
        TurnId.make("10000000-0000-4000-8000-000000000002"),
      );
      const rename = vi.fn<Client["projectSessions"]["rename"]>(async ({ name }) => {
        await fixture.publishTitle(name);
      });
      using fixture = await renderNewSession({
        projectSessions: { start, rename },
        workspaces: { generateSessionTitle: generate },
      });
      await fixture.user.type(input(), "Investigate naming");
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ automaticTitle: false }),
        expect.anything(),
      );
      if (cataloged) await fixture.publishCatalog("Investigate naming");
      expect(sidebar().getByText("Investigate naming")).toBeDefined();
      await act(async () => generated.resolve("Generated title"));
      expect(await sidebar().findByText("Generated title")).toBeDefined();
      expect(generate).toHaveBeenCalledOnce();
      expect(rename).toHaveBeenCalledWith(
        { sessionId, name: "Generated title", onlyIfUnnamed: true },
        expect.anything(),
      );
    },
  );

  it("starts naming alongside checkout preparation and shows the result before session startup", async () => {
    const checkout = deferred<WorktreeRecord>();
    const generated = deferred<string>();
    const generate = vi.fn<Client["workspaces"]["generateSessionTitle"]>(() => generated.promise);
    const create = vi.fn<Client["managedWorktrees"]["create"]>(() => checkout.promise);
    const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000002"),
    );
    const rename = vi.fn<Client["projectSessions"]["rename"]>(async ({ name }) =>
      fixture.publishTitle(name),
    );
    using fixture = await renderNewSession({
      projectSessions: { start, rename },
      managedWorktrees: { create },
      workspaces: { generateSessionTitle: generate },
    });
    await fixture.user.click(screen.getByRole("button", { name: "New worktree" }));
    await fixture.user.type(input(), "Investigate naming");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(generate).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    await act(async () => generated.resolve("Generated title"));
    expect(sidebar().getByText("Generated title")).toBeDefined();
    expect(rename).not.toHaveBeenCalled();
    await act(async () =>
      checkout.resolve({
        projectPath,
        worktreePath: "/worktrees/naming",
        branch: "agent/naming",
        baseBranch: "main",
        state: "active",
        createdAt: fixtureTimestamp,
      }),
    );
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    await waitFor(() => expect(rename).toHaveBeenCalledOnce());
    expect(sidebar().getByText("Generated title")).toBeDefined();
  });

  it.each([false, true])(
    "preserves a manual rename while naming runs (startup accepted: %s)",
    async (accepted) => {
      const pending = deferred<Awaited<ReturnType<Client["projectSessions"]["start"]>>>();
      const generated = deferred<string>();
      let committedName: string | undefined;
      const start = vi.fn<Client["projectSessions"]["start"]>(() => pending.promise);
      const rename = vi.fn<Client["projectSessions"]["rename"]>(async ({ name, onlyIfUnnamed }) => {
        if (onlyIfUnnamed && committedName) return;
        committedName = name;
        await fixture.publishTitle(name);
      });
      using fixture = await renderNewSession({
        projectSessions: { start, rename },
        workspaces: { generateSessionTitle: () => generated.promise },
        electron: { showSessionContextMenu: async () => ({ action: "rename" }) },
      });
      await fixture.user.type(input(), "Investigate naming");
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
      if (accepted)
        await act(async () => pending.resolve(TurnId.make("10000000-0000-4000-8000-000000000002")));
      await fixture.user.pointer({
        target: sidebar().getByText("Investigate naming"),
        keys: "[MouseRight]",
      });
      const name = await screen.findByRole("textbox", { name: "Session name" });
      await fixture.user.clear(name);
      await fixture.user.type(name, "My explicit name{Enter}");
      expect(sidebar().getByText("My explicit name")).toBeDefined();
      await act(async () => generated.resolve("Unwanted title"));
      if (!accepted)
        await act(async () => pending.resolve(TurnId.make("10000000-0000-4000-8000-000000000002")));
      await waitFor(() => expect(committedName).toBe("My explicit name"));
      await waitFor(() =>
        expect(rename).toHaveBeenCalledWith(
          { sessionId, name: "Unwanted title", onlyIfUnnamed: true },
          expect.anything(),
        ),
      );
      expect(sidebar().getByText("My explicit name")).toBeDefined();
    },
  );

  it("starts the conversation even when naming fails", async () => {
    const generated = deferred<string>();
    const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000002"),
    );
    const rename = vi.fn<Client["projectSessions"]["rename"]>();
    using fixture = await renderNewSession({
      projectSessions: { start, rename },
      workspaces: { generateSessionTitle: () => generated.promise },
    });
    await fixture.user.type(input(), "Investigate naming");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    await act(async () => generated.reject(new Error("Naming exhausted its retry")));
    expect(sidebar().getByText("Investigate naming")).toBeDefined();
    expect(rename).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
