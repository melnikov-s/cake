import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem } from "@effect/platform-node-shared";
import {
  Effect,
  FileSystem,
  Latch,
  Layer,
  Queue,
  Scheduler,
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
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
import { workLayer } from "../app/helpers/workLayer";
import { fakeApplicationState } from "../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../helpers/fakes/managedWorktrees";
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
          NodeFileSystem.layer,
          workLayer(),
          fakeApplicationState(),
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
  await expect(service.cleanupResolved(worktreePath)).rejects.toThrow();
  git(project, "gc", "--prune=now");
  await service.restoreResolved(worktreePath);
  expect(git(worktreePath, "rev-parse", "HEAD")).toBe(source);
  expect(refs()).toEqual([]);
});

const write = (cwd: string, path: string, text: string | Uint8Array) =>
  writeFileSync(join(cwd, path), text);

it("counts uncommitted edits, and an edit of a committed line once", async () => {
  const { worktreePath } = await service.create(project);
  write(worktreePath, "base.txt", "changed\n");
  expect(await stats(worktreePath)).toEqual({
    additions: 1,
    deletions: 1,
    split: {
      committed: { additions: 0, deletions: 0 },
      uncommitted: { additions: 1, deletions: 1 },
    },
  });
  git(worktreePath, "add", ".");
  expect((await stats(worktreePath))?.split?.uncommitted).toEqual({ additions: 1, deletions: 1 });
  git(worktreePath, "commit", "-m", "Change the line");
  expect(await stats(worktreePath)).toEqual({ additions: 1, deletions: 1 });

  write(worktreePath, "base.txt", "changed again\n");
  expect(await stats(worktreePath)).toEqual({
    additions: 1,
    deletions: 1,
    split: {
      committed: { additions: 1, deletions: 1 },
      uncommitted: { additions: 1, deletions: 1 },
    },
  });
  // Back to the base: nothing is left of the commit, but undoing it is still uncommitted.
  write(worktreePath, "base.txt", "base\n");
  expect(await stats(worktreePath)).toMatchObject({
    additions: 0,
    deletions: 0,
    split: { uncommitted: { additions: 1, deletions: 1 } },
  });
});

it("counts untracked text files, but no ignored or binary ones", async () => {
  const { worktreePath } = await service.create(project);
  commit(worktreePath, ".gitignore", "ignored.txt\n");
  write(worktreePath, "ignored.txt", "ignored\n");
  expect(await stats(worktreePath)).toEqual({ additions: 1, deletions: 0 });

  mkdirSync(join(worktreePath, "new"));
  write(worktreePath, "new/one [a]*.txt", "one\ntwo");
  write(worktreePath, "image.png", new Uint8Array([1, 0, 10, 10]));
  symlinkSync("new", join(worktreePath, "link"));
  const counted = {
    additions: 4,
    deletions: 0,
    split: {
      committed: { additions: 1, deletions: 0 },
      uncommitted: { additions: 3, deletions: 0 },
    },
  };
  expect(await stats(worktreePath)).toEqual(counted);
  // Git counts the same once it tracks them.
  git(worktreePath, "add", ".");
  expect(await stats(worktreePath)).toEqual(counted);
});

it("compares a file that Git stopped tracking with what is still on disk", async () => {
  commit(project, "kept [a]*.txt", "one\ntwo\nthree\n");
  const { worktreePath } = await service.create(project);
  git(worktreePath, "rm", "--cached", "--", ":(literal)kept [a]*.txt");
  expect(await stats(worktreePath)).toBeUndefined();
  write(worktreePath, "kept [a]*.txt", "one\ntwo\nthree\nfour\n");
  expect(await stats(worktreePath)).toMatchObject({ additions: 1, deletions: 0 });
});

it.each(["preserve", "squash"] as const)(
  "shows edits after a %s merge in place of what landed",
  async (strategy) => {
    const { worktreePath } = await service.create(project);
    commit(worktreePath, "task.txt", "one\ntwo\n");
    await service.land(worktreePath, { request: { strategy, message: "Land the task" } });
    expect(await stats(worktreePath)).toEqual({ additions: 2, deletions: 0 });

    write(worktreePath, "task.txt", "one\ntwo\nthree\n");
    const none = { additions: 0, deletions: 0 };
    const edit = { additions: 1, deletions: 0 };
    expect(await stats(worktreePath)).toEqual({
      ...edit,
      split: { committed: none, uncommitted: edit },
    });
    expect((await service.records())[0]?.landedStats).toEqual({ additions: 2, deletions: 0 });

    write(worktreePath, "task.txt", "one\ntwo\n");
    expect(await stats(worktreePath)).toEqual({ additions: 2, deletions: 0 });
  },
);

