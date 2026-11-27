import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Layer, SubscriptionRef } from "effect";
import { afterEach, describe, expect, vi } from "vitest";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { upsertProject } from "../../../src/domain/application/application";
import { repoint } from "../../../src/domain/projects/projectRepoint";
import { makeGitLive } from "../../../src/services/git/GitLive";
import { readProjectRepointJournal } from "../../../src/services/projects/project-repoint-migration";
import { makeProjectRepointsLive } from "../../../src/services/projects/ProjectRepoints";
import { ApplicationRelaunch } from "../../../src/services/startup/ApplicationRelaunch";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { SubagentCoordinator } from "../../../src/services/subagents/SubagentCoordinator";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** One repository with two checkouts (like ~/world/trees/<tree>), plus an unrelated folder. */
async function makeRepositories() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cake-project-move-domain-")));
  roots.push(root);
  const home = join(root, "home");
  vi.stubEnv("HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", join(home, ".pi", "agent"));
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
  const feature = join(root, "trees", "feature");
  await mkdir(feature, { recursive: true });
  git(feature, "init", "-q", "-b", "main");
  git(
    feature,
    "-c",
    "user.email=t@example.com",
    "-c",
    "user.name=T",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "base",
  );
  const rootTree = join(root, "trees", "root");
  git(feature, "worktree", "add", "-q", "-b", "root", rootTree);
  for (const checkout of [feature, rootTree])
    await mkdir(join(checkout, "src", "app"), { recursive: true });
  const other = join(root, "other");
  await mkdir(other, { recursive: true });
  git(other, "init", "-q", "-b", "main");
  const plain = join(root, "plain");
  await mkdir(plain, { recursive: true });
  return {
    root,
    paths: resolveCakePaths({
      homeDirectory: home,
      piAgentDirectory: join(home, ".pi", "agent"),
      env: {},
    }),
    oldPath: join(feature, "src", "app"),
    newPath: join(rootTree, "src", "app"),
    other,
    plain,
    worktree: join(root, "trees", "feature-worktrees", "fix"),
  };
}

type Repositories = Awaited<ReturnType<typeof makeRepositories>>;

function layer(
  fixture: Repositories,
  options: {
    readonly records?: ReadonlyArray<WorktreeRecord>;
    readonly active?: ReadonlyArray<string>;
    readonly workers?: ReadonlyArray<{
      status: string;
      projectPath?: string;
      workingDirectory: string;
    }>;
    readonly relaunch?: (confirm: boolean) => boolean;
  } = {},
) {
  const application = ApplicationState.layer.pipe(
    Layer.provide(
      Layer.mock(ApplicationStorage, {
        load: () =>
          Effect.succeed({ state: defaultApplicationState(), source: "current" as const }),
        save: () => Effect.void,
      }),
    ),
  );
  return Layer.mergeAll(
    application,
    fakeManagedWorktrees({ records: () => Effect.succeed(options.records ?? []) }),
    fakeCakeSessionRuntimes({
      activeWorkingDirectories: () => Effect.succeed(options.active ?? []),
    }),
    Layer.effect(
      SubagentCoordinator,
      Effect.map(
        SubscriptionRef.make({
          revision: 0,
          handles: new Map(
            (options.workers ?? []).map((worker, index) => [String(index), worker as never]),
          ),
        }),
        (state) => ({ state }) as never,
      ),
    ),
    makeProjectRepointsLive(fixture.paths).pipe(Layer.provide(makeGitLive())),
    ...(options.relaunch
      ? [
          Layer.succeed(ApplicationRelaunch, {
            relaunch: (confirmation) => Effect.succeed(options.relaunch!(Boolean(confirmation))),
          }),
        ]
      : []),
  );
}

const register = (fixture: Repositories) =>
  Effect.gen(function* () {
    yield* (yield* ApplicationState).initialize();
    yield* upsertProject(fixture.oldPath, "App");
    yield* upsertProject(fixture.other, "Other");
  });

const failure = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, { onFailure: (error) => error.message, onSuccess: () => "succeeded" });

