/** @vitest-environment jsdom */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { fakeSavedDrafts } from "./fakes/saved-drafts";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { identityProjectPath, renderSessionIdentity } from "./session-identity-workflow-fixture";

const record: WorktreeRecord = {
  projectPath: identityProjectPath,
  worktreePath: "/worktrees/new-checkout",
  branch: "agent/new-checkout",
  baseBranch: "main",
  state: "active",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const reads = ["changes", "landing"] as const;
type InspectChanges = Client["managedWorktrees"]["inspectChanges"];
type Landing = Client["managedWorktrees"]["landing"];

/** Everything Cake does in the new checkout, in the order it asks for it. */
function recordedClient() {
  const order: string[] = [];
  const note = (step: string, path: string) => {
    if (path === record.worktreePath) order.push(step);
  };
  const inspectChanges = vi.fn<InspectChanges>(async ({ workspacePath }) => {
    note("changes", workspacePath);
    throw new Error("Not a repository");
  });
  const landing = vi.fn<Landing>(async ({ workspacePath }) => {
    note("landing", workspacePath);
    return {};
  });
  return { order, note, inspectChanges, landing, create: async () => record };
}

/** A start that stays open until the test settles it. */
function pendingStart(note: (step: string, path: string) => void) {
  const { promise, resolve, reject } = Promise.withResolvers<TurnId>();
  const start = vi.fn<Client["projectSessions"]["start"]>(async (input) => {
    note("start", input.workingDirectory);
    try {
      return await promise;
    } finally {
      note("settled", input.workingDirectory);
    }
  });
  return {
    start,
    succeed: () => resolve(TurnId.make("10000000-0000-4000-8000-000000000001")),
    fail: () => reject(new Error("The agent did not start")),
  };
}

async function sendInNewWorktree() {
  const { order, note, ...managedWorktrees } = recordedClient();
  const pending = pendingStart(note);
  const fixture = renderSessionIdentity({
    client: { managedWorktrees, projectSessions: { start: pending.start } },
  });
  await fixture.user.click(screen.getByRole("button", { name: "New worktree" }));
  await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Prepare");
  return {
    ...pending,
    order,
    async send() {
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(pending.start).toHaveBeenCalledOnce());
    },
    [Symbol.dispose]: () => fixture[Symbol.dispose](),
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Git checks of a new worktree", () => {
  it("wait for the session to start, then run without being asked", async () => {
    using f = await sendInNewWorktree();
    await f.send();
    expect(f.order).toEqual(["start"]);
    await act(async () => f.succeed());
    await waitFor(() => expect(f.order).toEqual(expect.arrayContaining([...reads])));
    expect(f.order.slice(0, 2)).toEqual(["start", "settled"]);
  });

  it("run when the session fails to start", async () => {
    using f = await sendInNewWorktree();
    await f.send();
    expect(f.order).toEqual(["start"]);
    await act(async () => f.fail());
    await waitFor(() => expect(f.order).toEqual(expect.arrayContaining([...reads])));
    expect(f.order.slice(0, 2)).toEqual(["start", "settled"]);
  });

  it("do not wait for a start that a long setup command keeps open", async () => {
    using f = await sendInNewWorktree();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await f.send();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(f.order).toEqual(["start"]);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect([...f.order].sort()).toEqual([...reads, "start"].sort());
    await act(async () => f.succeed());
  });

  it("wait for a saved Draft to activate", async () => {
    const { order, note, ...managedWorktrees } = recordedClient();
    const drafts = fakeSavedDrafts();
    await drafts.client.create({
      sessionId: "draft",
      projectPath: identityProjectPath,
      title: "Prepare",
      text: "Prepare",
      attachments: [],
    });
    using fixture = createRendererStoreFixture({
      projects: [projectRecord({ path: identityProjectPath, name: "Project" })],
      client: {
        savedDrafts: drafts.client,
        managedWorktrees,
        workspaces: { loadStagedSlashCommands: async () => [] },
      },
    });
    const { root } = fixture;
    await root.sessionRegistry.pendingSessions.refreshSavedDrafts();
    root.navigationStore.selectProjectSession("draft");
    root.projectWorkbenchStore.showLoadedSession("draft");
    // The session header creates both Stores by reading them.
    const session = root.sessionRegistry.findSession("draft")!;
    expect([session.changesStore.open, session.worktreeStore.isBusy]).toEqual([false, false]);
    await vi.waitFor(() => expect(managedWorktrees.inspectChanges).toHaveBeenCalledOnce());
    const activation = drafts.holdActivation();
    const activated = root.projectSessionCreationStore.activateSavedDraft("draft", {
      kind: "new",
    });
    note("start", (await activation.claimed).workingDirectory);
    expect(order).toEqual(["start"]);
    activation.release();
    expect(await activated).toBe(true);
    await vi.waitFor(() => expect([...order].sort()).toEqual([...reads, "start"].sort()));
  });
});
