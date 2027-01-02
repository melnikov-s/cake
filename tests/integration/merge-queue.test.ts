import { NodeFileSystem } from "@effect/platform-node-shared";
import { Effect, Layer, Stream } from "effect";
import { chmodSync, copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { resolveBranchComparison } from "../../src/domain/worktrees/semanticReview";
import * as worktreeCatalog from "../../src/domain/worktrees/worktreeCatalog";
import { workLayer } from "../app/helpers/workLayer";
import * as worktreeChanges from "../../src/domain/worktrees/worktreeChanges";
import { makeGitLive } from "../../src/services/git/GitLive";
import { SessionCatalogChanges } from "../../src/services/session-catalogs/SessionCatalogChanges";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";
import { git } from "../helpers/merge-queue/gitRepository";
import { fresh, lastCheck, messages, runningBatch, settled } from "../helpers/merge-queue/harness";
import { fixBroken } from "../helpers/merge-queue/memory";
import {
  cleanedUp,
  crashBeforeMainMoves,
  refuseMerge,
  setup,
  type Project,
} from "../helpers/merge-queue/real";

/**
 * What the merge queue leaves in a real Git repository, also after a crash in the middle of a merge.
 * What it decides is in `tests/app/domain/merge-queue`, on a repository of plain data.
 * `tests/full-app/merge-*.test.ts` covers the queue in the whole app.
 */

vi.setConfig({ testTimeout: 120_000 });

it("waits for a file that Git ignores and the batch adds, and keeps it", async () => {
  const project = setup();
  writeFileSync(join(project.root, ".git/info/exclude"), "local.txt\n");
  project.write("local.txt", "mine\n");
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      // Tracked in the branch although Git ignores it.
      writeFileSync(join(worktree, "local.txt"), "from alpha\n");
      git(worktree, "add", "-f", "local.txt");
      git(worktree, "commit", "-qm", "Add local");
      yield* cake.redeclare("alpha");
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for local.txt");
      expect(project.read("local.txt")).toBe("mine\n");
      expect(project.subjects()).toEqual(["Base"]);
      rmSync(join(project.root, "local.txt"));
      yield* cake.until(settled);
    }),
  );
  expect(project.read("local.txt")).toBe("from alpha\n");
});

it("merges what the user added and leaves its session and worktree for more work", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.own("mine", { "mine.txt": "one\n" });
      yield* cake.addToQueue("mine", worktree);
      yield* cake.until(settled);
      expect(project.read("mine.txt")).toBe("one\n");
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const { workspacePath = "" } = (yield* cake.request("mine")) ?? {};
      expect(yield* cake.request("mine")).toMatchObject({ state: "landed" });
      expect(git(workspacePath, "status", "--porcelain")).toBe("");
      const record = (yield* (yield* ManagedWorktrees).records()).find(
        (item) => item.worktreePath === workspacePath,
      );
      expect(record).toMatchObject({ state: "landed" });
      expect(record?.resolveAfterLanding).toBeUndefined();

      writeFileSync(join(workspacePath, "mine.txt"), "two\n");
      git(workspacePath, "commit", "-qam", "More work");
      yield* cake.addToQueue("mine", workspacePath);
      yield* cake.until(settled);
    }),
  );
  expect(project.read("mine.txt")).toBe("two\n");
  expect(project.status()).toBe("");
});

it.each(["after the index", "before the index"])(
  "finishes a merge that a crash interrupted %s was written, next to the user's own changes",
  async (moment) => {
    const project = setup();
    const { candidate, writeIndex } = await crashBeforeMainMoves(project);
    if (moment === "after the index") writeIndex();
    project.write("mine.txt", "mine\n");
    const checks = project.checks().length;
    await project.start((cake) => cake.until(settled));
    expect(project.main()).toBe(candidate);
    expect(project.checks()).toHaveLength(checks);
    expect(project.status()).toBe("?? mine.txt");
  },
);

