import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem } from "@effect/platform-node-shared";
import { Effect, Layer, Stream } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defaultProjectSettings,
  type ProjectSettings,
} from "../../src/contracts/application/application-data";
import { inspect, resolveBranchComparison } from "../../src/domain/worktrees/semanticReview";
import { observe } from "../../src/domain/worktrees/worktreeCatalog";
import * as worktreeChanges from "../../src/domain/worktrees/worktreeChanges";
import { makeGitLive } from "../../src/services/git/GitLive";
import { SessionCatalogChanges } from "../../src/services/session-catalogs/SessionCatalogChanges";
import { fakeProjectAccess } from "../helpers/fakes/projectAccess";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";

vi.setConfig({ testTimeout: 30_000 });

let directory: string;
let project: string;
let storage: string;
let service: TestWorktreeService;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
/** `text` is the whole file, so each line counts once. */
const commit = (cwd: string, path: string, text: string) => {
  writeFileSync(join(cwd, path), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "-m", `Change ${path}`);
  return git(cwd, "rev-parse", "HEAD");
};
const refs = (prefix = "refs/cake") =>
  git(project, "for-each-ref", "--format=%(refname)", prefix).split("\n").filter(Boolean);
const restart = async (settings?: ProjectSettings) => {
  await service.dispose();
  service = makeTestWorktreeService(storage, settings);
};
/** What the session list receives for this worktree. */
const stats = async (worktreePath: string) => {
  const update = await service.run(
    observe().pipe(
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.provide(
        Layer.mergeAll(
          makeGitLive(),
          Layer.mock(SessionCatalogChanges, { initialThenChanges: () => Stream.empty }),
        ),
      ),
    ),
  );
  if (update._tag !== "Snapshot") throw new Error("Expected a snapshot");
  return update.worktrees.find((entry) => entry.worktreePath === worktreePath)?.contributionStats;
};
const reviewLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  makeGitLive(),
  fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
);
const changes = (worktreePath: string) =>
  service.run(worktreeChanges.inspect(worktreePath, {}).pipe(Effect.provide(reviewLayer)));
const review = (workspacePath: string) =>
  service.run(
    resolveBranchComparison({ workspacePath }).pipe(
      Effect.flatMap(({ range }) => inspect(range)),
      Effect.provide(reviewLayer),
    ),
  );

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "cake-branch-stats-")));
  project = join(directory, "project");
  storage = join(directory, "worktrees.json");
  git(directory, "init", "-b", "main", project);
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.com");
  commit(project, "base.txt", "base\n");
  service = makeTestWorktreeService(storage);
});
afterEach(async () => {
  await service.dispose();
  rmSync(directory, { recursive: true, force: true });
});

it("counts a new branch from where it left a base that has since moved on", async () => {
  const { worktreePath } = await service.create(project);
  expect(await stats(worktreePath)).toBeUndefined();
  commit(worktreePath, "task.txt", "one\ntwo\n");
  commit(worktreePath, "base.txt", "changed\n");
  expect(await stats(worktreePath)).toEqual({ additions: 3, deletions: 1 });
  commit(project, "upstream.txt", "upstream\n");
  writeFileSync(join(worktreePath, "task.txt"), "uncommitted\n");
  expect(await stats(worktreePath)).toEqual({ additions: 3, deletions: 1 });
  expect(refs()).toEqual([]);
});

it("shows, lists and reviews only the session's work after the agent rebased it", async () => {
  const { worktreePath } = await service.create(project);
  commit(worktreePath, "task.txt", "one\ntwo\n");
  const target = commit(project, "upstream.txt", "upstream\n");
  git(worktreePath, "rebase", "main");

  expect(await stats(worktreePath)).toEqual({ additions: 2, deletions: 0 });
  const panel = await changes(worktreePath);
  expect(panel.baseRevision).toBe(target);
  expect(panel.files.map((file) => file.path)).toEqual(["task.txt"]);
  expect(panel.commits.map((entry) => entry.subject)).toEqual(["Change task.txt"]);
  const reviewed = await review(worktreePath);
  expect(reviewed.base).toBe(target);
  expect(reviewed.files.map((file) => file.path)).toEqual(["task.txt"]);

  // Importing the base with a merge moves the point the branch counts from, too.
  commit(project, "later.txt", "later\n");
  git(worktreePath, "merge", "--no-edit", "main");
  expect(await stats(worktreePath)).toEqual({ additions: 2, deletions: 0 });
});