describe("projects.repoint", () => {
  it.live("records the move to another checkout and relaunches without asking from the UI", () =>
    Effect.promise(makeRepositories).pipe(
      Effect.flatMap((fixture) => {
        const confirmations: boolean[] = [];
        return Effect.gen(function* () {
          yield* register(fixture);
          // Symlinked input resolves to the canonical checkout path.
          const link = join(fixture.root, "link");
          yield* Effect.promise(() => symlink(fixture.newPath, link));

          const result = yield* repoint(
            { path: fixture.oldPath, newPath: link },
            { confirmRestart: false },
          );

          expect(result).toMatchObject({
            path: fixture.oldPath,
            newPath: fixture.newPath,
            name: "App",
            restart: "relaunching",
          });
          expect(confirmations).toEqual([false]);
          expect(
            yield* Effect.promise(() => readProjectRepointJournal(fixture.paths)),
          ).toMatchObject({
            oldPath: fixture.oldPath,
            newPath: fixture.newPath,
            phase: "requested",
          });
        }).pipe(
          Effect.provide(
            layer(fixture, {
              relaunch: (confirm) => {
                confirmations.push(confirm);
                return true;
              },
            }),
          ),
        );
      }),
    ),
  );

  it.live(
    "asks before an agent-requested restart and stays pending when declined or headless",
    () =>
      Effect.promise(makeRepositories).pipe(
        Effect.flatMap((fixture) =>
          Effect.gen(function* () {
            yield* register(fixture);
            const result = yield* repoint(
              { path: fixture.oldPath, newPath: fixture.newPath },
              { confirmRestart: true },
            );
            expect(result.restart).toBe("pending");
          }).pipe(Effect.provide(layer(fixture, { relaunch: (confirm) => !confirm }))),
        ),
      ),
  );

  it.live("validates the new folder and refuses while Project work is running", () =>
    Effect.promise(makeRepositories).pipe(
      Effect.flatMap((fixture) => {
        const records: WorktreeRecord[] = [
          {
            projectPath: fixture.oldPath,
            worktreePath: fixture.worktree,
            branch: "fix",
            baseBranch: "main",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ];
        const attempt = (newPath: string, options: Parameters<typeof layer>[1] = {}) =>
          Effect.gen(function* () {
            yield* register(fixture);
            return yield* failure(
              repoint({ path: fixture.oldPath, newPath }, { confirmRestart: false }),
            );
          }).pipe(Effect.provide(layer(fixture, options)));
        return Effect.gen(function* () {
          expect(yield* attempt(join(fixture.root, "missing"))).toContain("No folder exists");
          expect(yield* attempt("relative/path")).toContain("absolute path");
          expect(yield* attempt(fixture.other)).toContain("already registered");
          expect(yield* attempt(fixture.oldPath)).toContain("already uses");
          expect(yield* attempt(fixture.plain)).toContain("not a Git repository or worktree");
          expect(yield* attempt(join(fixture.oldPath, ".."))).toContain("cannot contain");
          // Root-cwd session, Project Chat or worktree session streaming.
          expect(yield* attempt(fixture.newPath, { active: [fixture.oldPath] })).toContain(
            "running work",
          );
          expect(
            yield* attempt(fixture.newPath, { records, active: [fixture.worktree] }),
          ).toContain("running work");
          expect(
            yield* attempt(fixture.newPath, {
              workers: [
                {
                  status: "running",
                  projectPath: fixture.oldPath,
                  workingDirectory: fixture.worktree,
                },
              ],
            }),
          ).toContain("running work");
          // Another Project's activity does not block.
          expect(
            yield* attempt(fixture.newPath, { active: [fixture.other], relaunch: () => true }),
          ).toBe("succeeded");
          expect(
            yield* Effect.promise(() => readProjectRepointJournal(fixture.paths)),
          ).toBeDefined();
        });
      }),
    ),
  );

  it.live("keeps active managed worktrees in the same repository", () =>
    Effect.promise(makeRepositories).pipe(
      Effect.flatMap((fixture) =>
        Effect.gen(function* () {
          yield* Effect.sync(() =>
            git(fixture.oldPath, "worktree", "add", "-q", "-b", "fix", fixture.worktree),
          );
          yield* register(fixture);
          const otherRepository = join(fixture.other, "app");
          yield* Effect.promise(() => mkdir(otherRepository));
          expect(
            yield* failure(
              repoint(
                { path: fixture.oldPath, newPath: otherRepository },
                { confirmRestart: false },
              ),
            ),
          ).toContain("active managed worktrees");
        }).pipe(
          Effect.provide(
            layer(fixture, {
              records: [
                {
                  projectPath: fixture.oldPath,
                  worktreePath: fixture.worktree,
                  branch: "fix",
                  baseBranch: "main",
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
            }),
          ),
        ),
      ),
    ),
  );
});
