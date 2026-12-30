import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import type { Changes, MemoryRepository } from "./memoryRepository";

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // `git status` would lock the index to refresh it, and make Git refuse a merge at that moment.
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_EDITOR: "true" },
  }).trim();

const linesOf = (output: string) => (output ? output.split("\n") : []);

/** What a user or a session does in a repository, in the same words for plain data and for Git. */
export type TestRepository = Pick<
  MemoryRepository,
  | "root"
  | "exists"
  | "branchOf"
  | "switchTo"
  | "hasBranch"
  | "branchTip"
  | "head"
  | "parentOf"
  | "messageOf"
  | "changedFiles"
  | "contains"
  | "subjects"
  | "read"
  | "write"
  | "status"
  | "commit"
  | "reset"
  | "merge"
  | "continueRebase"
  | "abortRebase"
>;

/** A Git repository in a new folder, and that folder for the files of Cake. */
export function makeGitRepository(base: Changes) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "cake-merge-queue-")));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "repo");
  const write = (path: string, changes: Changes) => {
    for (const [name, content] of Object.entries(changes)) {
      const file = join(path, name);
      if (content === undefined) rmSync(file, { force: true });
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
    }
  };
  const branchTip = (branch: string) => git(root, "rev-parse", `refs/heads/${branch}`);
  const head = (path = root) => git(path, "rev-parse", "HEAD");
  const commit = (message: string, changes: Changes = {}, path = root) => {
    write(path, changes);
    git(path, "add", "-A");
    git(path, "commit", "-q", "--allow-empty", "-m", message);
    return head(path);
  };
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Cake Test");
  git(root, "config", "user.email", "cake@example.test");
  commit("Base", base);

  const repository: TestRepository = {
    root,
    exists: existsSync,
    branchOf: (path) => git(path, "branch", "--show-current") || undefined,
    switchTo: (branch, path = root) => {
      git(path, "switch", "-q", ...(repository.hasBranch(branch) ? [] : ["-c"]), branch);
    },
    hasBranch: (branch) => git(root, "branch", "--list", branch) !== "",
    branchTip,
    head,
    parentOf: (id) => git(root, "rev-parse", `${id}^`),
    messageOf: (id) => git(root, "log", "-1", "--format=%B", id),
    changedFiles: (from, to) => linesOf(git(root, "diff", "--name-only", from, to)),
    contains: (id, ancestor) =>
      linesOf(git(root, "rev-list", id)).includes(git(root, "rev-parse", ancestor)),
    subjects: (branch = "main") => linesOf(git(root, "log", "--format=%s", branch)),
    read: (name, path = root) =>
      existsSync(join(path, name)) ? readFileSync(join(path, name), "utf8") : undefined,
    write,
    status: (path) =>
      linesOf(git(path, "status", "--porcelain", "-uall"))
        .map((line) => line.trim().replace(/^\S+\s+/, ""))
        .sort(),
    commit,
    reset: (id, path = root) => void git(path, "reset", "-q", "--hard", id),
    merge: (branch, path, changes = {}) => {
      git(path, "merge", "-q", "--no-ff", "--no-commit", branch);
      write(path, changes);
      git(path, "add", "-A");
      git(path, "commit", "-q", "-m", `Merge branch '${branch}'`);
    },
    continueRebase: (path, resolved) => {
      write(path, resolved);
      git(path, "add", "-A");
      git(path, "rebase", "--continue");
    },
    abortRebase: (path) => void git(path, "rebase", "--abort"),
  };
  return { repository, at: (name: string) => join(temp, name) };
}
