import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { inspect, resolveBranchComparison } from "../../src/domain/worktrees/semanticReview";
import { fakeManagedWorktrees } from "../helpers/fakes/managedWorktrees";
import { makeGitLive } from "../../src/services/git/GitLive";
import { fakeProjectAccess } from "../helpers/fakes/projectAccess";
it("reviews committed TypeScript declarations and raw patches, never dirty source", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "semantic-git-"));
  const git = (...args: string[]) => promisify(execFile)("git", args, { cwd });
  const file = join(cwd, "api [1].ts");
  try {
    await git("init", "-b", "main");
    await git("config", "user.email", "fixture@example.test");
    await git("config", "user.name", "Fixture");
    await writeFile(
      file,
      "export interface Result { ok: boolean }\nexport function read(){return false}\nexport type Legacy = number;\n",
    );
    await writeFile(join(cwd, "existing.ts"), "export const baseline=true;");
    await git("add", ".");
    await git("commit", "-m", "Base");
    const base = (await git("rev-parse", "HEAD")).stdout.trim();
    await git("checkout", "-b", "feature");
    await writeFile(
      file,
      "import './existing';\nexport interface Result { ok?: boolean }\nexport function read(){return true}\nexport function create(input:string){return input}\n",
    );
    await git("commit", "-am", "Update the result contract");
    await writeFile(file, "uncommitted secret");
    const layer = Layer.mergeAll(
      makeGitLive(),
      fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
    );
    const tip = (await git("rev-parse", "HEAD")).stdout.trim();
    const compare = (baseName: string) =>
      Effect.runPromise(
        inspect({ workspacePath: cwd, baseName, base, tip }).pipe(Effect.provide(layer)),
      );
    const doc = await compare("main");
    expect((await compare("other-base")).revision).not.toBe(doc.revision);

    expect(doc.files).toHaveLength(1);
    expect(JSON.stringify(doc)).not.toContain("export const baseline=true;");
    expect(doc.files[0]?.symbols.map((s) => [s.name, s.group])).toEqual([
      ["Result", "Modified interfaces & types"],
      ["read", "Changed implementations"],
      ["create", "New declarations"],
      ["Legacy", "Removed"],
    ]);
    expect(doc.files[0]?.symbols.find((s) => s.name === "read")?.summary).toBe("Now returns true");
    expect(doc.files[0]?.diff).toContain("+export function read(){return true}");
    expect(JSON.stringify(doc)).not.toContain("uncommitted secret");
    const reviewLayer = Layer.merge(
      layer,
      fakeManagedWorktrees({
        records: () =>
          Effect.succeed([
            {
              worktreePath: cwd,
              projectPath: cwd,
              branch: "feature",
              baseBranch: "main",
              baseCommit: base,
              createdAt: new Date(0).toISOString(),
            },
          ]),
      }),
    );
    const resolve = () =>
      Effect.runPromise(
        resolveBranchComparison({ workspacePath: cwd }).pipe(Effect.provide(reviewLayer)),
      );
    const archivedComparison = await resolve();
    expect(archivedComparison.revision).toBe(doc.revision); // Keep using the saved review key.
    await git("commit", "--allow-empty", "-m", "A different reviewed commit");
    expect((await resolve()).revision).not.toBe(archivedComparison.revision);
    const pinned = await Effect.runPromise(
      inspect(archivedComparison.range).pipe(Effect.provide(layer)),
    );
    expect(pinned).toEqual(doc); // An in-flight snapshot still uses the range it checked.
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