it.each(["after the index", "before the index"])(
  "takes back a merge that a crash interrupted %s was written when its session went on",
  async (moment) => {
    const project = setup();
    const { writeIndex } = await crashBeforeMainMoves(project);
    if (moment === "after the index") writeIndex();
    project.write("mine.txt", "mine\n");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = (yield* cake.request("alpha"))?.workspacePath ?? "";
        yield* cake.storage.invalidateAutoMerge(workspace);
        yield* cake.until(settled);
        yield* cake.until(() => project.status() === "?? mine.txt");
        expect(yield* cake.request("alpha")).toMatchObject({ state: "canceled" });
      }),
    );
    expect(project.subjects()).toEqual(["Base"]);
    expect(project.read("shared.txt")).toBe("base\n");
    expect(project.read("old.txt")).toBe("old\n");
    expect(project.has("alpha.txt")).toBe(false);
  },
);

it.each([true, false])(
  "keeps what the user wrote into the files of an interrupted merge (session still waits: %s)",
  async (waits) => {
    const project = setup();
    const { candidate, writeIndex } = await crashBeforeMainMoves(project);
    writeIndex();
    project.write("shared.txt", "edited after the crash\n");
    await project.start((cake) =>
      Effect.gen(function* () {
        if (!waits)
          yield* cake.storage.invalidateAutoMerge(
            (yield* cake.request("alpha"))?.workspacePath ?? "",
          );
        yield* cake.until(() => project.status() === "M shared.txt");
      }),
    );
    expect(project.main() === candidate).toBe(waits);
    expect(project.has("alpha.txt")).toBe(waits);
    expect(project.read("shared.txt")).toBe("edited after the crash\n");
  },
);

/** What the user can have in the index and in the file when Cake starts again. */
it.each([
  { how: "edited it again", staged: "staged\n", written: "edited again\n" },
  { how: "put the file back", staged: "staged\n", written: "from alpha\n" },
])(
  "keeps what the user staged in a file of an interrupted merge and then $how",
  async ({ staged, written }) => {
    for (const moment of ["after the index", "before the index"]) {
      const project = setup();
      const shared = join(project.root, "shared.txt");
      const { writeIndex } = await crashBeforeMainMoves(project);
      if (moment === "after the index") writeIndex();
      writeFileSync(shared, staged);
      git(project.root, "add", "shared.txt");
      writeFileSync(shared, written);
      await project.start((cake) =>
        Effect.gen(function* () {
          yield* cake.storage.invalidateAutoMerge(
            (yield* cake.request("alpha"))?.workspacePath ?? "",
          );
          const queue = yield* cake.until((item) => item?.problem !== undefined);
          expect(queue?.problem?.detail).toContain("shared.txt");
          yield* cake.pass;
          expect(git(project.root, "show", ":shared.txt")).toBe(staged.trim());
          expect(readFileSync(shared, "utf8")).toBe(written);
          // Once it is no longer staged, Cake takes back only its own part.
          git(project.root, "restore", "--staged", "shared.txt");
          yield* cake.until(settled);
        }),
      );
      expect(project.has("alpha.txt")).toBe(false);
      expect(project.subjects()).toEqual(["Base"]);
      if (written !== "from alpha\n") expect(readFileSync(shared, "utf8")).toBe(written);
    }
  },
);

it("touches nothing of an interrupted merge while the checkout is on another branch", async () => {
  const project = setup();
  const { writeIndex } = await crashBeforeMainMoves(project);
  writeIndex();
  git(project.root, "checkout", "-q", "-b", "other");
  const before = project.status();
  expect(before).toContain("alpha.txt");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.storage.invalidateAutoMerge((yield* cake.request("alpha"))?.workspacePath ?? "");
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.detail).toContain("is on other");
      yield* cake.pass;
      expect(project.status()).toBe(before);
      git(project.root, "checkout", "-q", "main");
      yield* cake.until(settled);
    }),
  );
  expect(project.status()).toBe("");
});

it("moves no other branch when the user switches while Cake finishes an interrupted merge", async () => {
  const project = setup();
  const base = project.main();
  await crashBeforeMainMoves(project);
  // Cake has already seen main there, and is looking at the files that Git wrote.
  project.gitMoments.after = (cwd, args) => {
    if (cwd !== project.root || args[0] !== "hash-object") return;
    project.gitMoments.after = undefined;
    git(project.root, "checkout", "-q", "-b", "other");
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.detail).toContain("is on other");
      expect(git(project.root, "rev-parse", "other")).toBe(base);
      git(project.root, "checkout", "-q", "main");
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(git(project.root, "rev-parse", "other")).toBe(base);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.status()).toBe("");
});

