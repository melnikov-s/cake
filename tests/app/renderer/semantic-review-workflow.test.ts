import { expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { DiscussionThread } from "../../../src/contracts/discussion-sessions/discussion-session-data";
import { fixtureTimestamp, projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

type Comparison = Awaited<ReturnType<Client["managedWorktrees"]["resolveBranchReview"]>>;
type Snapshot = Awaited<ReturnType<Client["managedWorktrees"]["semanticReview"]>>;

function comparison(workspacePath: string, commit = "a"): Comparison {
  return {
    branch: "feature",
    revision: `v1:${commit.repeat(64)}`,
    range: { workspacePath, baseName: "main", base: "0".repeat(40), tip: commit.repeat(40) },
  };
}

function snapshot({ base, tip }: Comparison["range"]): Snapshot {
  return { base, tip, revision: `v1:${tip[0]!.repeat(64)}`, subjects: ["Change"], files: [] };
}

function setup() {
  const resolveBranchReview = vi.fn<Client["managedWorktrees"]["resolveBranchReview"]>(
    async ({ workspacePath }) => comparison(workspacePath),
  );
  const semanticReview = vi.fn<Client["managedWorktrees"]["semanticReview"]>(async (range) =>
    snapshot(range),
  );
  const threads: DiscussionThread[] = [];
  const start = vi.fn<Client["discussionSessions"]["start"]>(async (input) => {
    const id = `${input.parentSessionId}-${input.anchor.semanticRevision}`;
    const thread: DiscussionThread = {
      id,
      sidecarSessionId: `sidecar-${id}`,
      parentSessionId: input.parentSessionId,
      workingDirectory: input.workingDirectory,
      anchor: input.anchor,
      parts: [],
      status: "open",
      createdAt: fixtureTimestamp,
      updatedAt: fixtureTimestamp,
    };
    threads.push(thread);
    return { turnId: TurnId.make(crypto.randomUUID()), thread };
  });
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" }), projectRecord({ path: "/other" })],
    sessions: [
      sessionSummary({ sessionId: "calling", projectPath: "/project" }),
      sessionSummary({ sessionId: "target", projectPath: "/other" }),
      sessionSummary({ sessionId: "second", projectPath: "/project" }),
    ],
    client: {
      managedWorktrees: { resolveBranchReview, semanticReview },
      discussionSessions: {
        list: async (input) =>
          threads.filter(
            (thread) =>
              thread.parentSessionId === input.parentSessionId &&
              thread.workingDirectory === input.workingDirectory &&
              thread.anchor.semanticRevision === input.semanticRevision,
          ),
        start,
      },
    },
  });
  fixture.root.sessionRegistry.load("calling", "/project");
  fixture.root.sessionRegistry.load("target", "/other");
  fixture.root.navigationStore.showLoadedProjectSession("calling");
  return Object.assign(fixture, {
    review: fixture.root.semanticReviewStore,
    resolveBranchReview,
    semanticReview,
    start,
  });
}

it("shows cold progress, retries errors, and renders a cached review before the revision probe returns", async () => {
  using fixture = setup();
  const { review, resolveBranchReview, semanticReview, start } = fixture;
  semanticReview.mockRejectedValueOnce(new Error("Patch could not be read"));
  const cold = review.open("calling");
  expect(review.surface).toMatchObject({ kind: "loading", sessionId: "calling" });
  await expect(cold).rejects.toThrow("Patch could not be read");
  expect(review.surface).toMatchObject({ kind: "error", message: "Patch could not be read" });
  review.close();
  expect(review.surface).toBeUndefined();

  await review.open("calling");
  const ready = review.surface;
  expect(ready).toMatchObject({ kind: "ready", document: { parentId: "calling" } });
  review.close();
  const probe = Promise.withResolvers<Comparison>();
  resolveBranchReview.mockReturnValueOnce(probe.promise);
  const warm = review.open("calling");
  const preview = review.surface;
  expect(preview).toMatchObject({
    kind: "ready",
    checkingRevision: true,
    document: ready?.kind === "ready" && ready.document,
  });
  expect(review.complete(preview!.id)).toBe(false);
  probe.resolve(comparison("/project"));
  await warm;
  expect(review.surface).toMatchObject({
    ...preview,
    checkingRevision: false,
  });
  expect(semanticReview).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledOnce();
});

