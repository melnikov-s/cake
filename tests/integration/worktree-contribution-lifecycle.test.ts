import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";
import { makeGitLive } from "../../src/services/git/GitLive";
import { makeContributionStatsReader } from "../../src/domain/worktrees/worktreeContributionStats";
import { Git, type GitRunner } from "../../src/services/git/Git";
import { makeContributionRepository } from "../../src/services/worktrees/WorktreeContribution";

const directories: string[] = [];
const services: TestWorktreeService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const viewRefs = (project: string) =>
  git(project, "for-each-ref", "--format=%(refname)", "refs/cake/contribution-views");
const commit = (cwd: string, path: string, text: string) => {
  writeFileSync(join(cwd, path), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "-m", path);
};
const createService = (storage: string, gitRunner?: GitRunner) => {
  const service = makeTestWorktreeService(storage, undefined, gitRunner);
  services.push(service);
  return service;
};

it.each(["preserve", "squash"] as const)(
  "persists contribution through managed %s landing, restart, retirement, Git GC, and restore",
  async (strategy) => {
    const directory = mkdtempSync(join(tmpdir(), "cake-contribution-lifecycle-"));
    directories.push(directory);
    const project = join(directory, "project");
    git(directory, "init", "-b", "main", project);
    git(project, "config", "user.name", "Test");
    git(project, "config", "user.email", "test@example.com");
    commit(project, "base.txt", "base\n");
    const storage = join(directory, "worktrees.json");
    let service = createService(storage);
    const created = await service.create(project);
    expect(created.contributionRef).toMatch(/^refs\/cake\/contributions\//);
    const readStats = await Effect.runPromise(
      makeContributionStatsReader().pipe(Effect.provide(makeGitLive())),
    );
    const stats = async () => {
      const record = (await service.records()).find(
        (record) => record.worktreePath === created.worktreePath,
      );
      if (!record) throw new Error("Record missing");
      return Effect.runPromise(readStats(record));
    };
    const expected = (additions: number) => ({ additions, deletions: 0, unavailableReason: null });
    commit(created.worktreePath, "task.txt", "task\n");
    commit(project, "upstream.txt", "upstream\n");
    await service.rebase(created.worktreePath);
    expect(await stats()).toEqual(expected(1));
    await service.land(created.worktreePath, { request: { strategy, message: "land task" } });
    expect(await stats()).toEqual(expected(1));
    await service.dispose();
    services.splice(services.indexOf(service), 1);
    service = createService(storage);
    expect(await stats()).toEqual(expected(1));
    const stored = JSON.parse(readFileSync(storage, "utf8"));
    expect(stored.records[0].contributionRef).toBe(created.contributionRef);
    commit(created.worktreePath, "task.txt", "task\nfresh\n");
    commit(project, "later-upstream.txt", "later upstream\n");
    await service.land(created.worktreePath, { request: { strategy, message: "land follow-up" } });
    expect(await stats()).toEqual(expected(2));
    await service.cleanupResolved(created.worktreePath);
    expect(await stats()).toEqual(expected(2));
    expect(viewRefs(project)).toBe("");
    git(project, "reflog", "expire", "--expire=now", "--all");
    git(project, "gc", "--prune=now");
    expect(await stats()).toEqual(expected(2));
    commit(project, "after-retirement.txt", "upstream after retirement\n");
    await service.restoreResolved(created.worktreePath);
    expect(await stats()).toEqual(expected(2));
    commit(created.worktreePath, "task.txt", "task\nfresh\nnew work\n");
    expect(await stats()).toEqual(expected(3));
    await service.discard(created.worktreePath, false);
    expect(viewRefs(project)).toBe("");
  },
  30_000,
);

it("retires a checkout rebased outside Cake without replaying every upstream merge", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cake-contribution-external-rebase-"));
  directories.push(directory);
  const project = join(directory, "project");
  git(directory, "init", "-b", "main", project);
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.com");
  commit(project, "base.txt", "base\n");
  const contributionCommands: string[] = [];
  const service = createService(join(directory, "worktrees.json"), async (cwd, args, options) => {
    if (args.includes("merge-tree") || args.includes("commit-tree"))
      contributionCommands.push(args.join(" "));
    return execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 4_000_000,
      input: options?.stdin ?? "",
      env: { ...process.env, ...options?.env },
    });
  });
  const created = await service.create(project);
  commit(created.worktreePath, "task.txt", "task\n");
  // A busy monorepo target lands pull requests as merge commits.
  const upstreamMerges = 12;
  for (let index = 0; index < upstreamMerges; index += 1) {
    git(project, "checkout", "-q", "-b", `pr-${index}`);
    commit(project, `upstream-${index}.txt`, `upstream ${index}\n`);
    git(project, "checkout", "-q", "main");
    git(project, "merge", "-q", "--no-ff", "-m", `Merge pr-${index}`, `pr-${index}`);
  }
  // An agent or project tool syncs the branch without Cake recording an import boundary.
  git(created.worktreePath, "rebase", "-q", "main");
  contributionCommands.length = 0;

  expect(await service.cleanupResolved(created.worktreePath, { retireActive: true })).toBe(true);

  const record = (await service.records()).find(
    (candidate) => candidate.worktreePath === created.worktreePath,
  );
  expect(record?.state).toBe("resolved");
  // One retirement checkpoint, not two merge-trees plus a baseline commit per upstream merge.
  expect(contributionCommands.filter((args) => args.startsWith("merge-tree"))).toEqual([]);
  expect(contributionCommands).toHaveLength(1);
  const readStats = await Effect.runPromise(
    makeContributionStatsReader().pipe(Effect.provide(makeGitLive())),
  );
  expect(await Effect.runPromise(readStats(record!))).toEqual({
    additions: null,
    deletions: null,
    unavailableReason:
      "History contains upstream or landed commits without a recorded import boundary",
  });
}, 30_000);