/** Acts when Cake reads the session's worktree for the last time before Git moves main. */
function duringLastSourceStatus(project: Project, act: () => void) {
  project.gitMoments.after = (cwd, args) => {
    if (cwd === project.root || args[0] !== "status") return;
    if (!readFileSync(project.storage, "utf8").includes('"publishing"')) return;
    project.gitMoments.after = undefined;
    act();
  };
}

it.each(["a merge", "an interrupted merge"])(
  "moves no other branch when the user switches at the last look at the sources of %s",
  async (kind) => {
    const project = setup();
    const base = project.main();
    if (kind === "an interrupted merge") await crashBeforeMainMoves(project);
    duringLastSourceStatus(project, () => git(project.root, "checkout", "-q", "-b", "other"));
    await project.start((cake) =>
      Effect.gen(function* () {
        if (kind === "a merge") yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        const queue = yield* cake.until((item) => item?.problem !== undefined);
        expect(queue?.problem?.detail).toContain("is on other");
        expect(git(project.root, "rev-parse", "other", "main")).toBe(`${base}\n${base}`);
        git(project.root, "checkout", "-q", "main");
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
      }),
    );
    expect(project.announced).toEqual(["alpha"]);
    expect(project.gitMoments.after).toBeUndefined();
    expect(git(project.root, "rev-parse", "other")).toBe(base);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    expect(project.status()).toBe("");
  },
);

it("does not bring back a commit that the user drops from main at the last look at the sources", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      project.write("dropped.txt", "dropped\n");
      git(project.root, "add", "dropped.txt");
      git(project.root, "commit", "-qm", "Dropped");
      duringLastSourceStatus(project, () => git(project.root, "reset", "-q", "--keep", "HEAD~1"));
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.gitMoments.after).toBeUndefined();
  expect(project.checks()).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("merges work that main once had and took back", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      project.write("other.txt", "other\n");
      git(project.root, "add", "-A");
      git(project.root, "commit", "-qm", "Other");
      git(project.root, "cherry-pick", git(worktree, "rev-parse", "HEAD"));
      git(project.root, "revert", "--no-edit", "HEAD");
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.read("alpha.txt")).toBe("alpha\n");
  expect(project.checks()).toHaveLength(1);
});

it("moves main although the repository squashes merges into it by default", async () => {
  const project = setup();
  git(project.root, "config", "branch.main.mergeOptions", "--squash");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.status()).toBe("");
});

it("records no merge when Git reports success and main is not at the checked commit", async () => {
  const project = setup();
  const base = project.main();
  project.gitMoments.after = (_cwd, args) => {
    if (args[0] === "merge") git(project.root, "update-ref", "refs/heads/main", base);
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for the main checkout");
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Waiting for the main checkout.",
          `The work passed its check, but Git could not merge it into ${project.root}: it reported success, but main is not at ${project.checks()[0]?.slice(0, 12)}.`,
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Cake keeps trying. As soon as it works, the queue goes on by itself.",
        ],
      ]);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
      expect(project.status()).toBe("");
      project.gitMoments.after = undefined;
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
});

it("keeps the record of a merge that it could not take back, says so, and finishes it later", async () => {
  const project = setup();
  const lock = join(project.root, ".git/index.lock");
  refuseMerge(project, () => writeFileSync(lock, ""));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
      expect(queue?.problem?.detail).toContain("index.lock");
      const [message] = yield* messages(cake);
      expect(message?.slice(0, 2)).toEqual([
        "The merge queue stopped: Unfinished merge.",
        "Cake was interrupted while it merged, and could neither finish that merge nor take it back. Nothing else merges before that.",
      ]);
      // Cake cannot tell yet whether this work has merged.
      expect(message?.slice(-2)).toEqual([
        "“alpha work” keeps its place and waits.",
        "Cake keeps trying. As soon as it works, the queue goes on by itself.",
      ]);
      // The timer of the work ran out, but nothing starts before this is settled.
      expect(queue?.startsAt).toBeUndefined();
      expect(project.subjects()).toEqual(["Base"]);
      project.gitMoments.before = undefined;
      rmSync(lock);
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(project.main()).toBe(project.checks()[0]);
  expect(project.checks()).toHaveLength(1);
  expect(project.status()).toBe("");
});

