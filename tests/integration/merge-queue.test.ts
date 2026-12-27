import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, SubscriptionRef } from "effect";
import { expect, it, onTestFinished } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ProjectSettings,
} from "../../src/contracts/application/application-data";
import type { AutoMergeRequest, MergeQueue } from "../../src/contracts/worktrees/auto-merge";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import * as autoMerge from "../../src/domain/worktrees/autoMerge";
import { initialize } from "../../src/domain/worktrees/autoMergeReadiness";
import * as mergeQueue from "../../src/domain/worktrees/mergeQueue";
import { createCheckout } from "../../src/domain/worktrees/worktreeCreation";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";
import { WorktreeLandingAgent } from "../../src/services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../src/services/worktrees/WorktreeLandingCompletion";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../src/services/worktrees/WorktreeLandingCoordinator";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import { fakeApplicationState } from "../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../helpers/fakes/clientEvents";
import { fakeRendererRequestCoordinator } from "../helpers/fakes/rendererRequestCoordinator";
import { makeTestWorktreeService } from "../helpers/worktree-service";

/**
 * What the merge queue does with real Git, a real check command and real stored records. Only the
 * sessions are fake. `tests/full-app/merge-batches.test.ts` covers the same queue in the whole app.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const minute = 60_000;
type QueueServices = Effect.Services<
  ReturnType<typeof autoMerge.runPass | typeof mergeQueue.runPass>
>;

/** A repository, its projects, and a Cake that can "restart" on the same files. */
function setup(settings: Partial<ProjectSettings> = {}, subprojects: string[] = []) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "cake-merge-queue-")));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "repo");
  const at = (name: string) => join(temp, name);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Cake Test");
  git(root, "config", "user.email", "cake@example.test");
  writeFileSync(join(root, "shared.txt"), "base\n");
  writeFileSync(join(root, "old.txt"), "old\n");
  for (const name of subprojects) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "project.txt"), "base\n");
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Base");
  // Fails when a file says BROKEN, or when both halves of a pair are there.
  writeFileSync(
    at("check.sh"),
    `echo "$(basename "$PWD") $(git rev-parse HEAD)" >> '${at("checks")}'
while [ -e '${at("hold")}' ]; do sleep 0.05; done
if [ -e "$(git rev-parse --show-toplevel)/left.txt" ] && [ -e "$(git rev-parse --show-toplevel)/right.txt" ]; then echo "left and right do not fit"; exit 1; fi
if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi
`,
  );
  const storage = at("worktrees.json");
  const projects = subprojects.length ? subprojects.map((name) => join(root, name)) : [root];
  let application: ReturnType<typeof defaultApplicationState> = {
    ...defaultApplicationState(),
    projects: projects.map((path) => ({
      path,
      name: path,
      addedAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
      autoMergeEnabled: true,
      settings: {
        ...defaultProjectSettings(),
        mergeCheckCommand: `sh '${at("check.sh")}'`,
        ...settings,
      },
    })),
  };
  const families = familyStorageHarness();
  const prompts: Array<{ readonly sessionId: string; readonly text: string }> = [];

  const start = <A, E>(
    use: (cake: Effect.Success<typeof operations>) => Effect.Effect<A, E, QueueServices>,
  ) => {
    const engine = makeTestWorktreeService(storage);
    onTestFinished(() => engine.dispose());
    return engine.run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const services = Layer.mergeAll(
          Layer.succeed(ManagedWorktrees, worktrees),
          families.layer,
          WorktreeLandingCoordinatorLive,
          fakeApplicationState({
            snapshot: () => application,
            transact: (change) =>
              Effect.gen(function* () {
                application = yield* change(application);
                return application;
              }),
          }),
          fakeCakeSessionRuntimes(),
          fakeClientEvents(),
          fakeRendererRequestCoordinator(),
          Layer.mock(WorktreeLandingAgent, {
            promptAndWait: (prompt) =>
              Effect.sync(() => {
                prompts.push(prompt);
                return "complete" as const;
              }),
          }),
          Layer.succeed(WorktreeLandingCompletion, {
            resolveWorkingDirectory: (workingDirectory) =>
              worktrees
                .cleanupResolved(workingDirectory, { lifecycle: {}, retireActive: false })
                .pipe(
                  Effect.orDie,
                  Effect.as({
                    projectPath: root,
                    workingDirectory,
                    resolvedSessionIds: ["resolved"],
                    failures: [],
                    cleanupFailures: [],
                  }),
                ),
          }),
        );
        return yield* Effect.gen(function* () {
          yield* initialize();
          return yield* use(yield* operations);
        }).pipe(Effect.provide(services));
      }),
    );
  };
  const operations = Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    const coordinator = yield* WorktreeLandingCoordinator;
    const state = SubscriptionRef.get(coordinator.state);
    const request = (sessionId: string) =>
      storage
        .state()
        .pipe(
          Effect.map((document) =>
            document.autoMergeRequests?.findLast((item) => item.sessionId === sessionId),
          ),
        );
    const pass = Effect.gen(function* () {
      yield* autoMerge.runPass();
      yield* mergeQueue.runPass();
      return (yield* state).mergeQueues?.[0];
    });
    return {
      storage,
      request,
      pass,
      startNow: mergeQueue.startNow(projects[0] ?? root),
      /** Finished work of a session that joined the queue this many minutes ago. */
      join: Effect.fn("join")(function* (
        sessionId: string,
        files: Readonly<Record<string, string>>,
        {
          minutesAgo = 60,
          project = projects[0] ?? root,
          queued = true,
        }: { minutesAgo?: number; project?: string; queued?: boolean } = {},
      ) {
        const { worktreePath, checkoutPath } = yield* createCheckout(project);
        const checkout = checkoutPath ?? worktreePath;
        for (const [name, content] of Object.entries(files))
          writeFileSync(join(checkout, name), content);
        git(checkout, "add", "-A");
        git(checkout, "commit", "-qm", `Work of ${sessionId}`);
        yield* storage.registerPurpose({
          sessionId,
          projectPath: project,
          purpose: "delegated",
          createdPurpose: "delegated",
        });
        yield* storage.registerSpawn({
          sessionId,
          projectPath: project,
          workingDirectory: worktreePath,
          title: `${sessionId} work`,
          requester: {
            sessionId: projectChatSessionId(project),
            title: "Project Chat",
            kind: "cake-chat",
          },
          reportDelivered: true,
          resultDelivery: "notification",
          handoffSettled: true,
        });
        const { autoMergeProjects, autoMergeRunId = "" } = yield* state;
        const declaration: AutoMergeRequest = {
          id: `turn-${sessionId}`,
          sessionId,
          projectPath: project,
          workspacePath: worktreePath,
          coordinatorSessionId: projectChatSessionId(project),
          commit: git(checkout, "rev-parse", "HEAD"),
          runId: autoMergeRunId,
          epoch: autoMergeProjects?.find((item) => item.projectPath === project)?.epoch ?? "",
          state: "ready",
          readyToMerge: true,
        };
        yield* storage.recordAutoMerge(
          queued ? { ...declaration, queuedAt: Date.now() - minutesAgo * minute } : declaration,
        );
        return worktreePath;
      }),
      /** Runs the queue until it looks like this. */
      until: Effect.fn("until")(function* (
        done: (
          queue: MergeQueue | undefined,
        ) => boolean | Effect.Effect<boolean, { readonly message: string }>,
      ) {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          const queue = yield* pass;
          const result = done(queue);
          if (typeof result === "boolean" ? result : yield* result) return queue;
          yield* Effect.sleep("50 millis");
        }
        throw new Error(
          `The queue did not get there: ${JSON.stringify([(yield* state).mergeQueues, (yield* storage.state()).autoMergeRequests], undefined, 2)}`,
        );
      }),
    };
  });
  return {
    root,
    at,
    start,
    prompts,
    storage,
    projects,
    checks: () =>
      existsSync(at("checks"))
        ? readFileSync(at("checks"), "utf8")
            .trim()
            .split("\n")
            .map((line) => line.split(" ")[1])
        : [],
    checkedIn: () =>
      readFileSync(at("checks"), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split(" ")[0]),
    subjects: () => git(root, "log", "--format=%s", "main").split("\n"),
    autoMerge: (enabled: boolean) => {
      application = {
        ...application,
        projects: application.projects.map((item) => ({ ...item, autoMergeEnabled: enabled })),
      };
    },
  };
}
const settled = (queue: MergeQueue | undefined) => queue === undefined;