it("keeps synthetic contribution commits behind real history in fetch negotiation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cake-contribution-negotiation-"));
  directories.push(directory);
  const upstream = join(directory, "upstream");
  const project = join(directory, "project");
  // Real history is years old; wall-clock synthetic commits would be advertised first.
  const dated = (cwd: string, path: string) => {
    writeFileSync(join(cwd, path), `${path}\n`);
    git(cwd, "add", ".");
    execFileSync("git", ["commit", "-m", path], {
      cwd,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
      },
    });
    return git(cwd, "rev-parse", "HEAD");
  };
  git(directory, "init", "-b", "main", upstream);
  git(upstream, "config", "user.name", "Test");
  git(upstream, "config", "user.email", "test@example.com");
  const baseCommit = dated(upstream, "base.txt");
  git(directory, "clone", upstream, project);
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@example.com");
  git(project, "checkout", "-b", "agent/session");
  dated(project, "task.txt");
  dated(upstream, "upstream.txt");
  git(project, "fetch", "origin");
  git(project, "update-ref", "refs/heads/main", "refs/remotes/origin/main");
  git(project, "merge", "--no-ff", "main", "-m", "import upstream");
  const record = {
    projectPath: project,
    worktreePath: project,
    branch: "agent/session",
    baseBranch: "main",
    baseCommit,
    contributionRef: "refs/cake/contributions/negotiation",
    createdAt: "",
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const repository = makeContributionRepository(project, yield* Git);
      yield* repository.initialize(record.contributionRef, baseCommit);
      expect((yield* repository.inspectRetained(record)).baseline).not.toBe(baseCommit);
      yield* repository.checkpoint(record, record.contributionRef);
      dated(upstream, "later.txt");
      git(project, "fetch", "origin");
      git(project, "update-ref", "refs/heads/main", "refs/remotes/origin/main");
      git(project, "merge", "--no-ff", "main", "-m", "import later");
      expect((yield* repository.inspectRetained(record)).unavailableReason).toBeNull();
    }).pipe(Effect.provide(makeGitLive())),
  );
  expect(viewRefs(project)).toBe("refs/cake/contribution-views/negotiation");
  const synthetic = new Set(
    git(project, "log", "--format=%H", "--glob=refs/cake", "--not", "--branches", "--remotes")
      .split("\n")
      .filter(Boolean),
  );
  expect(synthetic.size).toBeGreaterThan(0);
  dated(upstream, "fetched.txt");
  const fetched = spawnSync(
    "git",
    ["-c", "fetch.negotiationAlgorithm=consecutive", "-c", "protocol.version=2", "fetch", "origin"],
    { cwd: project, encoding: "utf8", env: { ...process.env, GIT_TRACE_PACKET: "1" } },
  );
  expect(fetched.status).toBe(0);
  const haves = [...fetched.stderr.matchAll(/fetch> have ([0-9a-f]{40,64})/g)].map(
    (match) => match[1] ?? "",
  );
  const firstSynthetic = haves.findIndex((have) => synthetic.has(have));
  const lastReal = haves.findLastIndex((have) => !synthetic.has(have));
  expect(lastReal).toBeGreaterThanOrEqual(0);
  if (firstSynthetic >= 0) expect(firstSynthetic).toBeGreaterThan(lastReal);
}, 60_000);