it("keeps the record of a merge whose receipts could not be saved, and saves them later", async () => {
  const project = setup();
  project.gitMoments.after = (_cwd, args) => {
    if (args[0] === "merge") chmodSync(project.at("catalog"), 0o500);
  };
  // Saving works again before Cake removes the checkout of the batch.
  project.gitMoments.before = (_cwd, args) => {
    if (args[0] === "worktree") chmodSync(project.at("catalog"), 0o700);
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem !== undefined);
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      chmodSync(project.at("catalog"), 0o700);
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.checks()).toHaveLength(1);
});

/** The user's own commit on top of the merge, and work of his that is staged and edited again. */
function continueOnMain(root: string) {
  writeFileSync(join(root, "mine.txt"), "mine\n");
  git(root, "add", "mine.txt");
  git(root, "commit", "-qm", "Mine", "--", "mine.txt");
  writeFileSync(join(root, "mine.txt"), "staged\n");
  git(root, "add", "mine.txt");
  writeFileSync(join(root, "mine.txt"), "edited again\n");
}
function expectOwnWork(root: string) {
  expect(git(root, "show", ":mine.txt")).toBe("staged");
  expect(readFileSync(join(root, "mine.txt"), "utf8")).toBe("edited again\n");
  expect(git(root, "status", "--porcelain")).toBe("MM mine.txt");
}

it.each(["right after the merge", "before its receipts could be saved"])(
  "records a merge that the user committed on top of %s, and keeps what he staged",
  async (moment) => {
    const project = setup();
    let checked = "";
    project.gitMoments.after = (_cwd, args) => {
      if (args[0] !== "merge") return;
      checked = project.main();
      if (moment !== "right after the merge") return chmodSync(project.at("catalog"), 0o500);
      continueOnMain(project.root);
    };
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        if (moment !== "right after the merge") {
          yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
          continueOnMain(project.root);
          chmodSync(project.at("catalog"), 0o700);
        }
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
        const records = yield* cake.records();
        expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
          landedTargetCommit: checked,
        });
      }),
    );
    expect(project.checks()).toEqual([checked]);
    expect(project.subjects()).toEqual(["Mine", "Work of alpha", "Base"]);
    expectOwnWork(project.root);
  },
);

it("takes back an interrupted merge under the user's later commit, and keeps what he staged", async () => {
  const project = setup();
  const { writeIndex } = await crashBeforeMainMoves(project);
  writeIndex();
  continueOnMain(project.root);
  await project.start((cake) =>
    cake.until(() => cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed"))),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Mine", "Base"]);
  expectOwnWork(project.root);
});

it.each([true, false])(
  "keeps a staged return to the old version of a file that only the user changed (session still waits: %s)",
  async (waits) => {
    const project = setup();
    const unrelated = join(project.root, "unrelated.txt");
    const { writeIndex } = await crashBeforeMainMoves(project);
    writeIndex();
    writeFileSync(unrelated, "changed\n");
    git(project.root, "commit", "-qm", "Mine", "--", "unrelated.txt");
    writeFileSync(unrelated, "base\n");
    git(project.root, "add", "unrelated.txt");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = (yield* cake.request("alpha"))?.workspacePath ?? "";
        if (!waits) yield* cake.storage.invalidateAutoMerge(workspace);
        yield* cake.until(() =>
          Effect.gen(function* () {
            return (
              !(yield* cake.records()).some((item) => item.mergeBatch) &&
              (yield* cake.request("alpha"))?.state === (waits ? "landed" : "canceled")
            );
          }),
        );
      }),
    );
    expect(git(project.root, "show", ":unrelated.txt")).toBe("base");
    expect(readFileSync(unrelated, "utf8")).toBe("base\n");
    expect(project.status()).toBe("M  unrelated.txt");
    expect(project.subjects()).toEqual(
      waits ? ["Work of alpha", "Mine", "Base"] : ["Mine", "Base"],
    );
  },
);

