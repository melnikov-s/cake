import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { GitRunner } from "../../src/services/git/Git";
import { defaultProjectSettings } from "../../src/contracts/application/application-data";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const storages: string[] = [];
const services: TestWorktreeService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
  await Promise.all(storages.splice(0).map((path) => rm(path, { force: true })));
});

async function git(cwd: string, ...args: string[]) {
  return execFileAsync("git", args, { cwd });
}

async function repository() {
  const path = await mkdtemp(join(tmpdir(), "cake-worktree-repo-"));
  directories.push(path);
  await git(path, "init", "-b", "main");
  await git(path, "config", "user.email", "cake@example.test");
  await git(path, "config", "user.name", "Cake Test");
  await writeFile(join(path, "README.md"), "base\n");
  await git(path, "add", "-A");
  await git(path, "commit", "-m", "base");
  return path;
}

function service(
  storage = join(tmpdir(), `cake-worktree-store-${Math.random().toString(16).slice(2)}.json`),
  runner?: GitRunner,
) {
  storages.push(storage);
  const worktrees = makeTestWorktreeService(storage, undefined, runner);
  services.push(worktrees);
  return worktrees;
}

async function commitAll(cwd: string, message: string) {
  await git(cwd, "add", "-A");
  await git(
    cwd,
    "-c",
    "user.email=cake@example.test",
    "-c",
    "user.name=Cake Test",
    "commit",
    "-m",
    message,
  );
}