it("keeps a dismissed preparation available and never presents it over a different selected session", async () => {
  using fixture = setup();
  const { review, root, semanticReview, start } = fixture;
  const patch = Promise.withResolvers<Snapshot>();
  semanticReview.mockReturnValueOnce(patch.promise);
  const dismissed = review.open("calling");
  await vi.waitFor(() => expect(semanticReview).toHaveBeenCalledOnce());
  review.close();
  expect(review.surface).toBeUndefined();
  const reopened = review.open("calling");
  await vi.waitFor(() => expect(fixture.resolveBranchReview).toHaveBeenCalledTimes(2));
  root.navigationStore.showLoadedProjectSession("target");
  expect(review.surface).toBeUndefined();
  await review.open("target");
  patch.resolve(snapshot(comparison("/project").range));
  await expect(dismissed).rejects.toThrow("dismissed");
  await expect(reopened).rejects.toThrow("dismissed");
  expect(review.surface).toMatchObject({
    kind: "ready",
    document: { parentId: "target", workspacePath: "/other" },
  });
  expect(semanticReview.mock.calls.map(([range]) => range.workspacePath)).toEqual([
    "/project",
    "/other",
  ]);
  expect(start.mock.calls.map(([input]) => input.parentSessionId)).toEqual(["target", "calling"]);
  review.close();
  root.navigationStore.showLoadedProjectSession("calling");
  await review.open("calling");
  expect(semanticReview).toHaveBeenCalledTimes(2);
  expect(review.surface).toMatchObject({
    kind: "ready",
    document: { parentId: "calling", workspacePath: "/project" },
  });
});

it.each(["Back", "session switch"])(
  "does not resurrect a cached review when its delayed probe returns after %s",
  async (exit) => {
    using fixture = setup();
    const { review, root, resolveBranchReview, semanticReview } = fixture;
    await review.open("calling");
    review.close();

    const probe = Promise.withResolvers<Comparison>();
    resolveBranchReview.mockReturnValueOnce(probe.promise);
    const reopening = review.open("calling");
    expect(review.surface).toMatchObject({ kind: "ready", checkingRevision: true });
    if (exit === "Back") review.close();
    else root.navigationStore.showLoadedProjectSession("target");
    expect(review.surface).toBeUndefined();

    probe.resolve(comparison("/project", "b"));
    await expect(reopening).rejects.toThrow("dismissed");
    expect(review.surface).toBeUndefined();
    expect(semanticReview).toHaveBeenCalledOnce();
  },
);

it("starts a fresh review for a new revision and evicts the prepared document at Complete review, not Back", async () => {
  using fixture = setup();
  const { review, resolveBranchReview, semanticReview, start } = fixture;
  await review.open("calling");
  review.close();
  const probe = Promise.withResolvers<Comparison>();
  resolveBranchReview.mockReturnValueOnce(probe.promise);
  const newSnapshot = Promise.withResolvers<Snapshot>();
  semanticReview.mockReturnValueOnce(newSnapshot.promise);
  const changed = review.open("calling");
  expect(review.surface).toMatchObject({ kind: "ready", checkingRevision: true });
  resolveBranchReview.mockResolvedValue(comparison("/project", "b"));
  probe.resolve(comparison("/project", "b"));
  await vi.waitFor(() => expect(review.surface).toMatchObject({ kind: "loading" }));
  newSnapshot.resolve(snapshot(comparison("/project", "b").range));
  await changed;
  expect(start).toHaveBeenCalledTimes(2);
  const ready = review.surface;
  expect(ready).toMatchObject({ kind: "ready" });
  review.complete(ready!.id);
  review.close();
  const afterCompletion = review.open("calling");
  expect(review.surface).toMatchObject({ kind: "loading" });
  await afterCompletion;
  expect(semanticReview).toHaveBeenCalledTimes(3);
  expect(start).toHaveBeenCalledTimes(2); // The existing Review Chat is still saved.
});

it("does not reuse another source session's prepared branch even in the same checkout", async () => {
  using fixture = setup();
  const { review, semanticReview, start } = fixture;
  await review.open("calling");
  review.close();
  await review.open("second");
  expect(review.surface).toMatchObject({
    kind: "ready",
    document: { parentId: "second", workspacePath: "/project" },
  });
  expect(semanticReview).toHaveBeenCalledTimes(2);
  expect(start.mock.calls.map(([input]) => input.parentSessionId)).toEqual(["calling", "second"]);
});