it("undoes nothing while Git cannot say whether main has the merge", async () => {
  const project = setup();
  let checked = "";
  project.gitMoments.after = (_cwd, args) => {
    if (args[0] !== "merge") return;
    checked = project.main();
    continueOnMain(project.root);
    project.gitMoments.before = (cwd, query) => {
      if (cwd === project.root && ["merge-base", "rev-list"].includes(query[0] ?? ""))
        throw new Error("history is unreadable");
      if (query[0] === "read-tree" || query.includes("reset")) undone.push(query.join(" "));
    };
  };
  const undone: string[] = [];
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
      expect(queue?.problem?.detail).toContain("history is unreadable");
      expect(undone).toEqual([]);
      project.gitMoments.before = undefined;
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(project.checks()).toEqual([checked]);
  expect(project.subjects()).toEqual(["Mine", "Work of alpha", "Base"]);
  expectOwnWork(project.root);
});

it("diagnoses main and a selection in disposable checkouts, then checks only the manager's repaired selection", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      const tree = yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      yield* cake.join("other", { "other.txt": "other\n" });
      yield* cake.join("waiting", { "waiting.txt": "waiting\n" });
      const broken = yield* cake.reviewed("broken");
      const other = yield* cake.reviewed("other");
      const target = project.main();
      project.write("unrelated.txt", "user edits\n");
      yield* manager.start(broken, other);
      yield* cake.until(() => project.prompts.length === 1);
      expect(project.prompts[0]?.text).toContain("waiting work");
      expect(project.checks()).toHaveLength(1);
      expect((yield* Effect.flip(cake.as("other").diagnose("true"))).message).toContain(
        "not the project's merge manager",
      );
      yield* manager.diagnose(
        "test ! -e broken.txt && cat unrelated.txt && echo target-only && echo overwritten > unrelated.txt",
      );
      yield* cake.until(() => project.prompts.length === 2);
      expect(project.prompts[1]?.text).toContain("base\ntarget-only");
      yield* manager.diagnose(
        "test ! -e other.txt && cat broken.txt && echo changed > broken.txt",
        broken,
      );
      yield* cake.until(() => project.prompts.length === 3);
      expect(project.prompts[2]?.text).toContain("Passed.");
      expect(project.prompts[2]?.text).toContain("BROKEN");
      expect(readFileSync(join(tree, "broken.txt"), "utf8")).toBe("BROKEN\n");
      expect(project.subjects()).toEqual(["Base"]);
      expect(project.checks()).toHaveLength(1);
      expect((yield* manager.inspect).batches).toHaveLength(1);
      yield* manager.correct(other, "Check the integration separately.");
      yield* cake.until(() =>
        cake.request("other").pipe(Effect.map((item) => item?.state === "failed")),
      );
      yield* manager.repair(target, fixBroken.replace("+fixed", "+still BROKEN"), broken);
      yield* cake.until(() => project.prompts.length === 5);
      expect(project.subjects()).toEqual(["Base"]);
      expect(project.checks()).toHaveLength(2);
      yield* manager.repair(target, fixBroken, broken);
      yield* cake.until(() => project.prompts.length === 6);
      expect(project.subjects()).toEqual([
        "Merge queue repair: Fix the combination",
        "Work of broken",
        "Base",
      ]);
      expect(project.checks()).toHaveLength(3);
      expect((yield* manager.inspect).batches[0]?.repair).toMatchObject({
        managerSessionId: "manager",
        commit: project.checks().at(-1),
      });
      expect(project.main()).toBe(project.checks().at(-1));
      expect(project.read("unrelated.txt")).toBe("user edits\n");
      expect(project.read("broken.txt")).toBe("fixed\n");
      expect((yield* manager.inspect).lastBatch?.sessions).toMatchObject([
        {
          sessionId: "broken",
          commit: broken.commit,
          outcome: "merged",
          landedCommit: git(project.root, "rev-parse", "main^"),
        },
      ]);
    }),
  );
});