const session = (workingDirectory: string, working: boolean, sessionId = "session") => ({
  sessionId,
  workingDirectory,
  working,
  lastEventAt: 0,
});
/** The session list's updates for real checkouts, with a clock that the test moves. */
const follow = Effect.fn("Test.follow")(function* () {
  const records = yield* Effect.promise(() => service.records());
  const live = yield* SubscriptionRef.make<ReadonlyArray<ReturnType<typeof session>>>([]);
  const updates = yield* Queue.unbounded<{ path: string; stats: unknown }>();
  /** The checkouts that Git read, one entry for each command. */
  const reads: string[] = [];
  const runGit = async (cwd: string, args: ReadonlyArray<string>) => {
    reads.push(cwd);
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  };
  /** File reads that have not finished. Everything else here runs without waiting. */
  let open = 0;
  const idle = Latch.makeUnsafe(true);
  const begin = Effect.sync(() => {
    if (++open === 1) idle.closeUnsafe();
  });
  const end = Effect.sync(() => {
    // Finish the current read's continuations before declaring the catalog idle.
    if (--open === 0)
      setImmediate(() => {
        if (open === 0) idle.openUnsafe();
      });
  });
  const files = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) => ({
      ...fs,
      exists: (path: string) =>
        Effect.acquireUseRelease(
          begin,
          () => fs.exists(path),
          () => end,
        ),
      readLink: (path: string) =>
        Effect.acquireUseRelease(
          begin,
          () => fs.readLink(path),
          () => end,
        ),
      stream: (path: string) =>
        Stream.unwrap(Effect.as(begin, Stream.ensuring(fs.stream(path), end))),
    })),
  ).pipe(Layer.provide(NodeFileSystem.layer));
  yield* observe().pipe(
    Stream.runForEach((update) =>
      Queue.offerAll(
        updates,
        (update._tag === "Snapshot" ? update.worktrees : [update.event.worktree]).map((entry) => ({
          path: entry.worktreePath,
          stats: entry.contributionStats,
        })),
      ),
    ),
    Effect.provide(
      Layer.mergeAll(
        makeGitLive(runGit),
        files,
        fakeApplicationState(),
        workLayer({
          liveSessions: () => SubscriptionRef.get(live),
          liveSessionChanges: () => SubscriptionRef.changes(live).pipe(Stream.map(() => undefined)),
        }),
        fakeManagedWorktrees({
          records: () => Effect.succeed(records),
          observe: () =>
            Stream.concat(
              Stream.succeed({ _tag: "Snapshot" as const, worktrees: records }),
              Stream.never,
            ),
        }),
        Layer.mock(SessionCatalogChanges, { initialThenChanges: () => Stream.never }),
      ),
    ),
    Effect.forkScoped,
  );
  // The microtask scheduler runs the subscription before the next task. From there
  // only real filesystem completions can start more work before the next clock tick.
  const quiet = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))).pipe(
    Effect.andThen(idle.await),
  );
  return {
    next: Queue.take(updates),
    unread: Queue.size(updates),
    work: (...sessions: ReadonlyArray<ReturnType<typeof session>>) =>
      Effect.andThen(SubscriptionRef.set(live, sessions), quiet),
    pass: (seconds: number) =>
      quiet.pipe(Effect.andThen(TestClock.adjust(`${seconds} seconds`)), Effect.andThen(quiet)),
    /** What Git read since the last call. */
    read: () => [...new Set(reads.splice(0))].sort(),
  };
});
const withClock = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync")),
    ),
  );