it("tells Project Chat that main fails its own check, and merges after a repair", async () => {
  const project = setup();
  writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
  git(project.root, "commit", "-qam", "Break main");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Check fails on main");
      expect(queue?.problem?.detail).toContain("this is BROKEN");
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
      expect((yield* cake.storage.state()).coordinatorDigest).toMatchObject([
        {
          coordinatorSessionId: projectChatSessionId(project.root),
          userInputOnly: true,
          autoMergeOutcome: { merged: false, message: expect.stringContaining("fails on main") },
        },
      ]);
      const before = project.checks().length;
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);

      writeFileSync(join(project.root, "shared.txt"), "base\n");
      git(project.root, "commit", "-qam", "Repair main");
      yield* cake.startNow;
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
}, 60_000);

it("stops without blame when the check runs out of time, and tries again on request", async () => {
  const project = setup({ mergeCheckTimeoutSeconds: 1 });
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue).toMatchObject({
        sessions: [{ sessionId: "alpha", inBatch: false }],
        problem: { summary: "Check ran out of time" },
      });
      expect((yield* cake.storage.state()).coordinatorDigest ?? []).toEqual([]);
      expect(project.subjects()).toEqual(["Base"]);
      rmSync(project.at("hold"));
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("merges nothing while Auto-merge is off, also during a check, and continues when it is on", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      project.autoMerge(false);
      rmSync(project.at("hold"));
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue).toMatchObject({
        sessions: [{ sessionId: "alpha", inBatch: false }],
        problem: { summary: "Auto-merge is off" },
      });
      expect(project.subjects()).toEqual(["Base"]);
      project.autoMerge(true);
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it.each<{
  how: string;
  first: Record<string, string>;
  second: Record<string, string>;
  evidence: string;
}>([
  {
    how: "conflict",
    first: { "shared.txt": "first\n" },
    second: { "shared.txt": "second\n" },
    evidence: "conflicts with main in shared.txt",
  },
  {
    how: "fail the check",
    first: { "left.txt": "left\n" },
    second: { "right.txt": "right\n" },
    evidence: "left and right do not fit",
  },
])(
  "gives back the later of two branches that $how only together",
  async ({ first, second, evidence }) => {
    const project = setup();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("second", second, { minutesAgo: 50 });
        yield* cake.join("first", first, { minutesAgo: 60 });
        yield* cake.join("third", { "third.txt": "third\n" }, { minutesAgo: 40 });
        yield* cake.until(() =>
          cake.request("second").pipe(Effect.map((item) => item?.state === "failed")),
        );
        yield* cake.until(settled);
        expect(yield* cake.request("first")).toMatchObject({ state: "landed" });
        expect(yield* cake.request("third")).toMatchObject({ state: "landed" });
      }),
    );
    expect(project.prompts).toMatchObject([
      { sessionId: "second", text: expect.stringContaining(evidence) },
    ]);
    expect(project.subjects().sort()).toEqual(["Base", "Work of first", "Work of third"]);
  },
  60_000,
);