it("recovers the exact checked repair after a crash without changing the session receipt", async () => {
  const project = setup();
  project.manage("manager");
  const saved = project.at("repair-records");
  const index = project.at("repair-index");
  refuseMerge(project, () => {
    copyFileSync(project.storage, saved);
    copyFileSync(join(project.root, ".git/index"), index);
  });
  let source = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      const broken = yield* cake.reviewed("broken");
      source = broken.commit;
      yield* manager.start(broken);
      yield* cake.until(() => project.prompts.length === 1);
      yield* manager.repair(project.main(), fixBroken, broken);
      yield* cake.until((queue) => queue?.problem?.summary === "Waiting for the main checkout");
      expect(project.checks()).toHaveLength(2);
    }),
  );
  project.gitMoments.before = undefined;
  copyFileSync(saved, project.storage);
  copyFileSync(index, join(project.root, ".git/index"));
  project.write("broken.txt", "fixed\n");
  project.write("mine.txt", "mine\n");
  await project.start((cake) =>
    Effect.gen(function* () {
      // The queue drops the session as soon as it sees a receipt. Wait for settlement
      // to copy that receipt to the readiness outcome as well.
      yield* cake.until(() =>
        cake.request("broken").pipe(Effect.map((item) => item?.state === "landed")),
      );
      expect((yield* cake.request("broken"))?.commit).toBe(source);
      expect((yield* cake.request("broken"))?.outcome?.landedCommit).toBe(
        git(project.root, "rev-parse", "main^"),
      );
    }),
  );
  expect(project.main()).toBe(project.checks().at(-1));
  expect(project.status()).toBe("?? mine.txt");
  expect(project.checks()).toHaveLength(2);
});

/** A session's changes as its row, its changes view and its branch review show them. */
const shownChanges = Effect.fn("shownChanges")(
  function* (worktreePath: string) {
    const update = yield* worktreeCatalog
      .observe()
      .pipe(
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
        Effect.provide(
          Layer.merge(
            workLayer(),
            Layer.mock(SessionCatalogChanges, { initialThenChanges: () => Stream.empty }),
          ),
        ),
      );
    if (update._tag !== "Snapshot") throw new Error("Expected a snapshot");
    const panel = yield* worktreeChanges.inspect(worktreePath, {});
    const { range } = yield* resolveBranchComparison({ workspacePath: worktreePath });
    return {
      row: update.worktrees.find((item) => item.worktreePath === worktreePath)?.contributionStats,
      files: panel.files.map((file) => file.path),
      commits: panel.commits.map((commit) => commit.subject),
      reviewed: git(worktreePath, "diff", "--name-only", range.base, range.tip)
        .split("\n")
        .filter(Boolean),
    };
  },
  Effect.provide(Layer.merge(makeGitLive(), NodeFileSystem.layer)),
);

it("shows only the agent's own changes, also on a new combination of its batch", async () => {
  const steps = ["true", "sh -c '! git grep -l FAILING'"];
  const project = setup({ mergeCheckCommand: steps.join(" && ") });
  const nothing = { row: undefined, files: [], commits: [], reviewed: [] };
  const fix = {
    row: { additions: 1, deletions: 1 },
    files: ["alpha.txt"],
    commits: ["Fix the tests"],
    reviewed: ["alpha.txt"],
  };
  const own = {
    row: { additions: 1, deletions: 0 },
    files: ["beta.txt"],
    commits: ["Work of beta"],
    reviewed: ["beta.txt"],
  };
  const seen: Array<Effect.Success<ReturnType<typeof shownChanges>>> = [];
  const look = (worktree: string) =>
    shownChanges(worktree).pipe(Effect.map((shown) => void seen.push(shown)));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const beta = yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, { minutesAgo: 40 });
      const agent = cake.as("agent");
      project.agent.act = (text) =>
        Effect.gen(function* () {
          const combined = /Combined commit, without any repair: ([0-9a-f]{40})/.exec(text)?.[1];
          if (!combined) throw new Error("The agent was told no combined commit");
          const { worktree } = project.agent;
          const first = project.agent.asked.length === 1;
          yield* look(worktree);
          git(worktree, "reset", "-q", "--hard", combined);
          yield* look(worktree);
          writeFileSync(join(worktree, "alpha.txt"), "fixed\n");
          git(worktree, "commit", "-qam", "Fix the tests");
          const commit = git(worktree, "rev-parse", "HEAD");
          yield* look(worktree);
          yield* look(beta);
          const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("gamma")];
          if (first) yield* agent.correct(yield* cake.reviewed("beta"), "Use another word.");
          const { commit: checked } = yield* lastCheck(cake);
          yield* agent.goOn({
            sessions,
            repair: { target: project.main(), commit, reason: "Fix" },
            // Nothing was checked on the moved target yet.
            ...(first
              ? {
                  recheck: {
                    commit: checked,
                    steps: steps.map((step) => ({ step, run: "all" as const })),
                  },
                }
              : null),
          });
          if (first) {
            // So Cake drops this decision and gives the agent a new combination.
            project.write("shared.txt", "moved\n");
            git(project.root, "commit", "-qam", "Moved");
          }
          return "complete" as const;
        });
      yield* cake.until(settled);
      expect(project.agent.asked).toHaveLength(2);
    }),
  );
  expect(seen).toEqual([
    ...[nothing, nothing, fix, own],
    // Until the agent moves to the new combination, its fix is still on the first one.
    ...[fix, nothing, fix, own],
  ]);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of gamma",
    "Work of alpha",
    "Moved",
    "Base",
  ]);
});

