import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { Effect, Layer } from "effect";
import { NodeFileSystem } from "@effect/platform-node-shared";
import { afterEach, beforeEach, it, expect } from "vitest";
import { inspectTarget } from "../../src/domain/worktrees/semanticReviewTarget";
import { fakeProjectAccess } from "../helpers/fakes/projectAccess";
import { fakeSessionFamilyStorage } from "../helpers/fakes/sessionFamilyStorage";
import { fakeManagedWorktrees } from "../helpers/fakes/managedWorktrees";
import type { WorktreeRecord } from "../../src/contracts/worktrees/managed-worktree-data";
import { makeGitLive } from "../../src/services/git/GitLive";
import { Git } from "../../src/services/git/Git";
import { retainContribution } from "../../src/services/worktrees/WorktreeContribution";
let dir: string,
  project: string,
  parent: string,
  child: string,
  records: WorktreeRecord[],
  base: string;
const createdAt = new Date(0).toISOString();
const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd })).stdout.trim();
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "semantic-family-"));
  project = join(dir, "project");
  parent = join(dir, "parent");
  child = join(dir, "child");
  await mkdir(project);
  await git(project, "init", "-b", "main");
  await git(project, "config", "user.name", "Fixture");
  await git(project, "config", "user.email", "fixture@example.test");
  await git(project, "commit", "--allow-empty", "-m", "Base");
  base = await git(project, "rev-parse", "HEAD");
  await git(project, "worktree", "add", "-b", "parent", parent);
  await git(project, "worktree", "add", "-b", "child", child, "parent");
  await writeFile(join(child, "child.ts"), "export const child=true;");
  await git(child, "add", ".");
  await git(child, "commit", "-m", "Child work");
  records = [
    {
      projectPath: project,
      worktreePath: parent,
      branch: "parent",
      baseBranch: "main",
      baseCommit: base,
      createdAt,
    },
    {
      projectPath: project,
      worktreePath: child,
      parentWorktreePath: parent,
      branch: "child",
      baseBranch: "parent",
      baseCommit: base,
      createdAt,
    },
  ];
});
afterEach(() => rm(dir, { recursive: true, force: true }));
function review() {
  return Effect.runPromise(
    inspectTarget({ kind: "tree", workspacePath: parent, parentSessionId: "parent" }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeFileSystem.layer,
          makeGitLive(),
          fakeProjectAccess({
            isAllowed: () => Effect.succeed(true),
            resolveSessionWorkingDirectory: () => Effect.succeed(parent),
          }),
          fakeSessionFamilyStorage({
            familyForMember: () =>
              Effect.succeed({
                familyId: "family",
                projectPath: project,
                parentSessionId: "parent",
                workingDirectory: parent,
                createdAt,
                children: [
                  {
                    parentSessionId: "parent",
                    sessionId: "child",
                    workingDirectory: child,
                    requestId: "1",
                    createdAt,
                  },
                  {
                    parentSessionId: "child",
                    sessionId: "grandchild",
                    workingDirectory: child,
                    requestId: "2",
                    createdAt,
                  },
                ],
              }),
          }),
          fakeManagedWorktrees({ records: () => Effect.succeed(records) }),
        ),
      ),
    ),
  );
}
it("uses the real contribution ranges for identity, not the parent's HEAD or dirty files alone", async () => {
  const original = await review();
  await writeFile(join(child, "child.ts"), "export const child=false;");
  await git(child, "add", ".");
  expect((await review()).revision).toBe(original.revision);

  const parentTip = await git(parent, "rev-parse", "HEAD");
  await git(child, "commit", "-m", "Change child contribution");
  const updated = await review();
  expect(await git(parent, "rev-parse", "HEAD")).toBe(parentTip);
  expect(updated.revision).not.toBe(original.revision);
  expect(updated.files[0]?.diff).toContain("+export const child=false;");

  // A landing acknowledgement removes the child's range from the inputs.
  // It can do so even when the parent's HEAD hasn't moved since the last open.
  records[1] = { ...records[1]!, landedSourceCommit: await git(child, "rev-parse", "HEAD") };
  const acknowledged = await review();
  expect(acknowledged.revision).not.toBe(updated.revision);
  expect(acknowledged.files).toHaveLength(0);
});

it("does not promote a child if its parent lacks contribution evidence", async () => {
  records[0] = { ...records[0]!, baseCommit: undefined };
  await expect(review()).rejects.toThrow(/parent.*no recorded creation baseline/i);
});
it("refuses a partial tree when a family member is missing, even without a catalog row", async () => {
  records.pop();
  await expect(review()).rejects.toThrow(/No recorded contribution range for child/);
});
it("reads an unmerged retired child from its frozen checkpoint, not a reused branch or removed checkout", async () => {
  const record = records[1]!;
  const saved = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* retainContribution(record, () => Effect.void, yield* Git, true);
    }).pipe(Effect.provide(makeGitLive())),
  );
  records[1] = { ...saved, state: "resolved", resolvedFrom: "discarded" };
  await git(project, "worktree", "remove", child);
  await git(project, "branch", "-D", "child");
  await git(project, "branch", "child", "main");
  const snap = await review();
  expect(snap.members.map((m) => m.sessionId)).toEqual(["parent", "child", "grandchild"]);
  expect(snap.files.map((f) => f.path)).toEqual(["child.ts"]);
  await git(project, "update-ref", "-d", saved.contributionRef!);
  await expect(review()).rejects.toThrow(/child child/);
});
it("does not reapply a landed child over a subsequent parent edit after squash", async () => {
  const tip = await git(child, "rev-parse", "HEAD");
  const saved = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* retainContribution(records[1]!, () => Effect.void, yield* Git);
    }).pipe(Effect.provide(makeGitLive())),
  );
  await git(parent, "merge", "--squash", "child");
  await git(parent, "commit", "-m", "Land child");
  await writeFile(join(parent, "child.ts"), "export const child=false;");
  await git(parent, "commit", "-am", "Change child policy");
  records[1] = { ...saved, state: "landed", landedSourceCommit: tip };
  const snap = await review();
  expect(snap.files).toHaveLength(1);
  expect(snap.files[0]?.diff).toContain("+export const child=false;");
  // A landed worktree may remain usable. Only its unlanded suffix belongs on
  // top of the parent's current tree, not the historical child.ts contents.
  await writeFile(join(child, "followup.ts"), "export const followup=true;");
  await git(child, "add", ".");
  await git(child, "commit", "-m", "Follow up on landing");
  const updated = await review();
  expect(updated.files.map((f) => f.path)).toEqual(["child.ts", "followup.ts"]);
  expect(updated.files[0]?.diff).toContain("+export const child=false;");
});
it("rejects conflicting unmerged contributions instead of presenting the parent alone", async () => {
  await writeFile(join(parent, "child.ts"), "export const conflict=true;");
  await git(parent, "add", ".");
  await git(parent, "commit", "-m", "Conflicting parent edit");
  await expect(review()).rejects.toThrow(/cannot be combined cleanly/);
});
