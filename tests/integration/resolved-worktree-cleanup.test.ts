import { Effect } from "effect";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultProjectSettings } from "../../src/contracts/application/application-data";
import type { WorktreeRecord } from "../../src/contracts/worktrees/managed-worktree-data";
import { ManagedWorktreeError } from "../../src/contracts/worktrees/managed-worktrees-errors";
import type { GitRunner } from "../../src/services/git/Git";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";

let root: string;
let repo: string;
let storage: string;
let services: TestWorktreeService[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const branchExists = (branch: string) => git(repo, "branch", "--list", branch) !== "";

const start = (options: { runner?: GitRunner; removeCommand?: string } = {}) => {
  const service = makeTestWorktreeService(
    storage,
    options.removeCommand
      ? { ...defaultProjectSettings(), worktreeRemoveCommand: options.removeCommand }
      : undefined,
    options.runner,
  );
  services.push(service);
  return service;
};
/** Starts Cake again with other records on disk, as an older version or a crash left them. */
const restartWith = async (change: (record: WorktreeRecord) => WorktreeRecord) => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  const stored = JSON.parse(await readFile(storage, "utf8"));
  await writeFile(storage, JSON.stringify({ ...stored, records: stored.records.map(change) }));
  return start();
};
const commit = async (cwd: string, name: string, content = "work\n") => {
  await writeFile(join(cwd, name), content);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", name);
  return git(cwd, "rev-parse", "HEAD");
};
/** A worktree with one commit that no other branch has. */
const unmerged = async (worktrees: TestWorktreeService, base?: string) => {
  const { worktreePath, branch } = await worktrees.create(repo, base);
  return { worktreePath, branch, source: await commit(worktreePath, "feature.txt") };
};
const recordOf = async (worktrees: TestWorktreeService, worktreePath: string) =>
  (await worktrees.records()).find((record) => record.worktreePath === worktreePath);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cake-worktree-cleanup-")));
  repo = join(root, "project");
  storage = join(root, "worktrees.json");
  git(root, "init", "-b", "main", repo);
  git(repo, "config", "user.email", "cake@example.test");
  git(repo, "config", "user.name", "Cake Test");
  await commit(repo, "README.md");
});
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await rm(root, { recursive: true, force: true });
});