it("starts the next batch right after the current one when asked during it", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 0 });
      yield* cake.startNow;
      expect(yield* cake.pass).toMatchObject({
        sessions: [
          { sessionId: "alpha", inBatch: true },
          { sessionId: "beta", inBatch: false },
        ],
      });
      rmSync(project.at("hold"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  expect(project.checks()).toHaveLength(2);
}, 60_000);

it("takes in readiness that was declared before the project had a check command", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      const queue = yield* cake.pass;
      expect(queue?.sessions).toEqual([{ sessionId: "alpha", inBatch: false }]);
      expect((queue?.startsAt ?? 0) - Date.now()).toBeGreaterThan(29 * minute);
    }),
  );
  expect(project.checks()).toEqual([]);
}, 60_000);

it("checks and merges the projects of one repository in one queue", async () => {
  const project = setup({}, ["web", "api"]);
  const [web = "", api = ""] = project.projects;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api, minutesAgo: 0 });
      const queue = yield* cake.pass;
      expect(queue?.projectPaths.toSorted()).toEqual([api, web]);
      yield* cake.until(settled);
    }),
  );
  expect(new Set(project.checks()).size).toBe(1);
  expect(project.checkedIn().sort()).toEqual(["api", "web"]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it("waits for a file that Git ignores and the batch adds, and keeps it", async () => {
  const project = setup();
  writeFileSync(join(project.root, ".git/info/exclude"), "local.txt\n");
  writeFileSync(join(project.root, "local.txt"), "mine\n");
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      // Tracked in the branch although Git ignores it.
      writeFileSync(join(worktree, "local.txt"), "from alpha\n");
      git(worktree, "add", "-f", "local.txt");
      git(worktree, "commit", "-qm", "Add local");
      const request = yield* cake.request("alpha");
      if (!request) throw new Error("alpha did not join");
      yield* cake.storage.updateAutoMerge(request.id, "canceled", "", undefined, undefined, false);
      yield* cake.storage.recordAutoMerge({
        ...request,
        id: "turn-again",
        commit: git(worktree, "rev-parse", "HEAD"),
      });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for local.txt");
      expect(readFileSync(join(project.root, "local.txt"), "utf8")).toBe("mine\n");
      expect(project.subjects()).toEqual(["Base"]);
      rmSync(join(project.root, "local.txt"));
      yield* cake.until(settled);
    }),
  );
  expect(readFileSync(join(project.root, "local.txt"), "utf8")).toBe("from alpha\n");
}, 60_000);

