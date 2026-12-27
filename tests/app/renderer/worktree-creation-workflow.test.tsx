/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { observer } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { WorktreePill } from "../../../src/renderer/components/worktree-pill";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

function record(name: string): WorktreeRecord {
  return {
    projectPath: "/project",
    worktreePath: `/.project-worktrees/${name}`,
    branch: `agent/${name}`,
    baseBranch: "main",
    state: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => (resolve = complete));
  return { promise, resolve };
}

async function renderCreation(
  create: Client["managedWorktrees"]["create"],
  names = ["Planned Work"],
) {
  const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
    TurnId.make("10000000-0000-4000-8000-000000000001"),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    client: {
      projectSessions: { start },
      managedWorktrees: {
        create,
        landing: async ({ workspacePath }) =>
          workspacePath === "/project"
            ? {}
            : {
                status: {
                  record: record(workspacePath.split("/").at(-1)!),
                  targetBranch: "main",
                  aheadCount: 0,
                  behindCount: 0,
                  dirtyCount: 0,
                  merged: false,
                  targetDirty: false,
                  targetOnBranch: true,
                  merging: false,
                  rebasing: false,
                  squashMessageReady: false,
                },
              },
      },
      workspaces: {
        loadStagedSlashCommands: async () => [],
        generateSessionTitle: async () => undefined,
      },
    },
  });
  const { pendingSessions } = fixture.root.sessionRegistry;
  for (const [index, name] of names.entries()) {
    pendingSessions.prepareStaged("/project", `unsent-${index}`);
    pendingSessions.conversation(`unsent-${index}`)!.setName(name);
  }
  fixture.root.navigationStore.selectProjectSession("unsent-0");
  fixture.root.projectWorkbenchStore.showLoadedSession("unsent-0");
  const Surface = observer(function Surface() {
    return (
      <>
        {names.map((name, index) => {
          const id = `unsent-${index}`;
          const session = fixture.root.sessionRegistry.findSession(id);
          if (!session) throw new Error("Missing unsent session");
          const chat = session.conversationSessionStore.chatStore;
          const error = fixture.root.projectWorkbenchStore.contextError(id);
          return (
            <section key={id} aria-label={name}>
              <Chat
                store={chat}
                embedded
                composerFocusEnabled={false}
                error={error}
                composerHeader={
                  <WorktreePill
                    creation={fixture.root.projectSessionCreationStore.worktrees}
                    actions={session.worktreeStore}
                    sessionId={id}
                    projectPath="/project"
                    record={fixture.root.sessionCatalogStore.managedWorktree(session.workspacePath)}
                    configuring={pendingSessions.isTemporary(id)}
                    onConfigured={() =>
                      session.conversationSessionStore.composerStore.draftStore.requestFocus()
                    }
                  />
                }
              />
            </section>
          );
        })}
      </>
    );
  });
  const view = render(<Surface />);
  return {
    user: userEvent.setup(),
    start,
    /** Opens the session, asks for a new worktree and sends its first message. */
    async send(name = "Planned Work") {
      const id = `unsent-${names.indexOf(name)}`;
      act(() => {
        fixture.root.navigationStore.selectProjectSession(id);
        fixture.root.projectWorkbenchStore.showLoadedSession(id);
      });
      await this.user.click(session(name).getByRole("button", { name: "New worktree" }));
      await this.user.type(session(name).getByRole("combobox"), `Implement ${name}`);
      await this.user.click(session(name).getByRole("button", { name: "Send" }));
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

function session(name = "Planned Work") {
  return within(screen.getByRole("region", { name }));
}
const configuring = (name?: string) =>
  session(name).queryByRole("button", { name: "New worktree" }) !== null;
afterEach(cleanup);

describe("Worktree creation workflow", () => {
  it("names a new checkout from the session and starts the session in that directory", async () => {
    const create = vi.fn<Client["managedWorktrees"]["create"]>(async () => record("planned-work"));
    using fixture = await renderCreation(create);
    await fixture.send();
    await waitFor(() => expect(fixture.start).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({
      operationId: expect.any(String),
      path: "/project",
      baseWorktreePath: undefined,
      worktreeName: "planned-work",
      firstUserMessage: "Implement Planned Work",
      backgroundSetup: true,
    });
    expect(fixture.start).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "unsent-0",
        text: "Implement Planned Work",
        workingDirectory: "/.project-worktrees/planned-work",
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await waitFor(() => expect(configuring()).toBe(false));
    expect(session().getByText("planned-work")).toBeDefined();
  });

  it("retains the message and new-checkout choice after failure so the user can retry", async () => {
    const create = vi
      .fn<Client["managedWorktrees"]["create"]>()
      .mockRejectedValueOnce(new Error("Checkout setup failed"))
      .mockResolvedValueOnce(record("planned-work"));
    using fixture = await renderCreation(create);
    await fixture.send();
    expect(await screen.findByText("Checkout setup failed")).toBeDefined();
    expect(fixture.start).not.toHaveBeenCalled();
    expect(
      session().getByRole("button", { name: "New worktree" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(session().getByRole("combobox")).toHaveProperty("value", "Implement Planned Work");
    await fixture.user.click(session().getByRole("button", { name: "Send" }));
    await waitFor(() => expect(fixture.start).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(configuring()).toBe(false));
  });

  it("prepares separate checkouts concurrently without starting either session before its checkout is ready", async () => {
    const first = deferred<WorktreeRecord>();
    const second = deferred<WorktreeRecord>();
    const create = vi
      .fn<Client["managedWorktrees"]["create"]>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    using fixture = await renderCreation(create, ["First", "Second"]);
    for (const name of ["First", "Second"]) {
      await fixture.send(name);
      await session(name).findByText("Creating worktree and running setup commands");
    }
    expect(create).toHaveBeenCalledTimes(2);
    expect(fixture.start).not.toHaveBeenCalled();
    await act(async () => second.resolve(record("second")));
    await waitFor(() => expect(fixture.start).toHaveBeenCalledTimes(1));
    expect(
      session("First").getByText("Creating worktree and running setup commands"),
    ).toBeDefined();
    expect(fixture.start).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "unsent-1",
        workingDirectory: "/.project-worktrees/second",
      }),
      expect.any(Object),
    );
    await act(async () => first.resolve(record("first")));
    await waitFor(() => expect(fixture.start).toHaveBeenCalledTimes(2));
  });
});