describe("WorktreeService", { timeout: 20_000 }, () => {
  it("fast-forwards only to the validated SHA when an external Git writer advances the source branch", async () => {
    const repo = await repository();
    let sourcePath: string | undefined;
    let mergeArguments: readonly string[] | undefined;
    let laterCommit: string | undefined;
    const worktrees = service(undefined, async (cwd, args) => {
      // The final source check already ran. Interpose another Git client at the
      // first target mutation, then execute the exact command Cake issued.
      if (cwd === repo && args[0] === "merge" && args[1] === "--ff-only" && sourcePath) {
        mergeArguments = [...args];
        await writeFile(join(sourcePath, "later.txt"), "not validated\n");
        await commitAll(sourcePath, "new work after the check");
        laterCommit = (await git(sourcePath, "rev-parse", "HEAD")).stdout.trim();
      }
      return (await git(cwd, ...args)).stdout;
    });
    const source = await worktrees.create(repo);
    sourcePath = source.worktreePath;
    await writeFile(join(sourcePath, "feature.txt"), "validated\n");
    await commitAll(sourcePath, "validated work");
    const checked = (await git(sourcePath, "rev-parse", "HEAD")).stdout.trim();
    await expect(
      worktrees.land(sourcePath, {
        operationId: "validated-attempt",
        request: {
          strategy: "preserve",
          expectedSourceCommit: checked,
          automaticSessionId: "owner",
        },
      }),
    ).resolves.toEqual({ outcome: "landed", commit: checked });
    expect(mergeArguments).toEqual(["merge", "--ff-only", checked]);
    expect(laterCommit).toBeDefined();
    expect(laterCommit).not.toBe(checked);
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(checked);
    expect(await worktrees.status(sourcePath)).toMatchObject({
      aheadCount: 1,
      record: {
        state: "landed",
        landedSourceCommit: checked,
        automaticLandingReceipt: {
          operationId: "validated-attempt",
          sessionId: "owner",
          commit: checked,
        },
      },
    });
    await expect(worktrees.cleanupResolved(sourcePath)).rejects.toThrow(/unlanded work/i);
    expect((await git(sourcePath, "rev-parse", source.branch)).stdout.trim()).toBe(laterCommit);
    expect(await readFile(join(sourcePath, "later.txt"), "utf8")).toBe("not validated\n");
  });
  it("does not squash the target's pre-existing staged work, even with dirty-target approval", async () => {
    const repo = await repository();
    const worktrees = service();
    const source = await worktrees.create(repo);
    await writeFile(join(source.worktreePath, "feature.txt"), "feature\n");
    await commitAll(source.worktreePath, "feature");
    await writeFile(join(repo, "personal.txt"), "unfinished target work\n");
    await git(repo, "add", "personal.txt");
    const before = (await git(repo, "rev-parse", "HEAD")).stdout;
    await expect(
      worktrees.land(source.worktreePath, {
        request: { strategy: "squash", message: "feature only", allowDirtyTarget: true },
      }),
    ).rejects.toThrow(/uncommitted changes/i);
    expect((await git(repo, "rev-parse", "HEAD")).stdout).toBe(before);
    expect((await git(repo, "diff", "--cached", "--name-only")).stdout.trim()).toBe("personal.txt");
    expect(await readFile(join(repo, "personal.txt"), "utf8")).toBe("unfinished target work\n");
    await worktrees.discard(source.worktreePath, false);
  });

  it.each(["dirty", "committed"] as const)(
    "keeps later %s work when automatic resolved cleanup is requested",
    async (kind) => {
      const repo = await repository();
      const worktrees = service();
      const source = await worktrees.create(repo);
      await worktrees.land(source.worktreePath, { request: { strategy: "preserve" } });
      await writeFile(join(source.worktreePath, "later.txt"), "not landed\n");
      if (kind === "committed") await commitAll(source.worktreePath, "later work");
      const before = (await git(source.worktreePath, "rev-parse", "HEAD")).stdout;
      await expect(worktrees.cleanupResolved(source.worktreePath)).rejects.toThrow(
        /unlanded work/i,
      );
      expect(await readFile(join(source.worktreePath, "later.txt"), "utf8")).toBe("not landed\n");
      expect((await git(source.worktreePath, "rev-parse", "HEAD")).stdout).toBe(before);
      expect((await worktrees.records())[0]?.state).toBe("landed");
      await worktrees.discard(source.worktreePath, false);
    },
  );

  it("releases the queue when an explicitly discarded worktree had a paused squash landing", async () => {
    const repo = await repository();
    const worktrees = service();
    const first = await worktrees.create(repo);
    const second = await worktrees.create(repo);
    await writeFile(join(first.worktreePath, "first.txt"), "first\n");
    await commitAll(first.worktreePath, "first");
    await writeFile(join(second.worktreePath, "second.txt"), "second\n");
    await commitAll(second.worktreePath, "second");
    expect(await worktrees.land(first.worktreePath, { request: { strategy: "squash" } })).toEqual({
      outcome: "proposal",
    });
    const next = worktrees.land(second.worktreePath, { request: { strategy: "preserve" } });
    await worktrees.discard(first.worktreePath, false);
    await expect(next).resolves.toMatchObject({ outcome: "landed" });
    expect(await readFile(join(repo, "second.txt"), "utf8")).toBe("second\n");
    await worktrees.discard(second.worktreePath, false);
  });
  it("parks automatic conflicts without blocking either repository and requires a freshly validated repair HEAD", async () => {
    const repo = await repository();
    const otherRepo = await repository();
    const worktrees = service();
    const first = await worktrees.create(repo, undefined, "conflicted");
    const second = await worktrees.create(repo, undefined, "following");
    const independent = await worktrees.create(otherRepo, undefined, "independent");
    await writeFile(join(first.worktreePath, "README.md"), "source change\n");
    await commitAll(first.worktreePath, "source change");
    const validated = (await git(first.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(repo, "README.md"), "target change\n");
    await commitAll(repo, "target change");
    await writeFile(join(second.worktreePath, "second.txt"), "second\n");
    await commitAll(second.worktreePath, "second");
    await writeFile(join(independent.worktreePath, "independent.txt"), "independent\n");
    await commitAll(independent.worktreePath, "independent");
    expect(
      await worktrees.land(first.worktreePath, {
        operationId: "automatic-a",
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).toMatchObject({ outcome: "resolving" });
    expect((await worktrees.status(first.worktreePath))?.landingState).toBeUndefined();
    expect(
      (await worktrees.records()).find((item) => item.worktreePath === first.worktreePath),
    ).toMatchObject({
      pendingStrategy: "preserve",
      pendingAutomaticLanding: true,
    });
    const conflictedContent = await readFile(join(first.worktreePath, "README.md"), "utf8");
    expect(conflictedContent).toContain("<<<<<<<");
    const results = await Promise.all(
      [second, independent].map((item) =>
        worktrees.land(item.worktreePath, { request: { strategy: "preserve" } }),
      ),
    );
    expect(results.map((item) => item.outcome)).toEqual(["landed", "landed"]);
    expect(await readFile(join(first.worktreePath, "README.md"), "utf8")).toBe(conflictedContent);
    await writeFile(join(first.worktreePath, "README.md"), "source and target repaired\n");
    await git(first.worktreePath, "add", "README.md");
    await git(first.worktreePath, "-c", "core.editor=true", "rebase", "--continue");
    await expect(
      worktrees.land(first.worktreePath, {
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).rejects.toThrow(/HEAD changed/);
    expect((await worktrees.status(first.worktreePath))?.landingState).toBeUndefined();
    const repairedHead = (await git(first.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    // B advanced main while A was repairing, but in other files. A's readiness carries over.
    const landed = await worktrees.land(first.worktreePath, {
      operationId: "fresh-a",
      request: { strategy: "preserve", expectedSourceCommit: repairedHead },
    });
    const landedHead = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    expect(landedHead).not.toBe(repairedHead);
    expect(landed).toEqual({ outcome: "landed", commit: landedHead });
    expect(await readFile(join(repo, "README.md"), "utf8")).toBe("source and target repaired\n");
    expect(await readFile(join(repo, "second.txt"), "utf8")).toBe("second\n");
    expect(
      (await worktrees.records()).find((item) => item.worktreePath === first.worktreePath)
        ?.pendingAutomaticLanding,
    ).toBeUndefined();
  });

  it.each([
    { target: "changes another file", outcome: "landed" },
    { target: "renames the file that the branch changes", outcome: "revalidation-required" },
    { target: "cannot be compared", outcome: "revalidation-required" },
    {
      target: "is unrelated, but a commit arrives in the rebase",
      outcome: "revalidation-required",
    },
  ])("after a clean rebase, answers $outcome if the target $target", async (scenario) => {
    const repo = await repository();
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    await writeFile(join(repo, "shared.txt"), lines.join("\n"));
    await commitAll(repo, "shared file");
    let sourcePath: string | undefined;
    const worktrees = service(undefined, async (cwd, args) => {
      if (scenario.target === "cannot be compared" && args[0] === "diff-tree")
        throw new Error("unreadable");
      const { stdout } = await execFileAsync("git", [...args], { cwd });
      if (scenario.target.includes("a commit arrives") && args[0] === "rebase" && sourcePath) {
        await writeFile(join(sourcePath, "unvalidated.txt"), "unvalidated\n");
        await commitAll(sourcePath, "unvalidated");
      }
      return stdout;
    });
    const source = await worktrees.create(repo);
    sourcePath = source.worktreePath;
    await writeFile(join(sourcePath, "shared.txt"), lines.with(19, "branch").join("\n"));
    await commitAll(sourcePath, "branch");
    const validated = (await git(sourcePath, "rev-parse", "HEAD")).stdout.trim();
    if (scenario.target.includes("renames")) await git(repo, "mv", "shared.txt", "moved.txt");
    else await writeFile(join(repo, "other.txt"), "target\n");
    await commitAll(repo, "target");
    const target = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    const result = await worktrees.land(sourcePath, {
      request: { strategy: "preserve", expectedSourceCommit: validated },
    });
    const rebased = (await git(sourcePath, "rev-parse", "HEAD")).stdout.trim();
    expect(rebased).not.toBe(validated);
    expect(result).toEqual({ outcome: scenario.outcome, commit: rebased });
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(
      scenario.outcome === "landed" ? rebased : target,
    );
    // Only the branch's own line, without the target's work that the rebase brought in.
    expect((await worktrees.records())[0]?.landedStats).toEqual(
      scenario.outcome === "landed" ? { additions: 1, deletions: 1 } : undefined,
    );
    await worktrees.discard(sourcePath, false);
  });

  it("allows manual landing after automatic failure without bypassing dirty source or target checks", async () => {
    const repo = await repository();
    const worktrees = service();
    const source = await worktrees.create(repo);
    await writeFile(join(source.worktreePath, "feature.txt"), "feature\n");
    await commitAll(source.worktreePath, "feature");
    const validated = (await git(source.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(repo, "personal.txt"), "unfinished target\n");
    const targetBefore = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    await expect(
      worktrees.land(source.worktreePath, {
        operationId: "failed-auto",
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).rejects.toThrow(/landing target has uncommitted changes/);
    expect((await worktrees.status(source.worktreePath))?.record.pendingAutomaticLanding).toBe(
      true,
    );
    expect((await worktrees.status(source.worktreePath))?.landingState).toBeUndefined();
    await writeFile(join(source.worktreePath, "dirty.txt"), "uncommitted source\n");
    await expect(
      worktrees.land(source.worktreePath, {
        request: { strategy: "preserve" },
      }),
    ).rejects.toThrow(/worktree has uncommitted changes/);
    await rm(join(source.worktreePath, "dirty.txt"));
    await expect(
      worktrees.land(source.worktreePath, {
        request: { strategy: "preserve" },
      }),
    ).rejects.toThrow(/landing target has uncommitted changes/);
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(targetBefore);
    expect(await readFile(join(repo, "personal.txt"), "utf8")).toBe("unfinished target\n");
    await rm(join(repo, "personal.txt"));
    expect(
      await worktrees.land(source.worktreePath, {
        operationId: "explicit-manual",
        request: { strategy: "preserve" },
      }),
    ).toMatchObject({ outcome: "landed", commit: validated });
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(validated);
    expect(
      (await worktrees.status(source.worktreePath))?.record.pendingAutomaticLanding,
    ).toBeUndefined();
    await worktrees.discard(source.worktreePath, false);
  });

  it("creates a managed worktree outside the repository on an agent branch", async () => {
    const repo = await repository();
    const record = await service().create(repo);
    expect(record.projectPath).toBe(repo);
    expect(record.branch).toMatch(/^agent\//);
    expect(record.baseBranch).toBe("main");
    expect(record.worktreePath).toContain(".cake-worktree-repo");
    expect(record.worktreePath.startsWith(repo)).toBe(false);
    expect(existsSync(join(record.worktreePath, "README.md"))).toBe(true);
  });

  it("branches from the default branch when the current checkout has a different tip", async () => {
    const repo = await repository();
    const defaultTip = (await git(repo, "rev-parse", "main")).stdout.trim();
    await git(repo, "update-ref", "refs/remotes/origin/main", defaultTip);
    await git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    await git(repo, "checkout", "-b", "unrelated-feature");
    await writeFile(join(repo, "unrelated.txt"), "unrelated\n");
    await commitAll(repo, "unrelated feature");

    const record = await service().create(repo, undefined, "default-based");

    expect(record.baseBranch).toBe("main");
    expect(record.baseCommit).toBe(defaultTip);
    expect((await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim()).toBe(defaultTip);
    expect(existsSync(join(record.worktreePath, "unrelated.txt"))).toBe(false);
  });

  it("runs project-specific creation and setup commands before returning", async () => {
    const repo = await repository();
    const record = await service().create(repo, undefined, "configured", {
      ...defaultProjectSettings(),
      worktreeCreateCommand: "git worktree add {checkoutPath} {branchName}",
      worktreeSetupCommands: "printf ready > {worktreePath}/.cake-setup",
    });

    await expect(readFile(join(record.worktreePath, ".cake-setup"), "utf8")).resolves.toBe("ready");
  });

  it("preserves the registered project path when Git resolves through a filesystem alias", async () => {
    const repo = await repository();
    const aliasRoot = await mkdtemp(join(tmpdir(), "cake-worktree-alias-"));
    directories.push(aliasRoot);
    const alias = join(aliasRoot, "project");
    await symlink(repo, alias);
    const worktrees = service();

    const record = await worktrees.create(alias, undefined, "aliased-project");

    expect(record.projectPath).toBe(alias);
    await worktrees.discard(record.worktreePath, false);
  });

  it("adds unique suffixes when the same explicit worktree name is reused", async () => {
    const repo = await repository();
    const worktrees = service();
    const first = await worktrees.create(repo, undefined, "focused-fix");
    const second = await worktrees.create(repo, undefined, "focused-fix");

    expect(first.branch).toMatch(/^agent\/focused-fix-[a-f0-9]{6}$/);
    expect(second.branch).toMatch(/^agent\/focused-fix-[a-f0-9]{6}$/);
    expect(second.branch).not.toBe(first.branch);
    expect(first.worktreePath).toMatch(/\/focused-fix-[a-f0-9]{6}$/);
    expect(second.worktreePath).toMatch(/\/focused-fix-[a-f0-9]{6}$/);
    expect(existsSync(first.worktreePath)).toBe(true);
    expect(existsSync(second.worktreePath)).toBe(true);
  });

  it("branches from the project checkout's current branch when it is the explicit base", async () => {
    const repo = await repository();
    await git(repo, "checkout", "-b", "feature-base");
    await writeFile(join(repo, "feature.txt"), "feature\n");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-m", "feature base");
    const expectedBase = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    const worktrees = service();

    const child = await worktrees.create(repo, repo, "root-child");

    expect(child.baseBranch).toBe("feature-base");
    expect(child.baseCommit).toBe(expectedBase);
    expect(child.parentWorktreePath).toBeUndefined();
    await worktrees.discard(child.worktreePath, false);
  });

  it("branches a child worktree from a landed worktree", async () => {
    const repo = await repository();
    const worktrees = service();
    const parent = await worktrees.create(repo, undefined, "landed-parent");
    await worktrees.land(parent.worktreePath, { request: { strategy: "preserve" } });

    const child = await worktrees.create(repo, parent.worktreePath, "continued-child");

    expect(child.parentWorktreePath).toBe(parent.worktreePath);
    expect(child.baseBranch).toBe(parent.branch);
    await worktrees.discard(child.worktreePath, false);
    await worktrees.discard(parent.worktreePath, false);
  });

  it("persists records across service instances", async () => {
    const repo = await repository();
    const storage = join(
      tmpdir(),
      `cake-worktree-store-${Math.random().toString(16).slice(2)}.json`,
    );
    const first = service(storage);
    const record = await first.create(repo);
    const second = service(storage);
    await expect(second.records()).resolves.toEqual([record]);
  });

  it("reports ahead, dirty, and merged state", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);

    const clean = await worktrees.status(record.worktreePath);
    // A fresh worktree points at the base commit, so its branch is contained in main.
    expect(clean).toMatchObject({ dirtyCount: 0, aheadCount: 0, behindCount: 0, merged: true });

    await writeFile(join(record.worktreePath, "feature.ts"), "export {};\n");
    await commitAll(record.worktreePath, "feature");
    const dirtyFile = join(record.worktreePath, "scratch.txt");
    await writeFile(dirtyFile, "uncommitted\n");
    const status = await worktrees.status(record.worktreePath);
    expect(status).toMatchObject({ dirtyCount: 1, aheadCount: 1, merged: false });
    await rm(dirtyFile);
  });

  it("preserves commits and their hashes when landing onto an unchanged target", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "export const a = 1;\n");
    await commitAll(record.worktreePath, "feature one");
    await writeFile(join(record.worktreePath, "feature-2.ts"), "export const b = 2;\n");
    await commitAll(record.worktreePath, "feature two");
    const worktreeHead = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();

    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "preserve" },
    });
    expect(outcome).toEqual({ outcome: "landed", commit: worktreeHead });

    const log = await git(repo, "log", "--oneline", "main");
    expect(log.stdout).toContain("feature one");
    expect(log.stdout).toContain("feature two");
    // The target had not moved, so the original commits were fast-forwarded verbatim.
    expect((await git(repo, "rev-parse", "main")).stdout.trim()).toBe(worktreeHead);
    expect(existsSync(record.worktreePath)).toBe(true);
    await expect(git(repo, "rev-parse", "--verify", record.branch)).resolves.toBeDefined();
    await expect(worktrees.records()).resolves.toEqual([
      expect.objectContaining({ worktreePath: record.worktreePath, state: "landed" }),
    ]);
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      merged: true,
      record: { state: "landed" },
    });
  });

  it("lands new commits created after the worktree was previously landed", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "export const a = 1;\n");
    await commitAll(record.worktreePath, "feature one");
    await worktrees.land(record.worktreePath, { request: { strategy: "preserve" } });

    await writeFile(join(record.worktreePath, "feature-2.ts"), "export const b = 2;\n");
    await commitAll(record.worktreePath, "feature two");
    const secondHead = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();

    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      aheadCount: 1,
      record: { state: "landed" },
    });
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toEqual({ outcome: "landed", commit: secondHead });
    expect((await git(repo, "rev-parse", "main")).stdout.trim()).toBe(secondHead);
    expect((await git(repo, "log", "-1", "--format=%s")).stdout.trim()).toBe("feature two");
  });

  it.each([
    { strategy: "preserve" as const, legacy: false },
    { strategy: "squash" as const, legacy: false },
    { strategy: "preserve" as const, legacy: true },
  ])(
    "counts and lands only later source work after a conflict-resolved target rebase ($strategy, legacy=$legacy)",
    async ({ strategy, legacy }) => {
      const repo = await repository();
      const storage = join(
        tmpdir(),
        `cake-worktree-checkpoint-${Math.random().toString(16).slice(2)}.json`,
      );
      let worktrees = service(storage);
      const parent = await worktrees.create(repo, undefined, "rebase-parent");
      const child = await worktrees.create(repo, parent.worktreePath, "landed-child");
      await writeFile(join(child.worktreePath, "README.md"), "child patch\n");
      await commitAll(child.worktreePath, "old child patch");
      await writeFile(join(child.worktreePath, "old.txt"), "old patch\n");
      await commitAll(child.worktreePath, "another old child patch");
      const landedSource = (await git(child.worktreePath, "rev-parse", "HEAD")).stdout.trim();
      await worktrees.land(child.worktreePath, {
        request: { strategy, message: "old child patches" },
      });
      expect((await worktrees.status(child.worktreePath))?.record.landedSourceCommit).toBe(
        landedSource,
      );

      await writeFile(join(repo, "README.md"), "upstream change\n");
      await commitAll(repo, "upstream");
      expect(await worktrees.rebase(parent.worktreePath)).toMatchObject({ outcome: "resolving" });
      await writeFile(
        join(parent.worktreePath, "README.md"),
        "conflict-resolved child patch with upstream change\n",
      );
      await git(parent.worktreePath, "add", "README.md");
      await git(parent.worktreePath, "-c", "core.editor=true", "rebase", "--continue");
      const rebasedTarget = (await git(parent.worktreePath, "rev-parse", "HEAD")).stdout.trim();
      expect(
        (
          await git(child.worktreePath, "rev-list", "--count", `${parent.branch}..HEAD`)
        ).stdout.trim(),
      ).toBe("2");

      if (legacy) {
        // Reopen real pre-checkpoint persisted metadata, without touching the Git histories.
        const records = (await worktrees.records()).map((entry) => {
          const next = { ...entry };
          delete next.landedSourceCommit;
          return next;
        });
        await worktrees.dispose();
        await writeFile(storage, JSON.stringify({ schemaVersion: 1, records }));
        worktrees = service(storage);
      }
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({
        aheadCount: 0,
        merged: true,
        record: { state: "landed", landedSourceCommit: landedSource },
      });
      await writeFile(join(child.worktreePath, "scratch.txt"), "dirty\n");
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({
        aheadCount: 0,
        dirtyCount: 1,
      });
      await expect(worktrees.land(child.worktreePath, { request: { strategy } })).rejects.toThrow(
        "uncommitted changes",
      );
      await rm(join(child.worktreePath, "scratch.txt"));
      await expect(worktrees.land(child.worktreePath, { request: { strategy } })).resolves.toEqual({
        outcome: "landed",
      });
      expect((await git(parent.worktreePath, "rev-parse", "HEAD")).stdout.trim()).toBe(
        rebasedTarget,
      );

      await writeFile(join(child.worktreePath, "later.txt"), "genuine later work\n");
      await commitAll(child.worktreePath, "later child patch");
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({ aheadCount: 1 });
      await expect(
        worktrees.land(child.worktreePath, { request: { strategy, message: "later child patch" } }),
      ).resolves.toMatchObject({ outcome: "landed" });
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({ aheadCount: 0 });
      expect(await readFile(join(parent.worktreePath, "README.md"), "utf8")).toBe(
        "conflict-resolved child patch with upstream change\n",
      );
      expect(await readFile(join(parent.worktreePath, "later.txt"), "utf8")).toBe(
        "genuine later work\n",
      );

      // Target-only advancement and another replay must not turn acknowledged work into new work.
      await writeFile(join(repo, "target-only.txt"), "target advancement\n");
      await commitAll(repo, "target only");
      await expect(worktrees.rebase(parent.worktreePath)).resolves.toEqual({ outcome: "rebased" });
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({ aheadCount: 0 });
      await expect(worktrees.rebase(child.worktreePath)).resolves.toEqual({ outcome: "rebased" });
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({
        aheadCount: 0,
        behindCount: 0,
      });
      await writeFile(join(child.worktreePath, "last.txt"), "another later patch\n");
      await commitAll(child.worktreePath, "last patch");
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({ aheadCount: 1 });
      await expect(
        worktrees.land(child.worktreePath, { request: { strategy, message: "last patch" } }),
      ).resolves.toMatchObject({ outcome: "landed" });
      await expect(worktrees.status(child.worktreePath)).resolves.toMatchObject({ aheadCount: 0 });
      await worktrees.discard(child.worktreePath, false);
      await worktrees.discard(parent.worktreePath, false);
    },
  );

  it("retains later work through aborted and externally continued checkpoint rebases", async () => {
    const repo = await repository();
    const storage = join(
      tmpdir(),
      `cake-worktree-rebase-checkpoint-${Math.random().toString(16).slice(2)}.json`,
    );
    let worktrees = service(storage);
    const source = await worktrees.create(repo);
    await writeFile(join(source.worktreePath, "old.txt"), "landed\n");
    await commitAll(source.worktreePath, "old patch");
    await worktrees.land(source.worktreePath, { request: { strategy: "preserve" } });
    const checkpoint = (await worktrees.status(source.worktreePath))?.record.landedSourceCommit;
    await writeFile(join(repo, "README.md"), "target change\n");
    await commitAll(repo, "target changes");
    const replayBase = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(source.worktreePath, "README.md"), "genuine later change\n");
    await commitAll(source.worktreePath, "later source change");
    await expect(worktrees.rebase(source.worktreePath)).resolves.toMatchObject({
      outcome: "resolving",
    });
    expect((await worktrees.records())[0]).toMatchObject({
      landedSourceCommit: checkpoint,
      pendingLandedSourceCommit: replayBase,
    });
    await worktrees.dispose();
    worktrees = service(storage);
    await git(source.worktreePath, "rebase", "--abort");
    await expect(worktrees.status(source.worktreePath)).resolves.toMatchObject({
      aheadCount: 1,
      record: { landedSourceCommit: checkpoint },
    });
    expect((await worktrees.records())[0]?.pendingLandedSourceCommit).toBeUndefined();
    await expect(worktrees.rebase(source.worktreePath)).resolves.toMatchObject({
      outcome: "resolving",
    });
    await writeFile(
      join(source.worktreePath, "README.md"),
      "resolved genuine later change with target\n",
    );
    await git(source.worktreePath, "add", "README.md");
    await git(source.worktreePath, "-c", "core.editor=true", "rebase", "--continue");
    await worktrees.dispose();
    worktrees = service(storage);
    await expect(worktrees.status(source.worktreePath)).resolves.toMatchObject({
      aheadCount: 1,
      record: { landedSourceCommit: replayBase },
    });
    expect((await worktrees.records())[0]?.pendingLandedSourceCommit).toBeUndefined();
    await expect(
      worktrees.land(source.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "landed" });
    await expect(worktrees.status(source.worktreePath)).resolves.toMatchObject({ aheadCount: 0 });
    expect(await readFile(join(repo, "README.md"), "utf8")).toBe(
      "resolved genuine later change with target\n",
    );
    await worktrees.discard(source.worktreePath, false);
  });

  it("rebases deterministically when the target branch advances", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "export const feature = true;\n");
    await commitAll(record.worktreePath, "feature");
    const originalHead = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(repo, "main.ts"), "export const main = true;\n");
    await commitAll(repo, "main moves");

    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({ behindCount: 1 });
    await expect(worktrees.rebase(record.worktreePath)).resolves.toEqual({ outcome: "rebased" });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({ behindCount: 0 });

    const rebasedHead = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    expect(rebasedHead).not.toBe(originalHead);
    expect((await git(record.worktreePath, "log", "--format=%s", "-2")).stdout).toBe(
      "feature\nmain moves\n",
    );
  });

  it("pauses a standalone rebase for agent conflict resolution", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "README.md"), "worktree\n");
    await commitAll(record.worktreePath, "feature");
    await writeFile(join(repo, "README.md"), "main\n");
    await commitAll(repo, "main moves");

    await expect(worktrees.rebase(record.worktreePath)).resolves.toEqual({
      outcome: "resolving",
      files: ["README.md"],
    });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({ rebasing: true });
  });

  it("replays commits on top of an advanced target when preserving", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "export const a = 1;\n");
    await commitAll(record.worktreePath, "feature");
    await writeFile(join(repo, "main.ts"), "export const main = true;\n");
    await commitAll(repo, "main moves");

    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "preserve" },
    });
    expect(outcome).toEqual({ outcome: "landed", commit: expect.any(String) });

    const log = await git(repo, "log", "--oneline", "main");
    expect(log.stdout).toContain("main moves");
    expect(log.stdout).toContain("feature");
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("squashes into one commit with an explicit message and retains the checkout", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "export const a = 1;\n");
    await commitAll(record.worktreePath, "feature");

    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "squash", message: "Squashed feature" },
    });
    expect(outcome).toEqual({ outcome: "landed", commit: expect.any(String) });

    const log = await git(repo, "log", "--oneline", "main");
    expect(log.stdout).toContain("Squashed feature");
    // The work commits are squashed into one commit on top of the base.
    const landedCommits = log.stdout.split("\n").filter((line) => line.trim().length > 0);
    expect(landedCommits.length).toBe(2);
    expect(existsSync(record.worktreePath)).toBe(true);
    await expect(git(repo, "rev-parse", "--verify", record.branch)).resolves.toBeDefined();
    await expect(worktrees.records()).resolves.toEqual([
      expect.objectContaining({ worktreePath: record.worktreePath, state: "landed" }),
    ]);
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      merged: true,
      record: { state: "landed" },
    });
  });

  it("pauses squash landing until the session agent proposes a commit message", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "export const a = 1;\n");
    await commitAll(record.worktreePath, "feature");

    await expect(
      worktrees.proposeSquashMessage({
        workspacePath: record.worktreePath,
        subject: "unsolicited",
      }),
    ).rejects.toThrow(/no worktree landing is waiting/i);

    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "proposal" });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      squashMessageReady: false,
      record: { pendingStrategy: "squash" },
    });

    // A proposal for an older branch tip must not satisfy the landing.
    await writeFile(join(record.worktreePath, "extra.ts"), "export const e = 1;\n");
    await commitAll(record.worktreePath, "extra");
    await worktrees.proposeSquashMessage({
      workspacePath: record.worktreePath,
      subject: "stale subject",
    });
    await writeFile(join(record.worktreePath, "more.ts"), "export const m = 1;\n");
    await commitAll(record.worktreePath, "more");
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "proposal" });

    await worktrees.proposeSquashMessage({
      workspacePath: record.worktreePath,
      subject: "Combined feature",
      body: "Squashed from the worktree branch.",
    });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      squashMessageReady: true,
    });
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "landed", commit: expect.any(String) });
    const message = await git(repo, "log", "-1", "--pretty=%B");
    expect(message.stdout).toContain("Combined feature");
    expect(message.stdout).toContain("Squashed from the worktree branch.");
    expect(existsSync(record.worktreePath)).toBe(true);
    const [landed] = await worktrees.records();
    expect(landed).toBeDefined();
    expect(landed!.pendingStrategy).toBeUndefined();
  });

  it("clears a pending squash proposal when the worktree is discarded", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "proposal" });

    await worktrees.discard(record.worktreePath, false);
    await expect(
      worktrees.proposeSquashMessage({
        workspacePath: record.worktreePath,
        subject: "too late",
      }),
    ).rejects.toThrow();
  });

  it("marks the worktree landed without cleanup when there is nothing ahead", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "squash" },
    });
    expect(outcome).toEqual({ outcome: "landed" });
    expect(existsSync(record.worktreePath)).toBe(true);
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      merged: true,
      record: { state: "landed" },
    });
  });

  it("refuses to land a dirty worktree or a dirty canonical checkout", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");

    await writeFile(join(record.worktreePath, "uncommitted.ts"), "x\n");
    await expect(
      worktrees.land(record.worktreePath, {
        request: { strategy: "preserve", allowDirtyTarget: true },
      }),
    ).rejects.toThrow(/uncommitted changes/i);
    await rm(join(record.worktreePath, "uncommitted.ts"));

    await writeFile(join(repo, "dirty.ts"), "x\n");
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "preserve" } }),
    ).rejects.toThrow(/landing target has uncommitted changes/i);
    await rm(join(repo, "dirty.ts"));
  });

  it("lands with dirty-target permission and preserves staged, unstaged, and untracked changes", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "feature\n");
    await commitAll(record.worktreePath, "feature");
    await writeFile(join(repo, "in-progress.ts"), "staged target change\n");
    await git(repo, "add", "in-progress.ts");
    await writeFile(join(repo, "in-progress.ts"), "unstaged target change\n");
    await writeFile(join(repo, "README.md"), "unfinished target edits\n");
    await writeFile(join(repo, "scratch.ts"), "untracked target change\n");
    const beforeStatus = (await git(repo, "status", "--porcelain")).stdout;
    const beforeIndex = (await git(repo, "diff", "--cached")).stdout;
    const beforeDiff = (await git(repo, "diff")).stdout;

    await expect(
      worktrees.land(record.worktreePath, {
        request: { strategy: "preserve", allowDirtyTarget: true },
      }),
    ).resolves.toMatchObject({ outcome: "landed" });
    await expect(readFile(join(repo, "feature.ts"), "utf8")).resolves.toBe("feature\n");
    await expect(readFile(join(repo, "in-progress.ts"), "utf8")).resolves.toBe(
      "unstaged target change\n",
    );
    await expect(readFile(join(repo, "scratch.ts"), "utf8")).resolves.toBe(
      "untracked target change\n",
    );
    expect((await git(repo, "status", "--porcelain")).stdout).toBe(beforeStatus);
    expect((await git(repo, "diff", "--cached")).stdout).toBe(beforeIndex);
    expect((await git(repo, "diff")).stdout).toBe(beforeDiff);
    expect((await git(repo, "stash", "list")).stdout).toBe("");
  });

  it.each(["tracked", "untracked"] as const)(
    "refuses to overwrite overlapping %s target changes even with dirty-target permission",
    async (kind) => {
      const repo = await repository();
      const worktrees = service();
      const record = await worktrees.create(repo);
      const file = kind === "tracked" ? "README.md" : "feature.ts";
      await writeFile(join(record.worktreePath, file), "source changes\n");
      await commitAll(record.worktreePath, "feature");
      await writeFile(join(repo, file), "unfinished target changes\n");
      const beforeHead = (await git(repo, "rev-parse", "HEAD")).stdout;
      const beforeStatus = (await git(repo, "status", "--porcelain")).stdout;

      await expect(
        worktrees.land(record.worktreePath, {
          request: { strategy: "preserve", allowDirtyTarget: true },
        }),
      ).rejects.toThrow(/would be overwritten by merge/i);

      expect(await readFile(join(repo, file), "utf8")).toBe("unfinished target changes\n");
      expect((await git(repo, "rev-parse", "HEAD")).stdout).toBe(beforeHead);
      expect((await git(repo, "status", "--porcelain")).stdout).toBe(beforeStatus);
      expect((await git(repo, "stash", "list")).stdout).toBe("");
      expect((await worktrees.records())[0]?.state).toBe("active");
    },
  );

  it("refuses to land while the canonical checkout is on another branch", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");
    await git(repo, "checkout", "-b", "exploration");
    await expect(
      worktrees.land(record.worktreePath, {
        request: { strategy: "preserve", allowDirtyTarget: true },
      }),
    ).rejects.toThrow(/back to "main"/i);
    await git(repo, "checkout", "main");
  });

  it("allows explicit manual takeover of automatic conflict intent but preserves Git and stale-HEAD checks", async () => {
    const repo = await repository();
    const worktrees = service();
    const first = await worktrees.create(repo);
    const second = await worktrees.create(repo);
    await writeFile(join(repo, "shared.txt"), "main version\n");
    await commitAll(repo, "main change");
    await writeFile(join(first.worktreePath, "shared.txt"), "source version\n");
    await commitAll(first.worktreePath, "source change");
    const validated = (await git(first.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    const target = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    await expect(
      worktrees.land(first.worktreePath, {
        operationId: "automatic-before-repair",
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).resolves.toEqual({
      outcome: "resolving",
      files: ["shared.txt"],
      repairFingerprint: expect.any(String),
    });
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(target);
    await expect(worktrees.status(first.worktreePath)).resolves.toMatchObject({
      rebasing: true,
      record: { pendingStrategy: "preserve", pendingAutomaticLanding: true },
    });
    // Explicit manual intent can take over, but cannot land unresolved conflicts.
    await expect(
      worktrees.land(first.worktreePath, {
        operationId: "manual-conflict-attempt",
        request: { strategy: "preserve" },
      }),
    ).resolves.toEqual({ outcome: "resolving", files: ["shared.txt"] });
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(target);
    expect(
      (await worktrees.status(first.worktreePath))?.record.pendingAutomaticLanding,
    ).toBeUndefined();
    // A second landing completes before the first repair, proving no retained slot.
    await writeFile(join(second.worktreePath, "second.txt"), "second\n");
    await commitAll(second.worktreePath, "second change");
    await expect(
      worktrees.land(second.worktreePath, {
        request: { strategy: "preserve" },
      }),
    ).resolves.toMatchObject({ outcome: "landed" });
    await writeFile(join(first.worktreePath, "shared.txt"), "resolved version\n");
    await git(first.worktreePath, "add", "-A");
    await execFileAsync("git", ["rebase", "--continue"], {
      cwd: first.worktreePath,
      env: { ...process.env, GIT_EDITOR: "true" },
    });
    await git(first.worktreePath, "rebase", "main");
    const repaired = (await git(first.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    expect(repaired).not.toBe(validated);
    // Automatic authority still cannot reuse the pre-repair HEAD.
    await expect(
      worktrees.land(first.worktreePath, {
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).rejects.toThrow(/readiness is stale/);
    await expect(
      worktrees.land(first.worktreePath, {
        operationId: "explicit-manual-retry",
        request: { strategy: "preserve" },
      }),
    ).resolves.toMatchObject({ outcome: "landed", commit: repaired });
    expect(await readFile(join(repo, "shared.txt"), "utf8")).toBe("resolved version\n");
    expect(
      (await worktrees.records()).find((item) => item.worktreePath === first.worktreePath),
    ).not.toHaveProperty("pendingAutomaticLanding");
  });

  it("identifies recurring automatic conflicts by content, not rewritten commit IDs, while main and content changes make progress", async () => {
    const repo = await repository();
    const worktrees = service();
    const source = await worktrees.create(repo);
    await writeFile(join(source.worktreePath, "README.md"), "source version\n");
    await commitAll(source.worktreePath, "source change");
    await writeFile(join(repo, "README.md"), "main version\n");
    await commitAll(repo, "main change");
    const fingerprints: string[] = [];
    const heads: string[] = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      const validated = (await git(source.worktreePath, "rev-parse", "HEAD")).stdout.trim();
      heads.push(validated);
      const target = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
      const outcome = await worktrees.land(source.worktreePath, {
        request: { strategy: "preserve", expectedSourceCommit: validated },
      });
      expect(outcome).toMatchObject({ outcome: "resolving", files: ["README.md"] });
      if (outcome.outcome !== "resolving" || !outcome.repairFingerprint)
        throw new Error("Automatic conflict must include its Git progress identity");
      fingerprints.push(outcome.repairFingerprint);
      expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(target);
      await git(source.worktreePath, "rebase", "--abort");
      if (attempt === 0)
        await git(source.worktreePath, "commit", "--allow-empty", "-m", "no content progress");
      if (attempt === 1) await git(repo, "commit", "--allow-empty", "-m", "main advances");
      if (attempt === 2) {
        await writeFile(join(source.worktreePath, "repair.txt"), "real content progress\n");
        await commitAll(source.worktreePath, "repair changes content");
      }
    }
    expect(heads[1]).not.toBe(heads[0]);
    expect(fingerprints[1]).toBe(fingerprints[0]);
    expect(fingerprints[2]).not.toBe(fingerprints[1]);
    expect(fingerprints[3]).not.toBe(fingerprints[2]);
    await worktrees.discard(source.worktreePath, false);
  });

  it("lands unchanged validated HEAD without a revalidation or conflict outcome", async () => {
    const repo = await repository();
    const worktrees = service();
    const source = await worktrees.create(repo);
    await writeFile(join(source.worktreePath, "feature.txt"), "feature\n");
    await commitAll(source.worktreePath, "feature");
    const validated = (await git(source.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    expect(
      await worktrees.land(source.worktreePath, {
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).toEqual({ outcome: "landed", commit: validated });
    expect((await git(source.worktreePath, "rev-parse", "HEAD")).stdout.trim()).toBe(validated);
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(validated);
  });

  it("hands a clean automatic rebase onto a shared file back for validation before touching the target", async () => {
    const repo = await repository();
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    await writeFile(join(repo, "shared.txt"), lines.join("\n"));
    await commitAll(repo, "shared file");
    const worktrees = service();
    const source = await worktrees.create(repo);
    await writeFile(join(source.worktreePath, "feature.txt"), "feature\n");
    await writeFile(join(source.worktreePath, "shared.txt"), lines.with(19, "source").join("\n"));
    await commitAll(source.worktreePath, "source change");
    const validated = (await git(source.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    await writeFile(join(repo, "shared.txt"), lines.with(0, "upstream").join("\n"));
    await commitAll(repo, "upstream change");
    const target = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
    const outcome = await worktrees.land(source.worktreePath, {
      request: { strategy: "preserve", expectedSourceCommit: validated },
    });
    const rebased = (await git(source.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    expect(outcome).toEqual({ outcome: "revalidation-required", commit: rebased });
    expect(
      (await git(source.worktreePath, "diff", "--name-only", "--diff-filter=U")).stdout.trim(),
    ).toBe("");
    expect((await worktrees.status(source.worktreePath))?.rebasing).toBe(false);
    await expect(
      worktrees.land(source.worktreePath, {
        request: { strategy: "preserve", expectedSourceCommit: validated },
      }),
    ).rejects.toThrow(/readiness is stale/);
    expect(rebased).not.toBe(validated);
    expect((await git(repo, "rev-parse", "HEAD")).stdout.trim()).toBe(target);
    expect(existsSync(join(repo, "feature.txt"))).toBe(false);
    await expect(
      worktrees.land(source.worktreePath, {
        request: { strategy: "preserve", expectedSourceCommit: rebased },
      }),
    ).resolves.toMatchObject({ outcome: "landed", commit: rebased });
  });

  it("pauses on rebase conflicts for preserve landing and lands after the agent resolves them", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);

    await writeFile(join(repo, "shared.txt"), "main version\n");
    await commitAll(repo, "main change");

    await writeFile(join(record.worktreePath, "shared.txt"), "worktree version\n");
    await commitAll(record.worktreePath, "worktree change");

    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "preserve" },
    });
    expect(outcome).toEqual({ outcome: "resolving", files: ["shared.txt"] });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      rebasing: true,
      merging: false,
      record: { pendingStrategy: "preserve" },
    });

    // The agent resolves the conflict and continues the rebase without opening an editor.
    await writeFile(join(record.worktreePath, "shared.txt"), "resolved version\n");
    await execFileAsync("git", ["add", "-A"], { cwd: record.worktreePath });
    await execFileAsync("git", ["rebase", "--continue"], {
      cwd: record.worktreePath,
      env: { ...process.env, GIT_EDITOR: "true" },
    });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      rebasing: false,
      dirtyCount: 0,
    });

    const second = await worktrees.land(record.worktreePath, {
      request: { strategy: "preserve" },
    });
    expect(second).toEqual({ outcome: "landed", commit: expect.any(String) });
    expect(await readFileText(join(repo, "shared.txt"))).toBe("resolved version\n");
    const log = await git(repo, "log", "--oneline", "main");
    expect(log.stdout).toContain("worktree change");
    expect(existsSync(record.worktreePath)).toBe(true);
    const [landed] = await worktrees.records();
    expect(landed).toBeDefined();
    expect(landed!.pendingStrategy).toBeUndefined();
  });

  it("pauses squash landing on conflicts, then lands after the agent resolves and proposes", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);

    await writeFile(join(repo, "shared.txt"), "main version\n");
    await commitAll(repo, "main change");

    await writeFile(join(record.worktreePath, "shared.txt"), "worktree version\n");
    await commitAll(record.worktreePath, "worktree change");

    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "squash" },
    });
    expect(outcome.outcome).toBe("resolving");
    if (outcome.outcome === "resolving") expect(outcome.files).toContain("shared.txt");
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      merging: true,
      rebasing: false,
      squashMessageReady: false,
      record: { pendingStrategy: "squash" },
    });

    // Proposing before the merge is completed is rejected so the message
    // always describes the resolved result.
    await expect(
      worktrees.proposeSquashMessage({ workspacePath: record.worktreePath, subject: "early" }),
    ).rejects.toThrow(/in-progress merge/i);

    // The agent resolves the conflict, commits the temporary merge, and proposes the message.
    await writeFile(join(record.worktreePath, "shared.txt"), "resolved version\n");
    await commitAll(record.worktreePath, "merge");
    await worktrees.proposeSquashMessage({
      workspacePath: record.worktreePath,
      subject: "Combined worktree change",
    });

    const second = await worktrees.land(record.worktreePath, {
      request: { strategy: "squash" },
    });
    expect(second).toEqual({ outcome: "landed", commit: expect.any(String) });
    expect(await readFileText(join(repo, "shared.txt"))).toBe("resolved version\n");
    const message = await git(repo, "log", "-1", "--pretty=%B");
    expect(message.stdout).toContain("Combined worktree change");
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("keeps the landing target clean when an explicit squash message hits conflicts", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);

    await writeFile(join(repo, "shared.txt"), "main version\n");
    await commitAll(repo, "main change");
    await writeFile(join(record.worktreePath, "shared.txt"), "worktree version\n");
    await commitAll(record.worktreePath, "worktree change");

    const outcome = await worktrees.land(record.worktreePath, {
      request: { strategy: "squash", message: "user message" },
    });
    expect(outcome.outcome).toBe("resolving");
    // The conflicted squash must never run against the target checkout.
    expect((await git(repo, "status", "--porcelain")).stdout.trim()).toBe("");

    // The agent resolves, but the explicit message was bound to the
    // pre-resolution tip, so landing re-asks for a proposal that describes the
    // resolved result.
    await writeFile(join(record.worktreePath, "shared.txt"), "resolved version\n");
    await commitAll(record.worktreePath, "merge");
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "proposal" });

    await worktrees.proposeSquashMessage({
      workspacePath: record.worktreePath,
      subject: "Resolved combined change",
    });
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "landed", commit: expect.any(String) });
    await expect(git(repo, "log", "-1", "--pretty=%B")).resolves.toMatchObject({
      stdout: expect.stringContaining("Resolved combined change"),
    });
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("re-pauses for resolution instead of squashing when the target moves after the proposal", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);

    await writeFile(join(repo, "shared.txt"), "main version\n");
    await commitAll(repo, "main change");
    await writeFile(join(record.worktreePath, "shared.txt"), "worktree version\n");
    await commitAll(record.worktreePath, "worktree change");

    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toMatchObject({ outcome: "resolving" });
    await writeFile(join(record.worktreePath, "shared.txt"), "resolved version\n");
    await commitAll(record.worktreePath, "merge");
    await worktrees.proposeSquashMessage({
      workspacePath: record.worktreePath,
      subject: "First proposal",
    });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      squashMessageReady: true,
    });

    // The target advances with a conflicting commit after the proposal.
    await writeFile(join(repo, "shared.txt"), "rival main version\n");
    await commitAll(repo, "rival main change");

    // The stale proposal must not be squashed into the moved target.
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toMatchObject({ outcome: "resolving" });
    expect((await git(repo, "status", "--porcelain")).stdout.trim()).toBe("");

    // Resolving against the new target tip completes the landing.
    await writeFile(join(record.worktreePath, "shared.txt"), "final version\n");
    await commitAll(record.worktreePath, "second merge");
    await worktrees.proposeSquashMessage({
      workspacePath: record.worktreePath,
      subject: "Final proposal",
    });
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toEqual({ outcome: "landed", commit: expect.any(String) });
    expect(await readFileText(join(repo, "shared.txt"))).toBe("final version\n");
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("resumes resolving instead of failing when a landing is retried mid-rebase", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);

    await writeFile(join(repo, "shared.txt"), "main version\n");
    await commitAll(repo, "main change");
    await writeFile(join(record.worktreePath, "shared.txt"), "worktree version\n");
    await commitAll(record.worktreePath, "worktree change");

    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "resolving" });

    // Retrying either strategy while the rebase is paused resumes resolution
    // instead of failing on the dirty mid-rebase worktree.
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "resolving" });
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "squash" } }),
    ).resolves.toMatchObject({ outcome: "resolving" });

    // Finishing the rebase lets the preserve landing complete.
    await writeFile(join(record.worktreePath, "shared.txt"), "resolved version\n");
    await execFileAsync("git", ["add", "-A"], { cwd: record.worktreePath });
    await execFileAsync("git", ["rebase", "--continue"], {
      cwd: record.worktreePath,
      env: { ...process.env, GIT_EDITOR: "true" },
    });
    await expect(
      worktrees.land(record.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toEqual({ outcome: "landed", commit: expect.any(String) });
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("discards a landed worktree during explicit cleanup", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");
    await worktrees.land(record.worktreePath, { request: { strategy: "preserve" } });

    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      record: { state: "landed" },
    });
    await worktrees.discard(record.worktreePath, false);

    expect(existsSync(record.worktreePath)).toBe(false);
    await expect(git(repo, "rev-parse", "--verify", record.branch)).rejects.toThrow();
    await expect(worktrees.status(record.worktreePath)).resolves.toBeUndefined();
  });

  it("removes a resolved landed worktree and recreates it when restored", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");
    await worktrees.land(record.worktreePath, { request: { strategy: "preserve" } });

    await worktrees.cleanupResolved(record.worktreePath);

    expect(existsSync(record.worktreePath)).toBe(false);
    await expect(git(repo, "rev-parse", "--verify", record.branch)).rejects.toThrow();
    await expect(worktrees.records()).resolves.toEqual([
      expect.objectContaining({ worktreePath: record.worktreePath, state: "resolved" }),
    ]);

    await expect(worktrees.restoreResolved(record.worktreePath)).resolves.toMatchObject({
      state: "landed",
    });
    await expect(worktrees.status(record.worktreePath)).resolves.toMatchObject({
      record: { state: "landed" },
      merged: true,
    });
    expect(existsSync(record.worktreePath)).toBe(true);
    await expect(
      git(record.worktreePath, "rev-parse", "--abbrev-ref", "HEAD"),
    ).resolves.toMatchObject({ stdout: expect.stringContaining(record.branch) });
  });

  it.each(["replayed", "newer", "reverted", "ignored"] as const)(
    "uses conservative, restorable legacy retirement after target replay: %s",
    async (scenario) => {
      const repo = await repository();
      const storage = join(repo, ".git", "legacy-worktrees.json");
      const original = service(storage);
      const record = await original.create(repo);
      await writeFile(join(record.worktreePath, "feature.ts"), "function example() {}\n");
      await commitAll(record.worktreePath, "original source");
      const source = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();
      await writeFile(join(repo, "upstream.txt"), "unrelated upstream\n");
      await commitAll(repo, "upstream");
      await git(repo, "cherry-pick", source);
      const target = (await git(repo, "rev-parse", "HEAD")).stdout.trim();
      expect(target).not.toBe(source);
      await git(repo, "reflog", "expire", "--expire=now", "--all");
      expect((await git(repo, "reflog", "show", "main")).stdout).toBe("");
      expect((await git(repo, "cherry", "main", record.branch)).stdout.trim()).toBe(`- ${source}`);
      await original.dispose();
      // Reproduce the old catalog: landing classification but no source or target.
      const legacy = { ...record, state: "landed" };
      await writeFile(storage, JSON.stringify({ schemaVersion: 1, records: [legacy] }));
      if (scenario === "newer") {
        await writeFile(join(record.worktreePath, "later.txt"), "unlanded\n");
        await commitAll(record.worktreePath, "unlanded local work");
      }
      if (scenario === "reverted") {
        await git(repo, "revert", "--no-edit", target);
        expect((await git(repo, "cherry", "main", record.branch)).stdout.trim()).toBe(
          `- ${source}`,
        );
      }
      if (scenario === "ignored") {
        await writeFile(join(repo, ".git", "info", "exclude"), "personal.cache\n");
        await writeFile(
          join(record.worktreePath, "personal.cache"),
          "irreplaceable ignored data\n",
        );
      }
      const worktrees = service(storage);
      const tip = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();
      if (scenario !== "replayed") {
        await expect(worktrees.cleanupResolved(record.worktreePath)).rejects.toMatchObject({
          retentionKind: scenario === "ignored" ? "protected" : "ambiguous",
        });
        expect(existsSync(record.worktreePath)).toBe(true);
        expect(await worktrees.records()).toEqual([legacy]);
        expect((await git(repo, "rev-parse", record.branch)).stdout.trim()).toBe(tip);
        if (scenario === "ignored")
          expect(await readFile(join(record.worktreePath, "personal.cache"), "utf8")).toBe(
            "irreplaceable ignored data\n",
          );
        return;
      }
      // Ordinary status must not persist the obsolete fork as a landing checkpoint.
      expect(
        (await worktrees.status(record.worktreePath))?.record.landedSourceCommit,
      ).toBeUndefined();
      await expect(worktrees.cleanupResolved(record.worktreePath)).resolves.toBe(true);
      expect(existsSync(record.worktreePath)).toBe(false);
      const [retired] = await worktrees.records();
      expect(retired).toMatchObject({ state: "resolved", resolvedFrom: "landed" });
      expect(retired?.landedSourceCommit).toBeUndefined();
      expect((await git(repo, "rev-parse", record.branch)).stdout.trim()).toBe(source);
      await expect(worktrees.cleanupResolved(record.worktreePath)).resolves.toBe(false);
      await worktrees.restoreResolved(record.worktreePath);
      expect((await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim()).toBe(source);
    },
  );

  describe("a landed checkout with output from the project's tools", () => {
    /** Landed, with every generated item. `node_modules` is a link to the main checkout's. */
    const landedWithOutput = async () => {
      const repo = await repository();
      await writeFile(
        join(repo, ".gitignore"),
        "node_modules\nout/\ntest-results/\n.visual-captures/\n.vitest-cache/\n.env\n*.log\n.r-state-tree*-inspector.json\n.r-state-tree*-inspector.json.*\n",
      );
      await commitAll(repo, "ignore output");
      await mkdir(join(repo, "node_modules", "package"), { recursive: true });
      await writeFile(join(repo, "node_modules", "package", "index.js"), "installed\n");
      const outside = await mkdtemp(join(tmpdir(), "cake-worktree-outside-"));
      directories.push(outside);
      await writeFile(join(outside, "kept.txt"), "not generated\n");
      const worktrees = service();
      const { worktreePath, branch } = await worktrees.create(repo);
      await writeFile(join(worktreePath, "feature.ts"), "feature\n");
      await commitAll(worktreePath, "feature");
      await expect(
        worktrees.land(worktreePath, { request: { strategy: "preserve" } }),
      ).resolves.toMatchObject({ outcome: "landed" });
      for (const folder of ["out", "test-results", ".visual-captures", ".vitest-cache"]) {
        await mkdir(join(worktreePath, folder, "nested"), { recursive: true });
        await writeFile(join(worktreePath, folder, "nested", "file"), "generated\n");
      }
      await symlink(outside, join(worktreePath, "out", "linked"));
      await symlink(join(repo, "node_modules"), join(worktreePath, "node_modules"));
      return { repo, outside, worktrees, worktreePath, branch };
    };

    it("is removed without following any symlink", async () => {
      const { repo, outside, worktrees, worktreePath } = await landedWithOutput();
      await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(true);
      expect(existsSync(worktreePath)).toBe(false);
      expect(await readFile(join(repo, "node_modules", "package", "index.js"), "utf8")).toBe(
        "installed\n",
      );
      expect(await readFile(join(outside, "kept.txt"), "utf8")).toBe("not generated\n");
    });

    it("is removed with an installed node_modules folder", async () => {
      const { worktrees, worktreePath } = await landedWithOutput();
      await rm(join(worktreePath, "node_modules"));
      await mkdir(join(worktreePath, "node_modules", "package"), { recursive: true });
      await writeFile(join(worktreePath, "node_modules", "package", "index.js"), "installed\n");
      await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(true);
      expect(existsSync(worktreePath)).toBe(false);
    });

    it("is removed with the inspector records of a killed dev server", async () => {
      const { worktrees, worktreePath } = await landedWithOutput();
      for (const name of [
        ".r-state-tree-inspector.json",
        ".r-state-tree-browser-inspector.json",
        `.r-state-tree-inspector.json.${randomUUID()}.tmp`,
      ])
        await writeFile(join(worktreePath, name), "{}\n");
      await expect(worktrees.cleanupResolved(worktreePath)).resolves.toBe(true);
      expect(existsSync(worktreePath)).toBe(false);
    });

    it.each([
      {
        name: "an inspector record and an ignored .env",
        add: async (path: string) => {
          await writeFile(join(path, ".r-state-tree-inspector.json"), "{}\n");
          await writeFile(join(path, ".env"), "SECRET=1\n");
        },
        message: /ignored files that Cake does not delete: \.env\./,
      },
      {
        name: "an inspector record that is not at the root",
        add: async (path: string) => {
          await mkdir(join(path, "packages"));
          await writeFile(join(path, "packages", "tracked"), "tracked\n");
          await commitAll(path, "track package");
          await writeFile(join(path, "packages", ".r-state-tree-inspector.json"), "{}\n");
        },
        message: /does not delete: packages\/\.r-state-tree-inspector\.json\./,
      },
      {
        name: "an ignored file with a name like an inspector record",
        add: (path: string) => writeFile(join(path, ".r-state-tree-inspector.json.bak"), "mine\n"),
        message: /does not delete: \.r-state-tree-inspector\.json\.bak\./,
      },
      {
        name: "an ignored .env",
        add: (path: string) => writeFile(join(path, ".env"), "SECRET=1\n"),
        message: /ignored files that Cake does not delete: \.env\./,
      },
      {
        name: "a generated folder that is not at the root",
        add: async (path: string) => {
          await mkdir(join(path, "packages", "app", "node_modules"), { recursive: true });
          await writeFile(join(path, "packages", "app", "node_modules", "file"), "");
        },
        message: /does not delete: packages\/app\/node_modules\/\./,
      },
      {
        name: "an ignored file in a folder that Git also tracks",
        add: async (path: string) => {
          await rm(join(path, "out"), { recursive: true });
          await mkdir(join(path, "out"));
          await writeFile(join(path, "out", "tracked"), "tracked\n");
          await git(path, "add", "-f", "out/tracked");
          await git(path, "commit", "-m", "track output");
          await writeFile(join(path, "out", ".env"), "SECRET=1\n");
        },
        message: /does not delete: out\/\.env\./,
      },
      {
        name: "an ignored file with the name of a generated folder",
        add: async (path: string) => {
          await rm(join(path, "node_modules"));
          await writeFile(join(path, "node_modules"), "not a folder\n");
        },
        message: /does not delete: node_modules\./,
      },
      {
        name: "an untracked file",
        add: (path: string) => writeFile(join(path, "new file.ts"), "unsaved\n"),
        message: /unlanded work \(local changes or untracked files\): new file\.ts\./,
      },
      {
        name: "a changed file",
        add: (path: string) => writeFile(join(path, "feature.ts"), "changed\n"),
        message: /unlanded work \(local changes or untracked files\): feature\.ts\./,
      },
      {
        name: "an unlanded commit",
        add: async (path: string) => {
          await writeFile(join(path, "later.ts"), "later\n");
          await commitAll(path, "later");
        },
        message: /unlanded work \(commits beyond its landing checkpoint\)/,
      },
    ])("is kept with everything in it when it also has $name", async ({ add, message }) => {
      const { worktrees, worktreePath } = await landedWithOutput();
      await add(worktreePath);
      await expect(worktrees.cleanupResolved(worktreePath)).rejects.toMatchObject({
        retentionKind: "protected",
        message: expect.stringMatching(message),
      });
      expect(existsSync(join(worktreePath, "feature.ts"))).toBe(true);
      expect(existsSync(join(worktreePath, ".visual-captures", "nested", "file"))).toBe(true);
      expect(existsSync(join(worktreePath, ".vitest-cache", "nested", "file"))).toBe(true);
    });
  });

  it("does not retire a squash-landed checkout after its target loses the confirmed commit", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "feature\n");
    await commitAll(record.worktreePath, "feature");
    const result = await worktrees.land(record.worktreePath, {
      request: { strategy: "squash", message: "landed" },
    });
    expect(result).toMatchObject({ outcome: "landed", commit: expect.any(String) });
    const [landed] = await worktrees.records();
    expect(landed?.landedTargetCommit).toBe((await git(repo, "rev-parse", "HEAD")).stdout.trim());
    await git(repo, "reset", "--hard", "HEAD^");
    await expect(worktrees.cleanupResolved(record.worktreePath)).rejects.toMatchObject({
      retentionKind: "protected",
      message: expect.stringMatching(/no longer contains the confirmed landing/),
    });
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("reconciles an interrupted removal after restart without repeating it or deleting the retained branch", async () => {
    const repo = await repository();
    const storage = join(repo, ".git", "interrupted-worktrees.json");
    let removals = 0;
    const first = service(storage, async (cwd, args) => {
      const result = await git(cwd, ...args);
      if (args[0] === "worktree" && args[1] === "remove") {
        removals++;
        throw new Error("interrupted after Git removed the checkout");
      }
      return result.stdout;
    });
    const record = await first.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "feature\n");
    await commitAll(record.worktreePath, "feature");
    const sha = (await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim();
    await first.land(record.worktreePath, {
      operationId: "auto-landing",
      request: { strategy: "preserve", automaticSessionId: "owner", expectedSourceCommit: sha },
    });
    await expect(first.cleanupResolved(record.worktreePath)).rejects.toThrow(
      /interrupted after Git/,
    );
    expect(existsSync(record.worktreePath)).toBe(false);
    await first.status(record.worktreePath); // A catalog refresh must not erase the retry evidence.
    expect(await first.records()).toMatchObject([{ state: "landed", retiringSourceCommit: sha }]);
    await first.dispose();
    const second = service(storage, async (cwd, args) => {
      if (args[0] === "worktree" && args[1] === "remove") removals++;
      return (await git(cwd, ...args)).stdout;
    });
    await expect(second.cleanupResolved(record.worktreePath)).resolves.toBe(true);
    expect(await second.records()).toMatchObject([
      {
        state: "resolved",
        resolvedFrom: "landed",
        automaticLandingReceipt: { commit: sha, operationId: "auto-landing" },
      },
    ]);
    expect((await second.records())[0]?.retiringSourceCommit).toBeUndefined();
    await expect(second.cleanupResolved(record.worktreePath)).resolves.toBe(false);
    expect(removals).toBe(1);
    expect((await git(repo, "rev-parse", record.branch)).stdout.trim()).toBe(sha);
    await second.restoreResolved(record.worktreePath);
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("does not delete a newer branch ref written after checkout removal", async () => {
    const repo = await repository();
    let branch: string | undefined;
    let later: string | undefined;
    const worktrees = service(undefined, async (cwd, args) => {
      const result = await git(cwd, ...args);
      if (branch && args[0] === "worktree" && args[1] === "remove") {
        const tree = (await git(repo, "rev-parse", "HEAD^{tree}")).stdout.trim();
        later = (
          await git(repo, "commit-tree", tree, "-p", "HEAD", "-m", "new commit during removal")
        ).stdout.trim();
        await git(repo, "update-ref", `refs/heads/${branch}`, later);
      }
      return result.stdout;
    });
    const record = await worktrees.create(repo);
    branch = record.branch;
    await worktrees.land(record.worktreePath, { request: { strategy: "preserve" } });
    await expect(worktrees.cleanupResolved(record.worktreePath)).resolves.toBe(true);
    expect(later).toBeDefined();
    expect((await git(repo, "rev-parse", record.branch)).stdout.trim()).toBe(later);
    await worktrees.restoreResolved(record.worktreePath);
    expect((await git(record.worktreePath, "rev-parse", "HEAD")).stdout.trim()).toBe(later);
  });

  it("protects a clean checkout during a Git operation and retires it after that operation ends", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await worktrees.land(record.worktreePath, { request: { strategy: "preserve" } });
    await git(record.worktreePath, "bisect", "start");
    await expect(worktrees.cleanupResolved(record.worktreePath)).rejects.toMatchObject({
      retentionKind: "protected",
      message: expect.stringMatching(/BISECT_START/),
    });
    expect(existsSync(record.worktreePath)).toBe(true);
    await git(record.worktreePath, "bisect", "reset");
    await expect(worktrees.cleanupResolved(record.worktreePath)).resolves.toBe(true);
  });

  it("restores a worktree when restoration is requested during resolved cleanup", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");
    await worktrees.land(record.worktreePath, { request: { strategy: "preserve" } });

    const cleanup = worktrees.cleanupResolved(record.worktreePath);
    const restoration = worktrees.restoreResolved(record.worktreePath);

    await cleanup;
    await expect(restoration).resolves.toMatchObject({ state: "landed" });
    expect(existsSync(record.worktreePath)).toBe(true);
  });

  it("discards the worktree and optionally keeps the branch", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await writeFile(join(record.worktreePath, "feature.ts"), "x\n");
    await commitAll(record.worktreePath, "feature");

    await worktrees.discard(record.worktreePath, true);
    expect(existsSync(record.worktreePath)).toBe(false);
    await expect(git(repo, "rev-parse", "--verify", record.branch)).resolves.toMatchObject({
      stdout: expect.any(String),
    });
    await expect(worktrees.records()).resolves.toEqual([
      expect.objectContaining({ worktreePath: record.worktreePath, state: "discarded" }),
    ]);
  });

  it("allows multiple concurrent worktrees per repository", async () => {
    const repo = await repository();
    const worktrees = service();
    const first = await worktrees.create(repo);
    const second = await worktrees.create(repo);

    expect(first.worktreePath).not.toBe(second.worktreePath);
    expect(first.branch).not.toBe(second.branch);
    await expect(worktrees.records()).resolves.toHaveLength(2);
    expect(existsSync(join(first.worktreePath, "README.md"))).toBe(true);
    expect(existsSync(join(second.worktreePath, "README.md"))).toBe(true);

    // Each worktree is tracked independently.
    await writeFile(join(first.worktreePath, "feature.ts"), "export {};\n");
    await commitAll(first.worktreePath, "first");
    const firstStatus = await worktrees.status(first.worktreePath);
    const secondStatus = await worktrees.status(second.worktreePath);
    expect(firstStatus).toMatchObject({ aheadCount: 1 });
    expect(secondStatus).toMatchObject({ aheadCount: 0 });
  });

  it("creates a branch-off worktree from another worktree's tip", async () => {
    const repo = await repository();
    const worktrees = service();
    const first = await worktrees.create(repo);
    await writeFile(join(first.worktreePath, "feature.ts"), "export {};\n");
    await commitAll(first.worktreePath, "feature");
    const parentTip = (await git(first.worktreePath, "rev-parse", "HEAD")).stdout.trim();

    const forked = await worktrees.createBranchOff(first.worktreePath);
    expect(forked.projectPath).toBe(first.projectPath);
    expect(forked.baseCommit).toBe(parentTip);
    expect(forked.baseBranch).toBe(first.branch);
    expect(forked.parentWorktreePath).toBe(first.worktreePath);
    expect(forked.branch).not.toBe(first.branch);
    // The branch-off starts at the source worktree's tip, so its file state matches.
    expect(existsSync(join(forked.worktreePath, "feature.ts"))).toBe(true);

    await expect(worktrees.records()).resolves.toHaveLength(2);
    const status = await worktrees.status(forked.worktreePath);
    expect(status).toMatchObject({ aheadCount: 0, dirtyCount: 0 });
  });

  it("lands a parent while a stacked child remains active, then lands later child work", async () => {
    const repo = await repository();
    const worktrees = service();
    const parent = await worktrees.create(repo);
    await writeFile(join(parent.worktreePath, "parent.ts"), "parent\n");
    await commitAll(parent.worktreePath, "parent");
    const child = await worktrees.create(repo, parent.worktreePath);
    await writeFile(join(child.worktreePath, "child.ts"), "child\n");
    await commitAll(child.worktreePath, "child");

    await expect(
      worktrees.land(parent.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "landed" });
    expect(existsSync(join(repo, "parent.ts"))).toBe(true);
    expect(existsSync(join(repo, "child.ts"))).toBe(false);

    await expect(
      worktrees.land(child.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "landed" });
    expect(existsSync(join(parent.worktreePath, "child.ts"))).toBe(true);
    expect(existsSync(join(repo, "child.ts"))).toBe(false);

    await expect(
      worktrees.land(parent.worktreePath, { request: { strategy: "preserve" } }),
    ).resolves.toMatchObject({ outcome: "landed" });
    expect(existsSync(join(repo, "child.ts"))).toBe(true);
  });

  it("marks worktree directories deleted outside Cake as missing", async () => {
    const repo = await repository();
    const worktrees = service();
    const record = await worktrees.create(repo);
    await rm(record.worktreePath, { recursive: true, force: true });

    await expect(worktrees.status(record.worktreePath)).resolves.toBeUndefined();
    await expect(worktrees.records()).resolves.toEqual([
      expect.objectContaining({ worktreePath: record.worktreePath, state: "missing" }),
    ]);
    // Git's stale worktree metadata is reconciled so new worktrees keep working.
    const next = await worktrees.create(repo);
    expect(existsSync(join(next.worktreePath, "README.md"))).toBe(true);
  });
});

async function readFileText(path: string) {
  return readFile(path, "utf8");
}
