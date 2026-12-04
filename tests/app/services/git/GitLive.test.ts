import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it } from "vitest";
import { Git, type GitRunOptions } from "../../../../src/services/git/Git";
import { makeGitLive } from "../../../../src/services/git/GitLive";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const runGit = (args: ReadonlyArray<string>, options?: GitRunOptions) => {
  const directory = mkdtempSync(join(tmpdir(), "cake-git-live-"));
  directories.push(directory);
  return Effect.runPromise(
    Effect.flatMap(Git, (git) => git.run(directory, args, options)).pipe(
      Effect.provide(makeGitLive()),
      Effect.result,
    ),
  );
};

it("fails with GitError, not an uncaught EPIPE, when Git exits before draining stdin", async () => {
  // Larger than a pipe buffer, sent to a command that never reads stdin and exits at once.
  const result = await runGit(["rev-parse", "--verify", "missing"], {
    stdin: "x".repeat(1_000_000),
  });
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") expect(result.failure._tag).toBe("GitError");
});

it("passes stdin and environment to Git", async () => {
  const hashed = await runGit(["hash-object", "--stdin"], { stdin: "content\n" });
  expect(hashed._tag === "Success" && hashed.success).toMatch(/^[0-9a-f]{40}/);
  const env = {
    GIT_AUTHOR_NAME: "Cake",
    GIT_AUTHOR_EMAIL: "cake@test",
    GIT_AUTHOR_DATE: "@0 +0000",
  };
  const ident = await runGit(["var", "GIT_AUTHOR_IDENT"], { env });
  expect(ident._tag === "Success" && ident.success).toBe("Cake <cake@test> 0 +0000\n");
});
