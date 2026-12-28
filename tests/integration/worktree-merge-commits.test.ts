import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, SubscriptionRef } from "effect";
import { afterEach, expect, it } from "vitest";
import * as worktreeMerges from "../../src/domain/worktrees/worktreeMerges";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeSessionFamilyStorage } from "../helpers/fakes/sessionFamilyStorage";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const commit = (cwd: string, message: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", message);
};
const read = (cwd: string, file: string) => readFileSync(join(cwd, file), "utf8");

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "cake-merge-commits-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "cake@example.test");
  git(root, "config", "user.name", "Cake Test");
  commit(root, "Base", { "shared.txt": "base\n" });
  const worktrees: TestWorktreeService = makeTestWorktreeService(
    join(root, ".git", "cake-worktrees.json"),
  );
  cleanups.push(() => worktrees.dispose());
  const { worktreePath } = await worktrees.create(root);
  return { root, worktrees, worktreePath };
}

/** Merges main into the branch, as an agent does by hand. `fixes` exist only in the merge commit. */
function mergeMain(worktreePath: string, fixes: Record<string, string>) {
  try {
    git(worktreePath, "merge", "-q", "--no-commit", "--no-ff", "main");
  } catch {
    // The fixes resolve the conflict.
  }
  commit(worktreePath, "Merge main", fixes);
}

const situations = {
  "an extra fix": (root: string, worktreePath: string) => {
    commit(worktreePath, "Work", { "work.txt": "work\n" });
    commit(root, "Main", { "main.txt": "main\n" });
    mergeMain(worktreePath, { "fix.txt": "fix\n" });
  },
  "a conflict fix": (root: string, worktreePath: string) => {
    commit(worktreePath, "Work", { "shared.txt": "work\n" });
    commit(root, "Main", { "shared.txt": "main\n" });
    mergeMain(worktreePath, { "shared.txt": "main and work\n", "fix.txt": "fix\n" });
  },
};