it.each(["preserve", "squash"] as const)(
  "keeps the numbers of a %s merge until there is new work, and after the worktree is gone",
  async (strategy) => {
    const { worktreePath, branch } = await service.create(project);
    commit(worktreePath, "task.txt", "one\ntwo\n");
    commit(project, "upstream.txt", "upstream\n");
    const land = () =>
      service.land(worktreePath, { request: { strategy, message: "Land the task" } });
    expect(await land()).toMatchObject({ outcome: "landed" });
    expect(await stats(worktreePath)).toEqual({ additions: 2, deletions: 0 });
    // Merging again without new work keeps them, and so does moving to the merged base.
    await land();
    commit(project, "later.txt", "later\n");
    await service.rebase(worktreePath);
    expect(await stats(worktreePath)).toEqual({ additions: 2, deletions: 0 });

    commit(worktreePath, "task.txt", "one\ntwo\nthree\n");
    expect(await stats(worktreePath)).toEqual({ additions: 1, deletions: 0 });
    expect((await changes(worktreePath)).files).toMatchObject([{ path: "task.txt", additions: 1 }]);
    expect((await review(worktreePath)).files).toMatchObject([{ path: "task.txt", additions: 1 }]);

    await land();
    await service.cleanupResolved(worktreePath);
    expect(() => git(project, "rev-parse", "--verify", branch)).toThrow();
    git(project, "reflog", "expire", "--expire=now", "--all");
    git(project, "gc", "--prune=now");
    await restart();
    expect(await stats(worktreePath)).toEqual({ additions: 1, deletions: 0 });
    expect(refs()).toEqual([]);
  },
);

it("still reviews a squash-merged session that has no new work", async () => {
  const { worktreePath } = await service.create(project);
  commit(worktreePath, "task.txt", "one\n");
  await service.land(worktreePath, { request: { strategy: "squash", message: "Land" } });
  expect((await review(worktreePath)).files.map((file) => file.path)).toEqual(["task.txt"]);
});

it("shows nothing when the branch is gone or an old merge saved no numbers", async () => {
  const discarded = await service.create(project);
  commit(discarded.worktreePath, "gone.txt", "gone\n");
  await service.discard(discarded.worktreePath, false);
  expect(await stats(discarded.worktreePath)).toBeUndefined();

  // An old squash merge without a checkpoint leaves a branch that looks unmerged.
  const old = await service.create(project);
  commit(old.worktreePath, "old.txt", "old\n");
  await service.dispose();
  const saved = JSON.parse(readFileSync(storage, "utf8"));
  saved.records[1].state = "landed";
  writeFileSync(storage, JSON.stringify(saved));
  service = makeTestWorktreeService(storage);
  expect(await stats(old.worktreePath)).toBeUndefined();
});

it("removes old contribution refs once, except the one an interrupted removal needs", async () => {
  const current = await service.create(project);
  const interrupted = await service.create(project);
  const source = commit(interrupted.worktreePath, "task.txt", "unmerged\n");
  await service.dispose();
  const contribution = (name: string) => `refs/cake/contributions/${name}`;
  for (const name of ["current", "orphan", "interrupted"])
    git(project, "update-ref", contribution(name), source);
  git(project, "update-ref", "refs/cake/contribution-views/current", source);
  git(project, "update-ref", "refs/cake/checkpoints/other", source);
  const saved = JSON.parse(readFileSync(storage, "utf8"));
  Object.assign(saved.records[0], { contributionRef: contribution("current") });
  Object.assign(saved.records[1], {
    contributionRef: contribution("interrupted"),
    retiringSourceCommit: source,
  });
  writeFileSync(storage, JSON.stringify(saved));
  git(project, "worktree", "remove", interrupted.worktreePath);
  git(project, "branch", "-D", interrupted.branch);

  service = makeTestWorktreeService(storage);
  await vi.waitFor(async () => {
    const [first] = await service.records();
    expect(first?.worktreePath).toBe(current.worktreePath);
    expect(first).not.toHaveProperty("contributionRef");
  }, 10_000);
  expect(refs()).toEqual(["refs/cake/checkpoints/other", contribution("interrupted")]);

  git(project, "gc", "--prune=now");
  await service.restoreResolved(interrupted.worktreePath);
  expect(git(interrupted.worktreePath, "rev-parse", "HEAD")).toBe(source);
  await restart();
  await service.records(); // The service starts on its first use.
  await vi.waitFor(() => expect(refs()).toEqual(["refs/cake/checkpoints/other"]), 10_000);
});

it("restores a removal that was interrupted after its command deleted the branch", async () => {
  await restart({
    ...defaultProjectSettings(),
    worktreeRemoveCommand:
      "git worktree remove {worktreePath} && git branch -D {branchName} && exit 1",
  });
  const { worktreePath } = await service.create(project);
  const source = commit(worktreePath, "task.txt", "unmerged\n");
  await expect(service.cleanupResolved(worktreePath, { retireActive: true })).rejects.toThrow();
  git(project, "gc", "--prune=now");
  await service.restoreResolved(worktreePath);
  expect(git(worktreePath, "rev-parse", "HEAD")).toBe(source);
  expect(refs()).toEqual([]);
});
