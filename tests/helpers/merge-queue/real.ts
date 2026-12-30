import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Effect, Layer } from "effect";
import { execFile, execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, onTestFinished, vi } from "vitest";
import type { ProjectSettings } from "../../../src/contracts/application/application-data";
import type { GitRunner } from "../../../src/services/git/Git";
import type { RunningMergeBatch } from "../../../src/services/storage/MergeQueueStorage";
import { makeTestWorktreeService } from "../worktree-service";
import { git, makeGitRepository } from "./gitRepository";
import { makeMergeQueueHarness } from "./harness";

/** The merge queue on real Git, a real check command and real stored records. */

export const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
export const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  if (isAlive(-pid)) process.kill(-pid, signal);
};
const commandOf = (pid: number) => {
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return "";
  }
};
export type SavedCheck = RunningMergeBatch["checks"][number];
type GitMoment = (cwd: string, args: ReadonlyArray<string>) => void | Promise<unknown>;

/** A repository, its project, and a Cake that can "restart" on the same files. */
export function setup(settings: Partial<ProjectSettings> = {}) {
  const { repository, at } = makeGitRepository({
    "shared.txt": "base\n",
    "old.txt": "old\n",
    "unrelated.txt": "base\n",
  });
  const { root } = repository;
  const temp = dirname(root);
  const queueFile = at("state/merge-queue.json");
  /** The checks that the next Cake finds in the saved batch. */
  const savedChecks = (): ReadonlyArray<SavedCheck> =>
    existsSync(queueFile)
      ? (JSON.parse(readFileSync(queueFile, "utf8")).data.running?.[0]?.checks ?? [])
      : [];
  // A check outlives the Cake that started it, so it would also outlive the test.
  onTestFinished(async () => {
    rmSync(at("hold"), { force: true });
    for (const { process: check } of savedChecks()) {
      if (commandOf(check.pid).includes(temp)) signalGroup(check.pid, "SIGKILL");
      await vi.waitFor(() => expect(isAlive(-check.pid)).toBe(false), { timeout: 10_000 });
    }
  });
  // Fails when a file says BROKEN. It knows the commit before it opens the file that tells of the run.
  writeFileSync(
    at("check.sh"),
    `echo "$(git rev-parse HEAD)" >> '${at("checks")}'
while [ -e '${at("hold")}' ]; do sleep 0.05; done
if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi
`,
  );
  mkdirSync(at("catalog"));
  /** What Cake saves about its worktrees. */
  const storage = at("catalog/worktrees.json");
  /** Something that happens before or after a Git command of Cake. An error makes it fail. */
  const gitMoments: { before?: GitMoment | undefined; after?: GitMoment | undefined } = {};
  const runGit: GitRunner = async (cwd, args) => {
    await gitMoments.before?.(cwd, args);
    const { stdout } = await promisify(execFile)("git", [...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1_024 * 1_024,
    });
    await gitMoments.after?.(cwd, args);
    return stdout;
  };
  const harness = makeMergeQueueHarness(
    {
      root,
      projects: [root],
      checkCommand: `sh '${at("check.sh")}'`,
      at,
      run: (effect) => {
        const engine = makeTestWorktreeService(storage, undefined, runGit);
        onTestFinished(() => engine.dispose());
        return engine.run(effect);
      },
      files: Layer.merge(NodeFileSystem.layer, NodePath.layer),
      commit: (message, changes, checkout) => repository.commit(message, changes, checkout),
      head: (checkout) => repository.head(checkout),
      // test-time: process — Bound real Git and child-process probes between queue passes; neither signals every state change.
      wait: (millis) => (millis ? Effect.sleep(millis) : Effect.yieldNow),
    },
    settings,
  );
  return {
    ...harness,
    storage,
    queueFile,
    savedChecks,
    gitMoments,
    /** Keeps the project's check from ending. */
    hold: () => writeFileSync(at("hold"), ""),
    release: () => rmSync(at("hold")),
    isHeld: () => existsSync(at("hold")),
    main: () => repository.branchTip("main"),
    subjects: () => repository.subjects(),
    /** `git status` of main's checkout, also with what is in its index. */
    status: () => git(root, "status", "--porcelain"),
    /** The commits that the project's check ran on. */
    checks: () =>
      existsSync(at("checks")) ? readFileSync(at("checks"), "utf8").trim().split("\n") : [],
    /** A file in main's checkout. */
    read: (name: string) => readFileSync(join(root, name), "utf8"),
    write: (name: string, content: string) => writeFileSync(join(root, name), content),
    has: (name: string) => existsSync(join(root, name)),
    /** Merge queue checkouts, and what a check leaves for the next Cake. */
    leftBehind: () => ({
      checkouts: git(root, "worktree", "list")
        .split("\n")
        .filter((line) => line.includes("/merge-queue-")),
      checks: readdirSync(join(root, ".git"), { recursive: true, encoding: "utf8" }).filter(
        (name) => basename(name).startsWith("cake-check-"),
      ),
      running: JSON.parse(readFileSync(queueFile, "utf8")).data.running,
    }),
  };
}
export type Project = ReturnType<typeof setup>;