it("reads a checkout again only while a session works there, and reports only new numbers", async () => {
  const { worktreePath: busy } = await service.create(project);
  const { worktreePath: idle } = await service.create(project);
  const edited = (additions: number) => ({
    path: busy,
    stats: {
      additions,
      deletions: 0,
      split: {
        committed: { additions: 0, deletions: 0 },
        uncommitted: { additions, deletions: 0 },
      },
    },
  });
  await withClock(
    Effect.gen(function* () {
      const catalog = yield* follow();
      expect(yield* catalog.next).toEqual({ path: busy, stats: undefined });
      expect(yield* catalog.next).toEqual({ path: idle, stats: undefined });
      yield* catalog.pass(60);
      catalog.read();
      write(busy, "task.txt", "one\n");
      write(idle, "task.txt", "one\n");
      yield* catalog.pass(60);
      expect(catalog.read()).toEqual([]);

      yield* catalog.work(session(busy, true), session(idle, false, "other"));
      yield* catalog.pass(6);
      expect(yield* catalog.unread).toBe(0);
      yield* catalog.pass(1);
      expect(yield* catalog.next).toEqual(edited(1));
      expect(catalog.read()).toEqual([project, busy].sort());

      // The same numbers are read, but not sent.
      yield* catalog.pass(7);
      expect(catalog.read()).toContain(busy);
      expect(yield* catalog.unread).toBe(0);

      // Other sessions that start and stop don't put the next read off.
      write(busy, "task.txt", "one\ntwo\n");
      yield* catalog.pass(4);
      yield* catalog.work(session(busy, true), session("/elsewhere", true, "third"));
      yield* catalog.pass(3);
      expect(yield* catalog.next).toEqual(edited(2));

      // The end of the work reads once more, and then nothing does.
      write(busy, "task.txt", "one\ntwo\nthree\n");
      yield* catalog.work(session(busy, false));
      expect(yield* catalog.next).toEqual(edited(3));
      catalog.read();
      write(busy, "task.txt", "one\n");
      yield* catalog.pass(60);
      expect(catalog.read()).toEqual([]);
      expect(yield* catalog.unread).toBe(0);

      // Work can start again.
      yield* catalog.work(session(busy, true));
      yield* catalog.pass(7);
      expect(yield* catalog.next).toEqual(edited(1));
    }),
  );
});

it.each(["merge", "rebase"] as const)("keeps the last count during a %s", async (operation) => {
  const { worktreePath } = await service.create(project);
  commit(worktreePath, "base.txt", "session\n");
  commit(project, "base.txt", "one\ntwo\nthree\n");
  commit(project, "upstream.txt", "upstream\n");
  await withClock(
    Effect.gen(function* () {
      const catalog = yield* follow();
      expect(yield* catalog.next).toEqual({
        path: worktreePath,
        stats: { additions: 1, deletions: 1 },
      });
      write(worktreePath, "note.txt", "note\n");
      yield* catalog.work(session(worktreePath, true));
      yield* catalog.pass(7);
      const last = {
        additions: 2,
        deletions: 1,
        split: {
          committed: { additions: 1, deletions: 1 },
          uncommitted: { additions: 1, deletions: 0 },
        },
      };
      expect(yield* catalog.next).toEqual({ path: worktreePath, stats: last });

      expect(() => git(worktreePath, operation, "main")).toThrow();
      yield* catalog.pass(7);
      expect(yield* catalog.unread).toBe(0);

      write(worktreePath, "base.txt", "one\nsession\nthree\n");
      git(worktreePath, "add", "base.txt");
      yield* catalog.pass(7);
      expect(yield* catalog.unread).toBe(0);
      git(worktreePath, "-c", "core.editor=true", operation, "--continue");
      write(worktreePath, "note.txt", "note\nmore\n");
      yield* catalog.pass(7);
      expect(yield* catalog.next).toMatchObject({ stats: { additions: 3, deletions: 1 } });
    }),
  );
  // A window that opens in the middle has no last count. The branch still has its commits.
  git(project, "reset", "-q", "--hard", "HEAD");
  commit(project, "base.txt", "other\n");
  expect(() => git(worktreePath, operation, "main")).toThrow();
  expect(await stats(worktreePath)).toEqual({ additions: 1, deletions: 1 });
});

it("never writes the index that the agent's own Git commands use", async () => {
  const { worktreePath } = await service.create(project);
  const index = git(worktreePath, "rev-parse", "--path-format=absolute", "--git-path", "index");
  // Changed times without changed content make a plain `git diff` write a refreshed index.
  utimesSync(join(worktreePath, "base.txt"), 1, 1);
  const before = readFileSync(index);
  expect(await stats(worktreePath)).toBeUndefined();
  expect(readFileSync(index).equals(before)).toBe(true);
  // Also while the agent holds the lock.
  write(worktreePath, "base.txt", "changed\n");
  writeFileSync(`${index}.lock`, "");
  expect(await stats(worktreePath)).toMatchObject({ additions: 1, deletions: 1 });
});