describe("the checkout of resolved sessions", { timeout: 20_000 }, () => {
  it("is deleted with its branch once the work is merged, and otherwise without it", async () => {
    const worktrees = start();
    const merged = await unmerged(worktrees);
    git(repo, "merge", "--ff-only", merged.branch);
    const open = await worktrees.create(repo);
    const source = await commit(open.worktreePath, "other.txt");
    for (const { worktreePath } of [merged, open]) {
      await expect(worktrees.inspectResolvedCleanup(worktreePath)).resolves.toBe(true);
      expect(existsSync(worktreePath)).toBe(true);
      await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(true);
      expect(existsSync(worktreePath)).toBe(false);
    }
    expect(branchExists(merged.branch)).toBe(false);
    expect(git(repo, "rev-parse", open.branch)).toBe(source);
    expect((await recordOf(worktrees, merged.worktreePath))?.keptSourceCommit).toBeUndefined();
    expect(await recordOf(worktrees, open.worktreePath)).toMatchObject({
      state: "resolved",
      keptSourceCommit: source,
    });

    await worktrees.restoreResolved(open.worktreePath);
    expect(git(open.worktreePath, "rev-parse", "HEAD")).toBe(source);
    const restored = await recordOf(worktrees, open.worktreePath);
    expect(restored?.state).toBe("active");
    expect(restored?.keptSourceCommit).toBeUndefined();
  });

  it.each<{ name: string; change: (path: string) => unknown; message: RegExp }>([
    {
      name: "an uncommitted change",
      change: (path) => writeFile(join(path, "feature.txt"), "edited\n"),
      message: /uncommitted changes or untracked files: feature\.txt\./,
    },
    {
      name: "an untracked file",
      change: (path) => writeFile(join(path, "notes.md"), "mine\n"),
      message: /uncommitted changes or untracked files: notes\.md\./,
    },
    {
      name: "an ignored file that Cake does not know",
      change: async (path) => {
        await writeFile(join(repo, ".git", "info", "exclude"), "*.local\n");
        await writeFile(join(path, "settings.local"), "mine\n");
      },
      message: /ignored files that Cake does not delete: settings\.local\./,
    },
    {
      name: "a detached HEAD",
      change: (path) => git(path, "checkout", "--detach"),
      message: /not on its branch/,
    },
    {
      name: "another branch",
      change: (path) => git(path, "checkout", "-b", "elsewhere"),
      message: /not on its branch/,
    },
  ])("is kept with $name", async ({ change, message }) => {
    const worktrees = start();
    const { worktreePath, branch, source } = await unmerged(worktrees);
    await change(worktreePath);
    const refused = { retentionKind: "protected", message: expect.stringMatching(message) };
    await expect(worktrees.inspectResolvedCleanup(worktreePath)).rejects.toMatchObject(refused);
    await expect(worktrees.cleanupResolved(worktreePath)).rejects.toMatchObject(refused);
    expect(existsSync(join(worktreePath, "feature.txt"))).toBe(true);
    expect(git(repo, "rev-parse", branch)).toBe(source);
    expect((await recordOf(worktrees, worktreePath))?.state ?? "active").toBe("active");
  });

  it("is kept until a landing that waits for an agent is finished", async () => {
    const worktrees = start();
    const { worktreePath } = await unmerged(worktrees);
    await expect(
      worktrees.land(worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toMatchObject({ outcome: "proposal" });
    const refused = { retentionKind: "protected", message: expect.stringMatching(/landing/) };
    await expect(worktrees.cleanupResolved(worktreePath)).rejects.toMatchObject(refused);
    const restarted = await restartWith((record) => record);
    await expect(restarted.cleanupResolved(worktreePath)).rejects.toMatchObject(refused);
    expect(existsSync(worktreePath)).toBe(true);
  });

  it("is kept while a merge batch publishes it", async () => {
    const first = start();
    const { worktreePath, source } = await unmerged(first);
    const batch = await first.create(repo);
    const worktrees = await restartWith((record) =>
      record.worktreePath === batch.worktreePath
        ? {
            ...record,
            mergeBatch: {
              ...record.mergeBatch,
              publishing: {
                from: record.baseCommit ?? "",
                commit: source,
                members: [
                  {
                    worktreePath,
                    operationId: "queued",
                    sessionId: "worker",
                    source,
                    check: "",
                    landed: source,
                  },
                ],
              },
            },
          }
        : record,
    );
    await expect(worktrees.cleanupResolved(worktreePath)).rejects.toMatchObject({
      message: expect.stringMatching(/landing/),
    });
    expect(existsSync(worktreePath)).toBe(true);
  });

  it("is kept when a session starts, or a file or commit appears, during cleanup", async () => {
    const worktrees = start();
    const { worktreePath, branch, source } = await unmerged(worktrees);
    const inUse = new ManagedWorktreeError({
      operation: "admit",
      retentionKind: "protected",
      message: "in use",
    });
    let admissions = 0;
    await expect(
      worktrees.cleanupResolved(worktreePath, {
        admit: Effect.suspend(() => (++admissions === 2 ? Effect.fail(inUse) : Effect.void)),
      }),
    ).rejects.toMatchObject({ message: "in use" });
    expect(admissions).toBe(2);
    await expect(
      worktrees.cleanupResolved(worktreePath, {
        beforeRemoval: Effect.promise(() => writeFile(join(worktreePath, "late.txt"), "late\n")),
      }),
    ).rejects.toMatchObject({ message: expect.stringMatching(/untracked files: late\.txt/) });
    git(worktreePath, "add", "late.txt");
    git(worktreePath, "commit", "-m", "late");
    await expect(
      worktrees.cleanupResolved(worktreePath, {
        beforeRemoval: Effect.promise(() => commit(worktreePath, "later.txt")),
      }),
    ).rejects.toMatchObject({ message: expect.stringMatching(/changed while preparing/) });
    expect(existsSync(worktreePath)).toBe(true);
    expect(git(repo, "rev-parse", branch)).not.toBe(source);

    // The refused attempts leave nothing that stops the next one.
    await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(true);
    await worktrees.restoreResolved(worktreePath);
    expect(existsSync(join(worktreePath, "later.txt"))).toBe(true);
  });

  it("never passes force to Git", async () => {
    const removals: (readonly string[])[] = [];
    const worktrees = start({
      runner: async (cwd, args) => {
        if (args[0] === "worktree" && args[1] === "remove") removals.push(args);
        return execFileSync("git", args, { cwd, encoding: "utf8" });
      },
    });
    const { worktreePath } = await unmerged(worktrees);
    await worktrees.cleanupResolved(worktreePath);
    expect(removals).toHaveLength(1);
    expect(removals[0]).not.toContain("--force");
    expect(removals[0]).not.toContain("-f");
  });

  it("keeps the branch when merging cannot be proven", async () => {
    const worktrees = start();
    const parent = await worktrees.create(repo);
    const child = await unmerged(worktrees, parent.worktreePath);
    await expect(
      worktrees.land(child.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "landed" });
    // The parent was deleted by hand, so nothing says that its branch is still wanted.
    await rm(parent.worktreePath, { recursive: true });
    await expect(worktrees.cleanupResolved(child.worktreePath)).resolves.toBe(true);
    expect(git(repo, "rev-parse", child.branch)).toBe(child.source);

    const landed = await unmerged(worktrees);
    await commit(repo, "upstream.txt");
    await expect(
      worktrees.land(landed.worktreePath, { request: { strategy: "squash", message: "landed" } }),
    ).resolves.toMatchObject({ outcome: "landed" });
    // Rewriting the target replaces the recorded commit with an equal one.
    git(repo, "commit", "--amend", "-m", "rewritten");
    const source = git(landed.worktreePath, "rev-parse", "HEAD");
    await expect(worktrees.cleanupResolved(landed.worktreePath)).resolves.toBe(true);
    expect(git(repo, "rev-parse", landed.branch)).toBe(source);
  });

  it("keeps the branch when the project's remove command deletes it too", async () => {
    const worktrees = start({
      removeCommand: `git worktree remove '${join(root, ".project-worktrees")}'/{worktreeName} && git branch -D agent/{worktreeName}`,
    });
    const { worktreePath, branch, source } = await unmerged(worktrees);
    await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(true);
    expect(existsSync(worktreePath)).toBe(false);
    expect(git(repo, "rev-parse", branch)).toBe(source);
  });

  it("says how to recreate a kept branch that was deleted since", async () => {
    const worktrees = start();
    const { worktreePath, branch, source } = await unmerged(worktrees);
    await worktrees.cleanupResolved(worktreePath);
    git(repo, "branch", "-D", branch);
    await expect(worktrees.restoreResolved(worktreePath)).rejects.toThrow(
      `Recreate it in ${repo} with \`git branch ${branch} ${source}\``,
    );
    git(repo, "branch", branch, source);
    await worktrees.restoreResolved(worktreePath);
    expect(git(worktreePath, "rev-parse", "HEAD")).toBe(source);
  });
});

describe("records of checkouts that were deleted by hand", { timeout: 20_000 }, () => {
  it.each(["active", "landed", "landing"] as const)(
    "are corrected at load, so an %s one can be restored",
    async (state) => {
      const first = start();
      const { worktreePath, branch } = await unmerged(first);
      if (state === "landed") await first.land(worktreePath, { request: { strategy: "preserve" } });
      if (state === "landing") await first.land(worktreePath, { request: { strategy: "squash" } });
      const kept = await first.create(repo);
      const tip = git(repo, "rev-parse", branch);
      await rm(worktreePath, { recursive: true });
      const worktrees = await restartWith((record) => record);

      expect((await recordOf(worktrees, worktreePath))?.state).toBe("missing");
      expect((await recordOf(worktrees, kept.worktreePath))?.state ?? "active").toBe("active");
      const saved = JSON.parse(await readFile(storage, "utf8")).records;
      expect(
        saved.find((record: WorktreeRecord) => record.worktreePath === worktreePath).state,
      ).toBe("missing");
      await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(false);
      expect(git(repo, "rev-parse", branch)).toBe(tip);

      await expect(worktrees.restoreResolved(worktreePath)).resolves.toMatchObject({
        state: state === "landed" ? "landed" : "active",
      });
      expect(git(worktreePath, "rev-parse", "HEAD")).toBe(tip);
      expect(git(worktreePath, "branch", "--show-current")).toBe(branch);
    },
  );

  it("cannot be restored without their branch, and say so", async () => {
    const first = start();
    const { worktreePath, branch } = await unmerged(first);
    await rm(worktreePath, { recursive: true });
    git(repo, "worktree", "prune");
    git(repo, "branch", "-D", branch);
    const worktrees = await restartWith((record) => record);
    await expect(worktrees.restoreResolved(worktreePath)).rejects.toThrow(
      `The branch ${branch} no longer exists`,
    );
    expect(existsSync(worktreePath)).toBe(false);
    expect((await recordOf(worktrees, worktreePath))?.state).toBe("missing");
  });

  it("stay as they are while the project folder is gone too", async () => {
    const first = start();
    const { worktreePath } = await unmerged(first);
    await rm(worktreePath, { recursive: true });
    await rename(repo, join(root, "unmounted"));
    const worktrees = await restartWith((record) => record);
    expect((await recordOf(worktrees, worktreePath))?.state ?? "active").toBe("active");
    await mkdir(repo);
  });

  it("are corrected by a cleanup that finds the checkout gone", async () => {
    const worktrees = start();
    const { worktreePath, branch, source } = await unmerged(worktrees);
    await rm(worktreePath, { recursive: true });
    await expect(worktrees.inspectResolvedCleanup(worktreePath)).resolves.toBe(false);
    await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(false);
    expect((await recordOf(worktrees, worktreePath))?.state).toBe("missing");
    expect(git(repo, "rev-parse", branch)).toBe(source);
  });
});