/** Merged work leaves the queue a little before its batch ends. */
export const cleanedUp = (project: Pick<Project, "leftBehind">) =>
  Effect.promise(() =>
    vi.waitFor(
      () => expect(project.leftBehind()).toEqual({ checkouts: [], checks: [], running: [] }),
      { timeout: 30_000 },
    ),
  );

/**
 * Stops a merge where Git has written the files and the index, and has not moved main yet. A new
 * hook script could do the same, but macOS can take a minute to approve it.
 */
export function refuseMerge({ gitMoments }: Project, then: () => void) {
  gitMoments.before = (cwd, args) => {
    if (args[0] !== "merge") return;
    git(cwd, "read-tree", "-m", "-u", "HEAD", args.at(-1) ?? "");
    then();
    throw new Error("main cannot move");
  };
}

/** Stops Cake at that moment: the saved records are put back as they were then. */
export async function crashBeforeMainMoves(project: Project) {
  const { at, root, storage } = project;
  const saved = at("records-at-crash");
  const files = at("index-at-crash");
  refuseMerge(project, () => {
    copyFileSync(storage, saved);
    copyFileSync(join(root, ".git/index"), files);
  });
  let candidate = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join("alpha", {
        "alpha.txt": "alpha\n",
        "shared.txt": "from alpha\n",
      });
      git(worktree, "rm", "-q", "old.txt");
      git(worktree, "commit", "-q", "--amend", "--no-edit");
      yield* cake.redeclare("alpha");
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for the main checkout");
      // A refused merge leaves nothing behind.
      expect(project.status()).toBe("");
      candidate = project.checks().at(-1) ?? "";
    }),
  );
  project.gitMoments.before = undefined;
  copyFileSync(saved, storage);
  // The files as Git had written them.
  project.write("alpha.txt", "alpha\n");
  project.write("shared.txt", "from alpha\n");
  rmSync(join(root, "old.txt"));
  return {
    candidate,
    /** Git had also written the index. */
    writeIndex: () => copyFileSync(files, join(root, ".git/index")),
  };
}

/** Runs a batch until its check runs, and closes Cake. */
export async function closeDuringCheck(
  project: Project,
  work: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    alpha: { "alpha.txt": "alpha\n" },
  },
) {
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      let minutesAgo = 90;
      for (const [sessionId, files] of Object.entries(work))
        yield* cake.join(sessionId, files, { minutesAgo: (minutesAgo -= 10) });
      yield* cake.until(() => project.checks().length === 1);
    }),
  );
  const [check] = project.savedChecks();
  if (!check) throw new Error("No check was saved");
  expect(isAlive(check.process.pid)).toBe(true);
  return check;
}
/** Nothing of the check runs any more. */
export const ended = ({ process: { pid } }: SavedCheck) =>
  vi.waitFor(() => expect(isAlive(-pid)).toBe(false), { timeout: 30_000 });
/** The processes of Cake's own script in the group of a check, with the leader last. */
export const supervisorsOf = ({ process: { pid } }: SavedCheck) =>
  execFileSync("ps", ["-A", "-ww", "-o", "pgid=,pid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const [, group, member] = /^ *(\d+) +(\d+) .*cake-merge-check /.exec(line) ?? [];
      return Number(group) === pid ? [Number(member)] : [];
    })
    .sort((left, right) => Number(left === pid) - Number(right === pid));