it("puts waiting work under the repair of a batch, and leaves out what conflicts", async () => {
  const steps = ["true", "sh -c '! git grep -l FAILING'"];
  const project = setup({ mergeCheckCommand: steps.join(" && ") });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = (text) =>
        Effect.gen(function* () {
          const combined = /Combined commit, without any repair: ([0-9a-f]{40})/.exec(text)?.[1];
          if (!combined) throw new Error("The agent was told no combined commit");
          yield* cake.join("clash", { "fix.txt": "from clash\n" }, { minutesAgo: 3 });
          yield* cake.join("fits", { "fits.txt": "fits\n" }, { minutesAgo: 2 });
          const { worktree } = project.agent;
          git(worktree, "reset", "-q", "--hard", combined);
          writeFileSync(join(worktree, "alpha.txt"), "fixed\n");
          writeFileSync(join(worktree, "fix.txt"), "fix\n");
          git(worktree, "add", "-A");
          git(worktree, "commit", "-qm", "Fix the tests");
          const { commit: checked } = yield* lastCheck(cake);
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha")],
            repair: {
              target: project.main(),
              commit: git(worktree, "rev-parse", "HEAD"),
              reason: "Fix",
            },
            recheck: { commit: checked, steps: steps.map((step) => ({ step, run: "all" })) },
          });
          return "complete" as const;
        });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map((batches) => batches.at(-1)?.endedAt !== undefined)),
      );
      const batch = (yield* cake.batches).at(-1);
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "fits", outcome: "merged" },
      ]);
      expect(batch?.checks.at(-1)?.sessionIds).toEqual(["alpha", "fits"]);
      expect(project.agent.asked).toHaveLength(1);
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of fits",
    "Work of alpha",
    "Base",
  ]);
  expect(project.read("fix.txt")).toBe("fix\n");
  expect(project.status()).toBe("");
});

it("tries added work beside a running check, which only ends for work that fits", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      const { batchId } = yield* runningBatch(cake);
      yield* cake.join("clash", { "alpha.txt": "from clash\n" }, fresh);
      yield* cake.user.add(batchId, yield* cake.reviewed("clash"));
      const queue = yield* cake.until(
        (item) => item?.sessions.some(({ notAdded }) => notAdded !== undefined) === true,
      );
      expect(queue?.sessions.find(({ sessionId }) => sessionId === "clash")?.notAdded).toBe(
        "It conflicts with this batch in alpha.txt.",
      );
      expect((yield* lastCheck(cake)).result).toBeUndefined();
      expect(project.checks()).toHaveLength(1);
      yield* cake.join("fits", { "fits.txt": "fits\n" }, fresh);
      yield* cake.user.add(batchId, yield* cake.reviewed("fits"));
      yield* cake.until(() => project.checks().length === 2);
      expect(project.subjects()).toEqual(["Base"]);
      yield* cake.user.hold(["clash"], true, "Only this batch");
      project.release();
      yield* cake.until(() => project.subjects().length === 3);
      yield* cleanedUp(project);
    }),
  );
  expect(project.subjects()).toEqual(["Work of fits", "Work of alpha", "Base"]);
  expect(project.checks().at(-1)).toBe(project.main());
});
