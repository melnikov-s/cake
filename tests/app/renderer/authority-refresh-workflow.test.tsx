/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { observer } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { WorktreePill } from "../../../src/renderer/components/worktree-pill";
import { fixtureTimestamp, projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => (resolve = complete));
  return { promise, resolve };
}

const projectPath = "/project";
const record: WorktreeRecord = {
  projectPath,
  worktreePath: "/worktrees/planned-work",
  branch: "agent/planned-work",
  baseBranch: "main",
  state: "active",
  createdAt: fixtureTimestamp,
};
type LandingSnapshot = Awaited<ReturnType<Client["managedWorktrees"]["landing"]>>;

async function renderRelocatedAuthorityWorkflow(landing: Client["managedWorktrees"]["landing"]) {
  const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: projectPath, name: "Project" })],
    client: {
      projectSessions: { start },
      managedWorktrees: { create: async () => record, landing },
      workspaces: {
        loadStagedSlashCommands: async () => [],
        generateSessionTitle: async () => undefined,
      },
    },
  });
  const { root } = fixture;
  const { pendingSessions } = root.sessionRegistry;
  const session = pendingSessions.prepareStaged(projectPath, "unsent");
  root.navigationStore.selectProjectSession("unsent");
  root.projectWorkbenchStore.showLoadedSession("unsent");
  const Surface = observer(function Surface() {
    const chat = session.conversationSessionStore.chatStore;
    return (
      <Chat
        store={chat}
        embedded
        composerFocusEnabled={false}
        composerHeader={
          <WorktreePill
            creation={root.projectSessionCreationStore.worktrees}
            actions={session.worktreeStore}
            sessionId="unsent"
            projectPath={projectPath}
            record={root.sessionCatalogStore.managedWorktree(session.workspacePath)}
            configuring={pendingSessions.isTemporary("unsent")}
            onConfigured={() =>
              session.conversationSessionStore.composerStore.draftStore.requestFocus()
            }
          />
        }
      />
    );
  });
  const view = render(<Surface />);
  return {
    user: userEvent.setup(),
    start,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

afterEach(cleanup);

// The first send is the real directory-switch action missing from the old standalone
// WorktreeStore test. Existing creation/operation workflows cover its ordinary
// success path; this journey adds only the late status response across relocation.
// It proves renderer service coordination, not native focus or Git integration.
describe("Authority refresh workflow", () => {
  it("keeps the new checkout's controls ready when the old project status arrives late", async () => {
    const oldStatus = deferred<LandingSnapshot>();
    const oldRequested = deferred<void>();
    const landing: Client["managedWorktrees"]["landing"] = async ({ workspacePath }) => {
      if (workspacePath === projectPath) {
        oldRequested.resolve();
        return oldStatus.promise;
      }
      expect(workspacePath).toBe(record.worktreePath);
      return {
        status: {
          record,
          targetBranch: "main",
          aheadCount: 1,
          behindCount: 0,
          dirtyCount: 0,
          merged: false,
          targetDirty: false,
          targetOnBranch: true,
          merging: false,
          rebasing: false,
          squashMessageReady: false,
        },
      };
    };
    using fixture = await renderRelocatedAuthorityWorkflow(landing);
    await oldRequested.promise;

    await fixture.user.click(screen.getByRole("button", { name: "New worktree" }));
    await fixture.user.type(screen.getByRole("combobox"), "Implement planned work");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    const merge = () => screen.getByRole("button", { name: "Merge" });
    await waitFor(() => expect(merge()).toHaveProperty("disabled", false));
    expect(screen.getByText("planned-work")).toBeDefined();
    expect(fixture.start).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "unsent",
        workingDirectory: record.worktreePath,
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // The Project root is not a Managed Worktree. Its late empty snapshot must
    // not clear the new checkout's ready status and disable its merge controls.
    await act(async () => oldStatus.resolve({}));
    expect(merge()).toHaveProperty("disabled", false);
    expect(screen.getByText("planned-work")).toBeDefined();
  });
});
