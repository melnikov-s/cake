import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";
import { makeGitLive } from "../../src/services/git/GitLive";
import { makeContributionStatsReader } from "../../src/domain/worktrees/worktreeContributionStats";
import type { GitRunner } from "../../src/services/git/Git";

const directories: string[] = [];
const services: TestWorktreeService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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
    git(project, "reflog", "expire", "--expire=now", "--all");
    git(project, "gc", "--prune=now");
    expect(await stats()).toEqual(expected(2));
    commit(project, "after-retirement.txt", "upstream after retirement\n");
    await service.restoreResolved(created.worktreePath);
    expect(await stats()).toEqual(expected(2));
    commit(created.worktreePath, "task.txt", "task\nfresh\nnew work\n");
    expect(await stats()).toEqual(expected(3));
    await service.discard(created.worktreePath, false);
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
  const service = createService(join(directory, "worktrees.json"), async (cwd, args) => {
    if (args.includes("merge-tree") || args.includes("commit-tree"))
      contributionCommands.push(args.join(" "));
    return execFileSync("git", [...args], { cwd, encoding: "utf8", maxBuffer: 4_000_000 });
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