/**
 * Stops Cake while Git moves main: the hook runs when Git has written the files and the index, and
 * refuses the new commit. Then the saved records are put back as they were at that moment.
 */
async function crashBeforeMainMoves(project: ReturnType<typeof setup>) {
  const saved = project.at("records-at-crash");
  const files = project.at("index-at-crash");
  const hook = join(project.root, ".git/hooks/reference-transaction");
  mkdirSync(join(project.root, ".git/hooks"), { recursive: true });
  writeFileSync(
    hook,
    `#!/bin/sh
[ "$1" = prepared ] || exit 0
grep -q ' refs/heads/main$' || exit 0
cp '${project.storage}' '${saved}'
cp '${join(project.root, ".git/index")}' '${files}'
exit 1
`,
  );
  chmodSync(hook, 0o755);
  let candidate = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n", "shared.txt": "from alpha\n" });
      const worktree = (yield* cake.request("alpha"))?.workspacePath ?? "";
      git(worktree, "rm", "-q", "old.txt");
      git(worktree, "commit", "-q", "--amend", "--no-edit");
      const request = yield* cake.request("alpha");
      if (!request) throw new Error("alpha did not join");
      yield* cake.storage.updateAutoMerge(request.id, "canceled", "", undefined, undefined, false);
      yield* cake.storage.recordAutoMerge({
        ...request,
        id: "turn-again",
        commit: git(worktree, "rev-parse", "HEAD"),
      });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for the main checkout");
      // A refused merge leaves nothing behind.
      expect(git(project.root, "status", "--porcelain")).toBe("");
      candidate = project.checks().at(-1) ?? "";
    }),
  );
  rmSync(hook);
  writeFileSync(project.storage, readFileSync(saved));
  // The files as Git had written them.
  writeFileSync(join(project.root, "alpha.txt"), "alpha\n");
  writeFileSync(join(project.root, "shared.txt"), "from alpha\n");
  rmSync(join(project.root, "old.txt"));
  return { candidate, index: files };
}

it.each(["after the index", "before the index"])(
  "finishes a merge that a crash interrupted %s was written, next to the user's own changes",
  async (moment) => {
    const project = setup();
    const { candidate, index } = await crashBeforeMainMoves(project);
    if (moment === "after the index")
      writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(join(project.root, "mine.txt"), "mine\n");
    const checks = project.checks().length;
    await project.start((cake) => cake.until(settled));
    expect(git(project.root, "rev-parse", "main")).toBe(candidate);
    expect(project.checks()).toHaveLength(checks);
    expect(git(project.root, "status", "--porcelain")).toBe("?? mine.txt");
  },
  60_000,
);

it.each(["after the index", "before the index"])(
  "takes back a merge that a crash interrupted %s was written when its session went on",
  async (moment) => {
    const project = setup();
    const { index } = await crashBeforeMainMoves(project);
    if (moment === "after the index")
      writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(join(project.root, "mine.txt"), "mine\n");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = (yield* cake.request("alpha"))?.workspacePath ?? "";
        yield* cake.storage.invalidateAutoMerge(workspace);
        yield* cake.until(settled);
        yield* cake.until(() => git(project.root, "status", "--porcelain") === "?? mine.txt");
        expect(yield* cake.request("alpha")).toMatchObject({ state: "canceled" });
      }),
    );
    expect(project.subjects()).toEqual(["Base"]);
    expect(readFileSync(join(project.root, "shared.txt"), "utf8")).toBe("base\n");
    expect(readFileSync(join(project.root, "old.txt"), "utf8")).toBe("old\n");
    expect(existsSync(join(project.root, "alpha.txt"))).toBe(false);
  },
  60_000,
);

it.each([true, false])(
  "keeps what the user wrote into the files of an interrupted merge (session still waits: %s)",
  async (waits) => {
    const project = setup();
    const { candidate, index } = await crashBeforeMainMoves(project);
    writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(join(project.root, "shared.txt"), "edited after the crash\n");
    await project.start((cake) =>
      Effect.gen(function* () {
        if (!waits)
          yield* cake.storage.invalidateAutoMerge(
            (yield* cake.request("alpha"))?.workspacePath ?? "",
          );
        yield* cake.until(() => git(project.root, "status", "--porcelain") === "M shared.txt");
      }),
    );
    expect(git(project.root, "rev-parse", "main") === candidate).toBe(waits);
    expect(existsSync(join(project.root, "alpha.txt"))).toBe(waits);
    expect(readFileSync(join(project.root, "shared.txt"), "utf8")).toBe("edited after the crash\n");
  },
  60_000,
);