for (const [situation, prepare] of Object.entries(situations))
  for (const action of ["merge", "squash after an earlier merge", "rebase"] as const)
    it(`${action} stops without touching a branch whose merge commit holds ${situation}`, async () => {
      const { root, worktrees, worktreePath } = await setup();
      if (action === "squash after an earlier merge") {
        commit(worktreePath, "Earlier", { "earlier.txt": "earlier\n" });
        await worktrees.land(worktreePath, { request: { strategy: "preserve" } });
      }
      prepare(root, worktreePath);
      commit(root, "Later", { "later.txt": "later\n" });
      const source = git(worktreePath, "rev-parse", "HEAD");
      const target = git(root, "rev-parse", "HEAD");
      const run = () =>
        action === "rebase"
          ? worktrees.rebase(worktreePath)
          : worktrees.land(worktreePath, {
              request:
                action === "merge"
                  ? { strategy: "preserve" }
                  : { strategy: "squash", message: "Work" },
            });

      await expect(run()).rejects.toThrow(
        /only in a merge commit[\s\S]*git reset --soft "\$\(git merge-base HEAD main\)"/,
      );
      expect(git(worktreePath, "rev-parse", "HEAD")).toBe(source);
      expect(git(worktreePath, "symbolic-ref", "--short", "HEAD")).toMatch(/^agent\//);
      expect(git(worktreePath, "status", "--porcelain")).toBe("");
      expect(git(root, "rev-parse", "HEAD")).toBe(target);

      // The way out that the error names keeps every change.
      git(worktreePath, "reset", "-q", "--soft", git(worktreePath, "merge-base", "HEAD", "main"));
      git(worktreePath, "commit", "-qm", "Work");
      await expect(run()).resolves.toMatchObject({
        outcome: action === "rebase" ? "rebased" : "landed",
      });
      const result = action === "rebase" ? worktreePath : root;
      expect(read(result, "fix.txt")).toBe("fix\n");
      expect(existsSync(join(result, "later.txt"))).toBe(true);
      if (situation === "a conflict fix")
        expect(read(result, "shared.txt")).toBe("main and work\n");
      expect(git(result, "log", "--merges", "--format=%s")).toBe("");
    });

it.each(["merge", "rebase"] as const)(
  "%s replays a branch whose merge commit holds nothing of its own",
  async (action) => {
    const { root, worktrees, worktreePath } = await setup();
    commit(worktreePath, "Work", { "work.txt": "work\n" });
    commit(root, "Main", { "main.txt": "main\n" });
    git(worktreePath, "merge", "-q", "--no-edit", "main");
    commit(root, "Later", { "later.txt": "later\n" });
    await (action === "merge"
      ? worktrees.land(worktreePath, { request: { strategy: "preserve" } })
      : worktrees.rebase(worktreePath));
    expect(git(action === "merge" ? root : worktreePath, "log", "--format=%s")).toBe(
      "Work\nLater\nMain\nBase",
    );
  },
);

it("hands a real conflict to the owner although the branch has a plain merge commit", async () => {
  const { root, worktrees, worktreePath } = await setup();
  commit(worktreePath, "Work", { "shared.txt": "work\n" });
  commit(root, "Main", { "main.txt": "main\n" });
  git(worktreePath, "merge", "-q", "--no-edit", "main");
  commit(root, "Later", { "shared.txt": "later\n" });
  await expect(
    worktrees.land(worktreePath, { request: { strategy: "preserve" } }),
  ).resolves.toMatchObject({ outcome: "resolving", files: ["shared.txt"] });
  expect((await worktrees.status(worktreePath))?.rebasing).toBe(true);
});

it("rebases for the agent in its own turn, and leaves only Git's state on conflicts", async () => {
  const { root, worktrees, worktreePath } = await setup();
  commit(worktreePath, "Work", { "shared.txt": "work\n" });
  commit(root, "Main", { "main.txt": "main\n" });
  const operation = {
    operationId: "other",
    workspacePath: worktreePath,
    sessionId: "owner",
    allowDirtyTarget: false,
  };
  await worktrees.run(
    Effect.gen(function* () {
      const { state } = yield* WorktreeLandingCoordinator;
      const operations = SubscriptionRef.get(state).pipe(Effect.map((item) => item.operations));
      const occupy = (kind: "landing" | "rebase", phase: "landing" | "stalled") =>
        SubscriptionRef.update(state, (current) => ({
          ...current,
          operations: new Map([[worktreePath, { ...operation, kind, phase }]]),
        }));
      const rebase = worktreeMerges.rebase({ sessionId: "owner", workspacePath: worktreePath });

      writeFileSync(join(worktreePath, "dirty.txt"), "dirty\n");
      expect((yield* Effect.flip(rebase)).message).toContain("uncommitted changes");
      rmSync(join(worktreePath, "dirty.txt"));
      yield* occupy("landing", "landing");
      expect((yield* Effect.flip(rebase)).message).toContain("already in progress");
      expect(git(worktreePath, "log", "--format=%s")).toBe("Work\nBase");

      // An unfinished rebase that Cake waits for, for example one that the user started.
      yield* occupy("rebase", "stalled");
      expect(yield* rebase).toMatchObject({ outcome: "rebased", targetBranch: "main" });
      expect(git(worktreePath, "log", "--format=%s")).toBe("Work\nMain\nBase");
      expect(yield* rebase).toMatchObject({ outcome: "unchanged" });

      commit(root, "Later", { "shared.txt": "later\n" });
      const target = git(root, "rev-parse", "HEAD");
      expect(yield* rebase).toMatchObject({
        outcome: "conflicts",
        conflictFiles: ["shared.txt"],
        nextStep: expect.stringContaining("rebase --continue"),
      });
      expect((yield* operations).size).toBe(0);
      writeFileSync(join(worktreePath, "shared.txt"), "later and work\n");
      git(worktreePath, "add", "-A");
      git(worktreePath, "-c", "core.editor=true", "rebase", "--continue");
      expect(yield* rebase).toMatchObject({ outcome: "unchanged" });
      expect(git(worktreePath, "log", "--format=%s")).toBe("Work\nLater\nMain\nBase");
      expect(git(root, "rev-parse", "HEAD")).toBe(target);
      expect((yield* operations).size).toBe(0);
    }).pipe(
      Effect.provide(Layer.merge(WorktreeLandingCoordinatorLive, fakeSessionFamilyStorage({}))),
    ),
  );
});
