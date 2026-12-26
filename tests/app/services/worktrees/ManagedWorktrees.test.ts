import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem, Layer, Queue, Ref, Stream } from "effect";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect } from "vitest";
import { defaultProjectSettings } from "../../../../src/contracts/application/application-data";
import type {
  ManagedWorktreeCatalogUpdate,
  WorktreeRecord,
} from "../../../../src/contracts/worktrees/managed-worktree-data";
import { WorktreeStatusIcon } from "../../../../src/renderer/components/worktree-status-icon";
import { WorktreeCatalog } from "../../../../src/renderer/models/WorktreeCatalog";
import { applyManagedWorktreeCatalogUpdate } from "../../../../src/renderer/reducers/WorktreeCatalogReducer";
import { BootstrapLive } from "../../../../src/main/BootstrapLive";
import { Git, GitError, type GitRunner } from "../../../../src/services/git/Git";
import { makeGitLive } from "../../../../src/services/git/GitLive";
import {
  WorktreeStorage,
  WorktreeStorageError,
} from "../../../../src/services/storage/WorktreeStorage";
import { ManagedWorktrees } from "../../../../src/services/worktrees/ManagedWorktrees";
import { ManagedWorktreesLive } from "../../../../src/services/worktrees/ManagedWorktreesLive";
import { createCheckout } from "../../../../src/domain/worktrees/worktreeCreation";
import {
  WorktreeCommandError,
  WorktreeCommands,
  type WorktreeCommandRequest,
} from "../../../../src/services/worktrees/WorktreeCommands";
import type { WorktreeLifecycle } from "../../../../src/services/worktrees/ManagedWorktrees";
import { mkdirSync, rmSync } from "node:fs";

const record = (projectPath: string, worktreePath: string, branch: string): WorktreeRecord => ({
  projectPath,
  worktreePath,
  branch,
  baseBranch: "main",
  createdAt: new Date(0).toISOString(),
  state: "active",
});

const makeStorageLayer = (initial: ReadonlyArray<WorktreeRecord>) =>
  Layer.effect(
    WorktreeStorage,
    Effect.gen(function* () {
      const records = yield* Ref.make(initial);
      return WorktreeStorage.of({
        load: () => Ref.get(records),
        save: (next) => Ref.set(records, next),
      });
    }),
  );

const builtIn: WorktreeLifecycle = {};
const retireLanded = { lifecycle: builtIn, retireActive: false };

const commandFailure = (label = "setup") =>
  new WorktreeCommandError({
    label,
    reason: "exit",
    logPath: "/logs/worktree.log",
    message: `The worktree ${label} command failed with exit code 1.`,
  });

/** Configured commands never run a real shell in these tests. */
const makeCommandsLayer = (
  run: (request: WorktreeCommandRequest) => Effect.Effect<unknown, WorktreeCommandError> = () =>
    Effect.void,
) => Layer.succeed(WorktreeCommands, { run: (request) => Effect.asVoid(run(request)) });

/** Native provenance plumbing only. Attribution itself is covered with real Git fixtures. */
const contributionGit = () => {
  const refs = new Map<string, string>();
  const messages = new Map<string, string>();
  let sequence = 0;
  return (args: ReadonlyArray<string>): string | Error | undefined => {
    if (args[0] === "rev-parse" && args.at(-1)?.endsWith("^{commit}")) {
      const ref = args.at(-1)!.replace(/\^\{commit\}$/, "");
      return ref.startsWith("refs/cake/contributions/")
        ? (refs.get(ref) ?? new Error("Missing contribution ref"))
        : messages.has(ref)
          ? ref
          : "head";
    }
    if (args[0] === "rev-parse" && args.at(-1)?.endsWith("^{tree}")) return "tree";
    if (args[0] === "show" && args.includes("--format=%B"))
      return messages.get(args.at(-1)!) ?? new Error("Missing checkpoint");
    if (args.includes("commit-tree")) {
      const revision = `snapshot-${++sequence}`;
      messages.set(revision, args.at(-1)!);
      return revision;
    }
    if (args[0] === "update-ref" && args[1]?.startsWith("refs/cake/contributions/")) {
      refs.set(args[1], args[2]!);
      return "";
    }
    if (args[0] === "merge-tree" && !args.includes("--name-only")) return "tree";
    return undefined;
  };
};
const makeLiveLayer = (initial: ReadonlyArray<WorktreeRecord>, runner: GitRunner) => {
  const provenance = contributionGit();
  return Layer.mergeAll(
    makeStorageLayer(initial),
    makeGitLive(async (cwd, args) => {
      const response = provenance(args);
      if (response instanceof Error) throw response;
      return response ?? runner(cwd, args);
    }),
    BootstrapLive,
    makeCommandsLayer(),
  );
};

const makeLayer = (
  initial: ReadonlyArray<WorktreeRecord>,
  options?: {
    readonly commonDirectory?: (workingDirectory: string) => string;
    readonly save?: (
      records: ReadonlyArray<WorktreeRecord>,
    ) => Effect.Effect<void, WorktreeStorageError>;
    readonly run?: (
      workingDirectory: string,
      arguments_: ReadonlyArray<string>,
    ) => Effect.Effect<string, GitError> | undefined;
    readonly onRun?: (
      workingDirectory: string,
      arguments_: ReadonlyArray<string>,
    ) => Effect.Effect<void>;
    /** Every configured create, setup or remove command. */
    readonly runCommand?: (
      request: WorktreeCommandRequest,
    ) => Effect.Effect<unknown, WorktreeCommandError>;
    /** Checkout path → branch, shared with fake configured commands. */
    readonly checkouts?: Map<string, string>;
    readonly provenance?: ReturnType<typeof contributionGit>;
  },
) => {
  // A minimal stateful checkout table: `worktree add` creates the directory and `worktree list`
  // reports it, as real Git would, so the engine can locate what it created.
  const checkouts = options?.checkouts ?? new Map<string, string>();
  for (const entry of initial)
    if (["active", "landed"].includes(entry.state ?? "active"))
      checkouts.set(entry.checkoutPath ?? entry.worktreePath, entry.branch);
  const storage = Layer.effect(
    WorktreeStorage,
    Effect.gen(function* () {
      const records = yield* Ref.make(initial);
      return WorktreeStorage.of({
        load: () => Ref.get(records),
        save: options?.save ?? ((next) => Ref.set(records, next)),
      });
    }),
  );
  const provenance = options?.provenance ?? contributionGit();
  const git = Layer.succeed(
    Git,
    Git.of({
      run: (workingDirectory, arguments_) => {
        const respond = <A, E>(effect: Effect.Effect<A, E>) =>
          (options?.onRun?.(workingDirectory, arguments_) ?? Effect.void).pipe(
            Effect.andThen(effect),
          );
        const contribution = provenance(arguments_);
        if (contribution !== undefined)
          return respond(
            contribution instanceof Error
              ? Effect.fail(
                  new GitError({
                    operation: "contribution",
                    workingDirectory,
                    message: contribution.message,
                  }),
                )
              : Effect.succeed(contribution),
          );
        const overridden = options?.run?.(workingDirectory, arguments_);
        if (overridden) return respond(overridden);
        const [command, ...args] = arguments_;
        if (
          command === "rev-parse" &&
          args[0] === "--path-format=absolute" &&
          args[1] === "--git-common-dir"
        )
          return respond(
            Effect.succeed(
              `${options?.commonDirectory?.(workingDirectory) ?? workingDirectory}/.git\n`,
            ),
          );
        if (command === "worktree" && args[0] === "add" && args[1] && args[2])
          return respond(
            Effect.sync(() => {
              mkdirSync(args[1]!, { recursive: true });
              checkouts.set(args[1]!, args[2]!);
              return "";
            }),
          );
        if (command === "worktree" && args[0] === "remove")
          return respond(
            Effect.sync(() => {
              const target = args.at(-1)!;
              rmSync(target, { recursive: true, force: true });
              checkouts.delete(target);
              return "";
            }),
          );
        if (command === "worktree" && args[0] === "list")
          return respond(
            Effect.succeed(
              [...checkouts]
                .map(
                  ([path, branch]) => `worktree ${path}\nHEAD head\nbranch refs/heads/${branch}\n`,
                )
                .join("\n"),
            ),
          );
        if (command === "rev-parse" && args[0] === "--show-prefix")
          return respond(Effect.succeed("\n"));
        if (command === "status") return respond(Effect.succeed(""));
        if (command === "rev-list") return respond(Effect.succeed("1\n"));
        if (command === "merge-base")
          return respond(
            Effect.fail(
              new GitError({ operation: "merge-base", workingDirectory: "", message: "no" }),
            ),
          );
        if (command === "rev-parse" && args[0] === "--abbrev-ref")
          return respond(
            Effect.succeed(
              `${initial.find((entry) => entry.worktreePath === workingDirectory)?.branch ?? "main"}\n`,
            ),
          );
        if (command === "rev-parse" && args[0] === "--git-path")
          return respond(
            Effect.succeed(
              args
                .filter((_, index) => index % 2 === 1)
                .map((marker) => `.git/${marker}\n`)
                .join(""),
            ),
          );
        if (command === "rev-parse" && args[0] === "--symbolic-full-name")
          return respond(
            Effect.succeed(`refs/heads/${checkouts.get(workingDirectory) ?? "main"}\n`),
          );
        if (command === "rev-parse" && args[0] === "--verify" && args[1] === "HEAD")
          return respond(Effect.succeed("head\n"));
        if (command === "rev-parse" && args[0] === "--verify")
          return respond(
            Effect.fail(
              new GitError({ operation: "rev-parse", workingDirectory: "", message: "no" }),
            ),
          );
        if (command === "rev-parse") return respond(Effect.succeed("head\n"));
        return respond(Effect.succeed(""));
      },
    }),
  );
  return Layer.mergeAll(storage, git, BootstrapLive, makeCommandsLayer(options?.runCommand));
};

describe("ManagedWorktrees Effect service", () => {
  it.effect("rejects stale validated HEAD before any landing mutation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const worktreePath = `${temporary}/source`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fileSystem.makeDirectory(worktreePath);
        const mutations: string[] = [];
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([record(repository, worktreePath, "agent/source")], {
              commonDirectory: () => repository,
              run: (_cwd, args) => {
                if (["rebase", "merge", "commit"].includes(args[0] ?? ""))
                  mutations.push(args[0] ?? "");
                return undefined;
              },
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const result = yield* (yield* ManagedWorktrees)
            .land(worktreePath, "auto", {
              strategy: "preserve",
              expectedSourceCommit: "old-validated-head",
            })
            .pipe(Effect.result);
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: { message: expect.stringContaining("HEAD changed") },
          });
          expect(mutations).toEqual([]);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each([
    "origin-default",
    "current-fallback",
    "detached-fallback",
    "explicit-root",
    "active-parent",
    "landed-parent",
    "resolved-parent",
    "discarded-parent",
    "foreign-parent",
    "missing-parent",
    "detached-explicit",
  ] as const)("preserves domain base selection and ownership: %s", (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const parentPath = `${temporary}/parent`;
        yield* fs.makeDirectory(`${repository}/.git`, { recursive: true });
        if (scenario !== "missing-parent") yield* fs.makeDirectory(parentPath);
        const isParent = scenario.endsWith("parent");
        const state =
          scenario === "landed-parent"
            ? "landed"
            : scenario === "resolved-parent"
              ? "resolved"
              : scenario === "discarded-parent"
                ? "discarded"
                : "active";
        const initial = isParent
          ? [
              {
                ...record(
                  scenario === "foreign-parent" ? `${temporary}/other` : repository,
                  parentPath,
                  "agent/parent",
                ),
                state,
              } satisfies WorktreeRecord,
            ]
          : [];
        const detached = scenario.startsWith("detached");
        const calls: Array<ReadonlyArray<string>> = [];
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer(initial, {
              commonDirectory: () => repository,
              run: (_cwd, args) => {
                calls.push(args);
                if (args[0] === "symbolic-ref")
                  return scenario === "origin-default"
                    ? Effect.succeed("origin/trunk\n")
                    : Effect.fail(
                        new GitError({
                          operation: "symbolic-ref",
                          workingDirectory: repository,
                          message: "no remote",
                        }),
                      );
                if (args[0] === "rev-parse" && args[1] === "--show-toplevel")
                  return Effect.succeed(repository);
                if (args[0] === "rev-parse" && args[1] === "--abbrev-ref")
                  return Effect.succeed(detached ? "HEAD" : "topic");
                if (args[0] === "rev-parse" && !args[1]?.startsWith("--"))
                  return Effect.succeed(`commit:${args[1]}`);
                return undefined;
              },
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const base = isParent
            ? `${parentPath}/`
            : scenario === "explicit-root" || scenario === "detached-explicit"
              ? `${repository}/`
              : undefined;
          const result = yield* Effect.result(createCheckout(repository, base, "base-rules"));
          const rejected = [
            "resolved-parent",
            "discarded-parent",
            "foreign-parent",
            "missing-parent",
            "detached-explicit",
          ].includes(scenario);
          if (rejected) {
            expect(result).toMatchObject({ _tag: "Failure" });
            expect(yield* worktrees.records()).toEqual(initial);
            expect(calls.some((args) => args[0] === "worktree")).toBe(false);
          } else {
            const expectedBranch = isParent
              ? "agent/parent"
              : scenario === "origin-default"
                ? "trunk"
                : detached
                  ? "main"
                  : "topic";
            const expectedRef = isParent || scenario === "explicit-root" ? "HEAD" : expectedBranch;
            expect(result).toMatchObject({
              _tag: "Success",
              success: {
                projectPath: repository,
                baseBranch: expectedBranch,
                baseCommit: `commit:${expectedRef}`,
                ...(isParent ? { parentWorktreePath: parentPath } : {}),
              },
            });
          }
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each([
    undefined,
    "focused-fix",
    "a".repeat(56) + "-------",
    "Upper",
    "",
    "bad_name",
    "a".repeat(64),
  ])("preserves default, truncated and invalid naming rules: %s", (requestedName) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/Example Repo`;
        yield* fs.makeDirectory(`${repository}/.git`, { recursive: true });
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([], {
              run: (_cwd, args) =>
                args[0] === "rev-parse" && args[1] === "--show-toplevel"
                  ? Effect.succeed(repository)
                  : undefined,
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const result = yield* Effect.result(createCheckout(repository, undefined, requestedName));
          const valid =
            requestedName === undefined ||
            requestedName === "focused-fix" ||
            requestedName.length === 63;
          if (valid) {
            expect(result._tag).toBe("Success");
            if (result._tag !== "Success") return;
            const prefix =
              requestedName === undefined
                ? "example-repo"
                : requestedName.slice(0, 56).replace(/-+$/, "");
            expect(result.success.branch).toMatch(new RegExp(`^agent/${prefix}-[a-f0-9]{6}$`));
            expect(result.success.worktreePath).toBe(
              `${yield* fs.realPath(temporary)}/.example-repo-worktrees/${result.success.branch.slice(6)}`,
            );
          } else
            expect(result).toMatchObject({
              _tag: "Failure",
              failure: { message: "Invalid worktree name" },
            });
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("retries branch and directory collisions before materializing the chosen name", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        yield* fs.makeDirectory(`${repository}/.git`, { recursive: true });
        const rejected: string[] = [];
        let probes = 0;
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([], {
              run: (_cwd, args) => {
                if (args[0] === "rev-parse" && args[1] === "--show-toplevel")
                  return Effect.succeed(repository);
                if (args[0] !== "rev-parse" || !args[3]?.startsWith("refs/heads/agent/"))
                  return undefined;
                probes += 1;
                if (probes > 2) return undefined;
                const name = args[3].replace("refs/heads/agent/", "");
                rejected.push(`agent/${name}`);
                return probes === 1
                  ? Effect.succeed("existing-branch")
                  : fs
                      .makeDirectory(`${temporary}/.repo-worktrees/${name}`, { recursive: true })
                      .pipe(
                        Effect.orDie,
                        Effect.andThen(
                          Effect.fail(
                            new GitError({
                              operation: "rev-parse",
                              workingDirectory: repository,
                              message: "no branch",
                            }),
                          ),
                        ),
                      );
              },
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const created = yield* createCheckout(repository, undefined, "collision");
          expect(probes).toBe(3);
          expect(rejected).not.toContain(created.branch);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("runs a slow setup command without blocking the repository's other worktrees", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const existingPath = `${temporary}/existing`;
        yield* fs.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fs.makeDirectory(existingPath);
        const setupStarted = yield* Deferred.make<void>();
        const finishSetup = yield* Deferred.make<void>();
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([record(repository, existingPath, "agent/existing")], {
              commonDirectory: () => repository,
              runCommand: (request) =>
                request.label === "setup"
                  ? Deferred.succeed(setupStarted, undefined).pipe(
                      Effect.andThen(Deferred.await(finishSetup)),
                    )
                  : Effect.void,
              run: (_cwd, args) =>
                args[0] === "rev-parse" && args[1] === "--show-toplevel"
                  ? Effect.succeed(repository)
                  : undefined,
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const first = yield* createCheckout(repository, undefined, "first", {
            ...defaultProjectSettings(),
            worktreeSetupCommands: "setup",
          }).pipe(Effect.forkScoped);
          yield* Deferred.await(setupStarted);
          // Both finish while the first worktree's setup is still running.
          yield* worktrees.discard(existingPath, false, builtIn);
          const second = yield* createCheckout(repository, undefined, "second");
          expect(first.pollUnsafe()).toBeUndefined();
          yield* Deferred.succeed(finishSetup, undefined);
          const created = yield* Fiber.join(first);
          expect(created.branch).not.toBe(second.branch);
          expect((yield* worktrees.records()).map((entry) => [entry.branch, entry.state])).toEqual([
            ["agent/existing", "discarded"],
            [second.branch, "active"],
            [created.branch, "active"],
          ]);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each([
    "creation-command",
    "synchronous-setup",
    "configured-rollback",
    "background-setup",
  ] as const)("preserves rollback and setup ownership after %s failure", (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const trees = `${temporary}/trees`;
        yield* fs.makeDirectory(`${repository}/.git`, { recursive: true });
        const calls: Array<ReadonlyArray<string>> = [];
        const commands: WorktreeCommandRequest[] = [];
        const checkouts = new Map<string, string>();
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([], {
              checkouts,
              runCommand: (request) =>
                Effect.suspend(() => {
                  commands.push(request);
                  if (request.label === "create" && scenario === "configured-rollback") {
                    // A tool that chooses its own location for the reserved branch.
                    const branch = `agent/${request.logName}`;
                    mkdirSync(`${trees}/${request.logName}/src`, { recursive: true });
                    checkouts.set(`${trees}/${request.logName}/src`, branch);
                    return Effect.void;
                  }
                  if (request.label === "remove") {
                    for (const [path, branch] of checkouts)
                      if (branch === `agent/${request.logName}`) {
                        rmSync(path, { recursive: true, force: true });
                        checkouts.delete(path);
                      }
                    return Effect.void;
                  }
                  return Effect.fail(commandFailure(request.label));
                }),
              run: (_cwd, args) => {
                calls.push(args);
                return args[0] === "rev-parse" && args[1] === "--show-toplevel"
                  ? Effect.succeed(repository)
                  : undefined;
              },
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const configured = scenario === "creation-command" || scenario === "configured-rollback";
          const settings = {
            ...defaultProjectSettings(),
            worktreeCreateCommand: configured ? "create {branchName}" : "",
            worktreeSetupCommands: scenario === "creation-command" ? "" : "setup",
            worktreeRemoveCommand: configured ? "remove {worktreeName} {removeReason}" : "",
          };
          const result = yield* Effect.result(
            createCheckout(
              repository,
              undefined,
              "failure",
              settings,
              scenario === "background-setup",
            ),
          );
          const reserved = calls.find((args) => args[0] === "branch" && args[1] === "--no-track");
          expect(reserved?.[2]).toMatch(/^agent\/failure-[a-f0-9]{6}$/);
          if (scenario === "background-setup") {
            expect(result._tag).toBe("Success");
            if (result._tag !== "Success") return;
            const created = result.success;
            // The failure is reported to the start that waits for it, then forgotten.
            expect(yield* Effect.result(worktrees.awaitSetup(created.worktreePath))).toMatchObject({
              _tag: "Failure",
              failure: {
                operation: "ManagedWorktrees.setup",
                message: "The worktree setup command failed with exit code 1.",
              },
            });
            yield* worktrees.awaitSetup(created.worktreePath);
            expect(yield* worktrees.records()).toEqual([created]);
            expect(calls.some((args) => args[1] === "remove")).toBe(false);
            return;
          }
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: {
              message: `The worktree ${scenario === "creation-command" ? "create" : "setup"} command failed with exit code 1.`,
            },
          });
          expect(yield* worktrees.records()).toEqual([]);
          expect(checkouts.size).toBe(0);
          expect(calls).toContainEqual(["branch", "-D", reserved?.[2]]);
          const gitRemoved = calls.some(
            (args) => args[0] === "worktree" && args[1] === "remove" && args[2] === "--force",
          );
          expect(gitRemoved).toBe(scenario === "synchronous-setup");
          expect(
            commands
              .filter((request) => request.label === "remove")
              .map((request) => request.script),
          ).toEqual(
            scenario === "configured-rollback"
              ? [`remove '${reserved?.[2]?.slice("agent/".length)}' 'rollback'`]
              : [],
          );
          if (scenario === "configured-rollback")
            expect(commands[0]).toMatchObject({ label: "create", workingDirectory: repository });
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each(["discard", "resolve"] as const)(
    "keeps a stacked landing target while its child still exists during %s",
    (operation) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const parentPath = `${temporary}/parent`;
          const childPath = `${temporary}/child`;
          for (const directory of [`${repository}/.git`, parentPath, childPath])
            yield* fileSystem.makeDirectory(directory, { recursive: true });
          const parent = {
            ...record(repository, parentPath, "agent/parent"),
            state: "landed" as const,
            landedSourceCommit: "acknowledged",
          };
          const child = {
            ...record(repository, childPath, "agent/child"),
            parentWorktreePath: parentPath,
            baseBranch: parent.branch,
          };
          const mutations: string[] = [];
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer([parent, child], {
                commonDirectory: () => repository,
                run: (_cwd, args) => {
                  if (args[0] === "rev-list") return Effect.succeed("0\n");
                  if (args[0] === "worktree" || args[0] === "branch") mutations.push(args[0]);
                  return undefined;
                },
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            const result = yield* Effect.result(
              operation === "discard"
                ? worktrees.discard(parentPath, false, builtIn)
                : worktrees.cleanupResolved(parentPath, retireLanded),
            );
            expect(result).toMatchObject({ _tag: "Failure" });
            expect(yield* worktrees.records()).toEqual([parent, child]);
            expect(mutations).toEqual([]);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each(["discard", "missing"] as const)(
    "releases a %s worktree's landing reservations and promotes the next worktree",
    (removal) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const firstPath = `${temporary}/first`;
          const secondPath = `${temporary}/second`;
          for (const directory of [`${repository}/.git`, firstPath, secondPath])
            yield* fileSystem.makeDirectory(directory, { recursive: true });
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer(
                [
                  record(repository, firstPath, "agent/first"),
                  record(repository, secondPath, "agent/second"),
                ],
                { commonDirectory: () => repository },
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            yield* worktrees.prepareLanding(firstPath, "first");
            yield* worktrees.prepareLanding(secondPath, "second");
            if (removal === "discard") yield* worktrees.discard(firstPath, false, builtIn);
            else {
              yield* fileSystem.remove(firstPath, { recursive: true });
              expect(yield* worktrees.status(firstPath)).toBeUndefined();
            }
            expect(yield* worktrees.status(secondPath)).toMatchObject({
              landingState: "running",
              landingOperationId: "second",
            });
            yield* worktrees.cancelLanding(secondPath, "second");
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );
  it.effect.each(["land", "rebase"] as const)(
    "refuses %s after the source checkout switched branches",
    (operation) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/source`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath);
          const mutations: string[] = [];
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer([record(repository, worktreePath, "agent/source")], {
                commonDirectory: () => repository,
                run: (cwd, args) => {
                  if (cwd === worktreePath && args[0] === "rev-parse" && args[1] === "--abbrev-ref")
                    return Effect.succeed("unrelated\n");
                  if (args[0] === "rebase" || args[0] === "merge") mutations.push(args[0]);
                  return undefined;
                },
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            const result = yield* Effect.result(
              operation === "land"
                ? worktrees
                    .land(worktreePath, "source", { strategy: "preserve" })
                    .pipe(Effect.asVoid)
                : worktrees.rebase(worktreePath).pipe(Effect.asVoid),
            );
            expect(result).toMatchObject({ _tag: "Failure" });
            expect(mutations).toEqual([]);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );
  it.effect.each(["dirty", "ahead", "remove-failure", "branch-failure"] as const)(
    "reports unsafe cleanup and preserves the branch on a failed deletion: %s",
    (scenario) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/source`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath);
          const initial: WorktreeRecord = {
            ...record(repository, worktreePath, "agent/source"),
            state: "landed",
            landedSourceCommit: "acknowledged",
          };
          const mutations: string[] = [];
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer([initial], {
                commonDirectory: () => repository,
                run: (cwd, args) => {
                  if (args[0] === "status" && cwd === worktreePath)
                    return Effect.succeed(scenario === "dirty" ? "?? later.txt\n" : "");
                  if (args[0] === "rev-list")
                    return Effect.succeed(scenario === "ahead" ? "1\n" : "0\n");
                  if (
                    args[0] === "rev-parse" &&
                    args[1] === "--verify" &&
                    args[3]?.startsWith("refs/heads/")
                  )
                    return Effect.succeed("head");
                  if (args[0] === "merge-base" && args[1] === "--is-ancestor")
                    return Effect.succeed("");
                  if (
                    (args[0] === "worktree" && args[1] === "remove") ||
                    (args[0] === "update-ref" && args[1] === "-d")
                  ) {
                    mutations.push(args[0]);
                    if (
                      (scenario === "remove-failure" && args[0] === "worktree") ||
                      (scenario === "branch-failure" && args[0] === "update-ref")
                    )
                      return Effect.fail(
                        new GitError({
                          operation: "cleanup",
                          workingDirectory: cwd,
                          message: "checkout busy",
                        }),
                      );
                  }
                  return undefined;
                },
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            expect(
              yield* Effect.result(worktrees.cleanupResolved(worktreePath, retireLanded)),
            ).toMatchObject({
              _tag: scenario === "branch-failure" ? "Success" : "Failure",
            });
            expect(yield* worktrees.records()).toEqual([
              scenario === "dirty" || scenario === "ahead"
                ? initial
                : {
                    ...initial,
                    contributionRef: expect.stringMatching(/^refs\/cake\/contributions\//),
                    ...(scenario === "branch-failure"
                      ? { state: "resolved", resolvedFrom: "landed" }
                      : { retiringSourceCommit: "head" }),
                  },
            ]);
            if (scenario === "dirty" || scenario === "ahead") expect(mutations).toEqual([]);
            if (scenario === "remove-failure") expect(mutations).toEqual(["worktree"]);
            if (scenario === "branch-failure")
              expect(mutations).toEqual(["worktree", "update-ref"]);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect(
    "dismisses durable landing intent without resurrecting it or clearing a newer reservation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/source`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath);
          const initial = {
            ...record(repository, worktreePath, "agent/source"),
            pendingStrategy: "squash" as const,
          };
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(makeLayer([initial], { commonDirectory: () => repository })),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            yield* worktrees.prepareLanding(worktreePath, "current");
            yield* worktrees.cancelLanding(worktreePath, "older");
            expect((yield* worktrees.records())[0]?.pendingStrategy).toBe("squash");
            expect(yield* worktrees.land(worktreePath, "current", { strategy: "squash" })).toEqual({
              outcome: "proposal",
            });
            expect((yield* worktrees.status(worktreePath))?.landingState).toBeUndefined();
            // Even with no admission, a delayed cancellation cannot dismiss a newer pause.
            yield* worktrees.cancelLanding(worktreePath, "older");
            expect((yield* worktrees.records())[0]).toMatchObject({
              pendingStrategy: "squash",
              pendingLandingOperationId: "current",
            });
            yield* worktrees.cancelLanding(worktreePath, "current");
            expect((yield* worktrees.records())[0]?.pendingStrategy).toBeUndefined();
            expect((yield* worktrees.status(worktreePath))?.landingState).toBeUndefined();
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("accepts a requested squash proposal from durable pause metadata after restart", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const worktreePath = `${temporary}/source`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fileSystem.makeDirectory(worktreePath);
        const initial = {
          ...record(repository, worktreePath, "agent/source"),
          pendingStrategy: "squash" as const,
        };
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(makeLayer([initial], { commonDirectory: () => repository })),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          yield* worktrees.proposeSquashMessage({
            workspacePath: worktreePath,
            subject: "Recovered squash",
          });
          expect(yield* worktrees.status(worktreePath)).toMatchObject({ squashMessageReady: true });
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each(["preserve", "squash"] as const)(
    "protects dirty target changes with %s landing",
    (strategy) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/source`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath);
          const mutations: string[] = [];
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer([record(repository, worktreePath, "agent/source")], {
                commonDirectory: () => repository,
                run: (cwd, args) => {
                  if (args[0] === "status" && cwd === repository)
                    return Effect.succeed("M  staged.txt\n");
                  if (["rebase", "merge", "commit", "reset"].includes(args[0] ?? ""))
                    mutations.push(args[0] ?? "");
                  return undefined;
                },
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            const result = yield* Effect.result(
              worktrees.land(worktreePath, "land", {
                strategy,
                message: "Squash",
                allowDirtyTarget: true,
              }),
            );
            expect(result._tag).toBe(strategy === "squash" ? "Failure" : "Success");
            if (strategy === "squash") expect(mutations).toEqual([]);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );
  it.effect(
    "recovers a historical source checkpoint without hiding commits made before recovery",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/source`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath);
          const initial = {
            ...record(repository, worktreePath, "agent/source"),
            state: "landed" as const,
          };
          const calls: Array<ReadonlyArray<string>> = [];
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer([initial], {
                commonDirectory: () => repository,
                run: (cwd, args) => {
                  calls.push(args);
                  if (args[0] === "reflog")
                    return Effect.succeed("rewritten-target\nold-target\nbase\n");
                  if (args[0] === "merge-base" && args[1] !== "--is-ancestor")
                    return Effect.succeed(args[2] === "old-target" ? "landed-source\n" : "base\n");
                  if (args[0] === "merge-base" && args[1] === "--is-ancestor")
                    return args[2] === "base"
                      ? Effect.succeed("")
                      : Effect.fail(
                          new GitError({
                            operation: "merge-base",
                            workingDirectory: cwd,
                            message: "not ancestor",
                          }),
                        );
                  if (args[0] === "rev-list" && args.includes("^landed-source"))
                    return Effect.succeed("2\n");
                  if (args[0] === "rev-list") return Effect.succeed("18\n");
                  if (args[0] === "status" && cwd === worktreePath)
                    return Effect.succeed("?? scratch.txt\n");
                  return undefined;
                },
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            expect(yield* worktrees.status(worktreePath)).toMatchObject({
              aheadCount: 2,
              dirtyCount: 1,
              record: { landedSourceCommit: "landed-source" },
            });
            expect(yield* worktrees.records()).toMatchObject([
              { landedSourceCommit: "landed-source" },
            ]);
            expect(
              yield* Effect.result(worktrees.land(worktreePath, "dirty", { strategy: "preserve" })),
            ).toMatchObject({ _tag: "Failure" });
            expect(calls.some((args) => args[0] === "rebase" || args[0] === "merge")).toBe(false);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("replays again if the target advances between final replay and fast-forward", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const source = `${temporary}/source`;
        for (const directory of [`${repository}/.git`, source])
          yield* fs.makeDirectory(directory, { recursive: true });
        let target = "original";
        const mutations: string[] = [];
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([record(repository, source, "agent/source")], {
              commonDirectory: () => repository,
              run: (cwd, args) => {
                if (args[0] === "rev-parse" && args[1] === "main") return Effect.succeed(target);
                if (args[0] === "rebase")
                  return Effect.sync(() => {
                    mutations.push(args.join(" "));
                    return "";
                  });
                if (cwd === repository && args[0] === "merge")
                  return Effect.gen(function* () {
                    mutations.push(args.join(" "));
                    if (target === "original") {
                      target = "advanced";
                      return yield* new GitError({
                        operation: "merge",
                        workingDirectory: cwd,
                        message: "not a fast-forward",
                      });
                    }
                    return "";
                  });
                return undefined;
              },
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          expect(yield* worktrees.land(source, "land", { strategy: "preserve" })).toMatchObject({
            outcome: "landed",
          });
          expect(mutations).toEqual([
            "rebase original",
            "merge --ff-only head",
            "rebase advanced",
            "merge --ff-only head",
          ]);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("uses the latest persisted checkpoint after waiting in the landing queue", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const worktreePath = `${temporary}/source`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fileSystem.makeDirectory(worktreePath);
        const initial = {
          ...record(repository, worktreePath, "agent/source"),
          state: "landed" as const,
          landedSourceCommit: "old-source",
        };
        const mergeStarted = yield* Deferred.make<void>();
        const finishMerge = yield* Deferred.make<void>();
        let head = "new-source";
        const rebases: Array<ReadonlyArray<string>> = [];
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([initial], {
              commonDirectory: () => repository,
              run: (_cwd, args) => {
                if (args[0] === "rev-list" && args.length === 5)
                  return Effect.succeed(args.includes(`^${head}`) ? "0\n" : "1\n");
                if (args[0] === "rev-parse" && args[1] === "HEAD")
                  return Effect.succeed(`${head}\n`);
                if (args[0] === "rev-parse" && args[1] === "main")
                  return Effect.succeed("rewritten-target\n");
                if (args[0] === "merge-base" && args[1] === "--is-ancestor")
                  return args[2] === "rebased-source" ? Effect.succeed("") : undefined;
                if (args[0] === "rebase")
                  return Effect.sync(() => {
                    rebases.push(args);
                    head = "rebased-source";
                    return "";
                  });
                if (args[0] === "merge")
                  return Deferred.succeed(mergeStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(finishMerge)),
                    Effect.as(""),
                  );
                return undefined;
              },
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const first = yield* worktrees
            .land(worktreePath, "first", { strategy: "preserve" })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(mergeStarted);
          const second = yield* worktrees
            .land(worktreePath, "second", { strategy: "preserve" })
            .pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          expect(second.pollUnsafe()).toBeUndefined();
          yield* Deferred.succeed(finishMerge, undefined);
          expect(yield* Fiber.join(first)).toMatchObject({ outcome: "landed" });
          expect(yield* Fiber.join(second)).toEqual({ outcome: "landed" });
          expect(rebases).toEqual([["rebase", "--onto", "rewritten-target", "old-source"]]);
          expect(yield* worktrees.records()).toMatchObject([
            { landedSourceCommit: "rebased-source" },
          ]);
          expect(yield* worktrees.status(worktreePath)).toMatchObject({ aheadCount: 0 });
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each(["preserve", "squash"] as const)(
    "checkpoints the source actually landed with %s, not commits added after the merge",
    (strategy) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/source`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath);
          let sourceHead = "source-to-land";
          let targetHead = "target-before";
          const initial = {
            ...record(repository, worktreePath, "agent/source"),
            state: "landed" as const,
            landedSourceCommit: "old-source",
          };
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer([initial], {
                commonDirectory: () => repository,
                run: (cwd, args) => {
                  if (args[0] === "rev-parse" && args[1] === "HEAD")
                    return Effect.succeed(cwd === worktreePath ? sourceHead : targetHead);
                  if (args[0] === "rev-parse" && args[1] === "main")
                    return Effect.succeed(targetHead);
                  if (args[0] === "merge")
                    return Effect.sync(() => {
                      if (strategy === "squash") expect(args[2]).toBe("source-to-land");
                      else targetHead = "source-to-land";
                      sourceHead = "source-after-merge";
                      return "";
                    });
                  if (args[0] === "commit")
                    return Effect.sync(() => {
                      targetHead = "squash-commit";
                      return "";
                    });
                  return undefined;
                },
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            expect(
              yield* worktrees.land(worktreePath, "land", { strategy, message: "landed patch" }),
            ).toMatchObject({ outcome: "landed" });
            expect(yield* worktrees.records()).toMatchObject([
              { landedSourceCommit: "source-to-land" },
            ]);
            expect(yield* worktrees.status(worktreePath)).toMatchObject({ aheadCount: 1 });
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect.each(["landed", "discarded"] as const)(
    "retains the landing classification of a %s worktree through resolution and restoration",
    (previousState) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const worktreePath = `${temporary}/worktree`;
          yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
          if (previousState === "landed")
            yield* fileSystem.makeDirectory(worktreePath, { recursive: true });
          const initial: WorktreeRecord = {
            ...record(repository, worktreePath, "agent/restoration"),
            state: previousState,
          };
          const persisted = yield* Ref.make<ReadonlyArray<WorktreeRecord>>([initial]);
          const provenance = contributionGit();
          const live = (records: ReadonlyArray<WorktreeRecord>) =>
            ManagedWorktreesLive.pipe(
              Layer.provide(
                makeLayer(records, {
                  provenance,
                  save: (next) => Ref.set(persisted, next),
                  run: (_cwd, args) =>
                    args[0] === "rev-list"
                      ? Effect.succeed("0\n")
                      : args[0] === "merge-base" && args[1] === "--is-ancestor"
                        ? Effect.succeed("")
                        : undefined,
                  onRun: (_cwd, args) => {
                    if (args[0] === "worktree" && args[1] === "remove")
                      return fileSystem
                        .remove(worktreePath, { recursive: true, force: true })
                        .pipe(Effect.orDie);
                    if (args[0] === "worktree" && args[1] === "add")
                      return fileSystem
                        .makeDirectory(worktreePath, { recursive: true })
                        .pipe(Effect.orDie);
                    return Effect.void;
                  },
                }),
              ),
            );

          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            yield* worktrees.cleanupResolved(worktreePath, retireLanded);
            expect(yield* worktrees.records()).toEqual([
              {
                ...initial,
                state: "resolved",
                resolvedFrom: previousState,
                ...(previousState === "landed"
                  ? { contributionRef: expect.stringMatching(/^refs\/cake\/contributions\//) }
                  : {}),
              },
            ]);
            expect(yield* fileSystem.exists(worktreePath)).toBe(false);
          }).pipe(Effect.provide(live([initial])));

          // Reacquire the service from persisted records, as after restarting Cake.
          const retired = yield* Ref.get(persisted);
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            const updates = yield* Queue.unbounded<ManagedWorktreeCatalogUpdate>();
            yield* worktrees.observe().pipe(
              Stream.runForEach((update) => Queue.offer(updates, update)),
              Effect.forkScoped,
            );
            const catalog = WorktreeCatalog.create();
            applyManagedWorktreeCatalogUpdate(catalog, yield* Queue.take(updates));
            const projected = catalog.find(worktreePath);
            expect(projected?.state).toBe("resolved");
            expect(projected?.resolvedFrom).toBe(previousState);

            const expectedState = previousState === "landed" ? "landed" : "active";
            const restored = yield* worktrees.restoreResolved(worktreePath, builtIn);
            const expectedRecord = {
              ...retired[0],
              resolvedFrom: undefined,
              state: expectedState,
              ...(previousState === "landed" ? { landedSourceCommit: "head" } : {}),
            };
            expect(restored).toEqual(expectedRecord);
            expect(yield* Ref.get(persisted)).toEqual([restored]);
            expect(yield* fileSystem.exists(worktreePath)).toBe(true);
            applyManagedWorktreeCatalogUpdate(catalog, yield* Queue.take(updates));
            expect(catalog.find(worktreePath)).toBe(projected);
            expect(projected?.state).toBe(expectedState);
            expect(projected?.resolvedFrom).toBeUndefined();
            const icon = renderToStaticMarkup(
              createElement(WorktreeStatusIcon, { state: projected?.state }),
            );
            expect(icon).toContain(
              `aria-label="${previousState === "landed" ? "Merged worktree" : "Open worktree"}"`,
            );
            if (previousState === "landed") {
              expect(yield* worktrees.status(worktreePath)).toMatchObject({
                record: { state: "landed" },
                merged: true,
              });
              // A second resolve/unresolve must preserve the classification too.
              yield* worktrees.cleanupResolved(worktreePath, retireLanded);
              yield* worktrees.restoreResolved(worktreePath, builtIn);
              expect(yield* worktrees.records()).toEqual([expectedRecord]);
            }
          }).pipe(Effect.provide(live(retired)));
        }).pipe(Effect.provide(BootstrapLive)),
      ),
  );

  it.effect(
    "releases a conflicted owner, admits queued work and reacquires FIFO after repair",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const temporary = yield* fs.makeTempDirectoryScoped();
          const repository = `${temporary}/repo`;
          const firstPath = `${temporary}/first`;
          const secondPath = `${temporary}/second`;
          const thirdPath = `${temporary}/third`;
          for (const directory of [`${repository}/.git`, firstPath, secondPath, thirdPath])
            yield* fs.makeDirectory(directory, { recursive: true });
          const rebasePaths = new Map(
            [firstPath, secondPath, thirdPath].map((cwd) => [cwd, `${cwd}/rebase-merge`]),
          );
          const waiting = yield* Queue.unbounded<string>();
          const mergeStarted = yield* Deferred.make<void>();
          const finishMerge = yield* Deferred.make<void>();
          let target = "original";
          let firstRepaired = false;
          let activeMerges = 0;
          let maxMerges = 0;
          const merges: string[] = [];
          const rebases: Array<{ cwd: string; target: string }> = [];
          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer(
                [
                  record(repository, firstPath, "agent/first"),
                  record(repository, secondPath, "agent/second"),
                  record(repository, thirdPath, "agent/third"),
                ],
                {
                  commonDirectory: () => repository,
                  run: (cwd, args) => {
                    if (args[0] === "rev-parse" && args[1] === "--git-path")
                      return Effect.succeed(
                        args[2] === "rebase-merge" ? (rebasePaths.get(cwd) ?? "") : "",
                      );
                    if (args[0] === "rev-parse" && args[1] === "main")
                      return Effect.succeed(target);
                    if (args[0] === "rev-parse" && args[1] === "HEAD")
                      return Effect.succeed(
                        cwd === repository ? target : `commit-${cwd.split("/").at(-1)}`,
                      );
                    if (args[0] === "rebase")
                      return Effect.gen(function* () {
                        rebases.push({ cwd, target: args.at(-1) ?? "" });
                        if (cwd === firstPath && !firstRepaired) {
                          yield* fs
                            .makeDirectory(`${cwd}/rebase-merge`, { recursive: true })
                            .pipe(Effect.orDie);
                          return yield* new GitError({
                            operation: "rebase",
                            workingDirectory: cwd,
                            message: "conflict",
                          });
                        }
                        return "";
                      });
                    if (cwd === repository && args[0] === "merge")
                      return Effect.gen(function* () {
                        activeMerges += 1;
                        maxMerges = Math.max(maxMerges, activeMerges);
                        const revision = args.at(-1) ?? "";
                        merges.push(revision);
                        if (revision === "commit-second") {
                          yield* Deferred.succeed(mergeStarted, undefined);
                          yield* Deferred.await(finishMerge);
                        }
                        target = revision;
                        activeMerges -= 1;
                        return "";
                      });
                    return undefined;
                  },
                },
              ),
            ),
          );
          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            // The first owner may still be committing; reserving others never waits.
            yield* worktrees.prepareLanding(firstPath, "first");
            yield* worktrees.prepareLanding(secondPath, "second");
            yield* worktrees.prepareLanding(thirdPath, "third");
            // Reservation retries must not duplicate pending entries.
            yield* worktrees.prepareLanding(secondPath, "second");
            const progress = (id: string) => (phase: "queued" | "landing") =>
              phase === "queued" ? Queue.offer(waiting, id).pipe(Effect.asVoid) : Effect.void;
            const second = yield* worktrees
              .land(secondPath, "second", { strategy: "preserve" }, progress("second"))
              .pipe(Effect.forkScoped);
            const third = yield* worktrees
              .land(thirdPath, "third", { strategy: "preserve" }, progress("third"))
              .pipe(Effect.forkScoped);
            expect(new Set([yield* Queue.take(waiting), yield* Queue.take(waiting)])).toEqual(
              new Set(["second", "third"]),
            );
            expect(rebases).toEqual(
              expect.arrayContaining([
                { cwd: secondPath, target: "original" },
                { cwd: thirdPath, target: "original" },
              ]),
            );
            expect(merges).toEqual([]);
            expect(
              yield* worktrees.land(firstPath, "first", { strategy: "preserve" }),
            ).toMatchObject({ outcome: "resolving" });
            yield* Deferred.await(mergeStarted);
            expect((yield* worktrees.status(firstPath))?.landingState).toBeUndefined();
            expect(
              (yield* worktrees.records()).find((item) => item.worktreePath === firstPath)
                ?.pendingStrategy,
            ).toBe("preserve");
            expect(yield* fs.exists(`${firstPath}/rebase-merge`)).toBe(true);
            firstRepaired = true;
            yield* fs.remove(`${firstPath}/rebase-merge`, { recursive: true });
            const first = yield* worktrees
              .land(firstPath, "first", { strategy: "preserve" }, progress("first"))
              .pipe(Effect.forkScoped);
            expect(yield* Queue.take(waiting)).toBe("first");
            // A standalone rebase can prepare even while another target mutation runs.
            expect(yield* worktrees.rebase(thirdPath)).toEqual({ outcome: "rebased" });
            expect(merges).toEqual(["commit-second"]);
            yield* Deferred.succeed(finishMerge, undefined);
            expect(yield* Fiber.join(second)).toMatchObject({ outcome: "landed" });
            expect(yield* Fiber.join(third)).toMatchObject({ outcome: "landed" });
            expect(yield* Fiber.join(first)).toMatchObject({ outcome: "landed" });
            expect(rebases).toContainEqual({ cwd: firstPath, target: "commit-third" });
            expect(merges).toEqual(["commit-second", "commit-third", "commit-first"]);
            expect((yield* worktrees.status(firstPath))?.landingState).toBeUndefined();
            // Late/repeated release must not affect another owner or recreate admission.
            yield* worktrees.releaseLanding(firstPath, "first");
            yield* worktrees.releaseLanding(firstPath, "first");
            expect(maxMerges).toBe(1);
          }).pipe(Effect.provide(layer));
        }),
      ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("prepares squash proposals behind a blocked head and revalidates them at landing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const temporary = yield* fs.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const firstPath = `${temporary}/first`;
        const secondPath = `${temporary}/second`;
        for (const directory of [`${repository}/.git`, firstPath, secondPath])
          yield* fs.makeDirectory(directory, { recursive: true });
        let target = "original";
        const targetMutations: string[] = [];
        const queued = yield* Deferred.make<void>();
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer(
              [
                record(repository, firstPath, "agent/first"),
                record(repository, secondPath, "agent/second"),
              ],
              {
                commonDirectory: () => repository,
                run: (cwd, args) => {
                  if (args[0] === "rev-parse" && args[1] === "HEAD")
                    return Effect.succeed(cwd === repository ? target : "source");
                  if (cwd === repository && (args[0] === "merge" || args[0] === "commit"))
                    return Effect.sync(() => {
                      targetMutations.push(args.join(" "));
                      return "";
                    });
                  return undefined;
                },
              },
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          yield* worktrees.prepareLanding(firstPath, "first");
          yield* worktrees.prepareLanding(secondPath, "second");
          expect(yield* worktrees.land(secondPath, "second", { strategy: "squash" })).toEqual({
            outcome: "proposal",
          });
          yield* worktrees.proposeSquashMessage({ workspacePath: secondPath, subject: "Prepared" });
          const second = yield* worktrees
            .land(secondPath, "second", { strategy: "squash" }, (phase) =>
              phase === "queued"
                ? Deferred.succeed(queued, undefined).pipe(Effect.asVoid)
                : Effect.void,
            )
            .pipe(Effect.forkScoped);
          yield* Deferred.await(queued);
          expect(targetMutations).toEqual([]);
          target = "advanced";
          yield* worktrees.cancelLanding(firstPath, "first");
          expect(yield* Fiber.join(second)).toEqual({ outcome: "proposal" });
          expect(targetMutations).toEqual([]);
          expect((yield* worktrees.status(secondPath))?.landingState).toBeUndefined();
          expect((yield* worktrees.status(secondPath))?.squashMessageReady).toBe(false);
          yield* worktrees.proposeSquashMessage({
            workspacePath: secondPath,
            subject: "Refreshed",
          });
          expect(yield* worktrees.land(secondPath, "second", { strategy: "squash" })).toMatchObject(
            { outcome: "landed" },
          );
          expect(targetMutations).toEqual(["merge --squash source", "commit -m Refreshed"]);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect(
    "keeps exact FIFO reservations per repository while repositories remain independent",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const temporary = yield* fileSystem.makeTempDirectoryScoped();
          const repositoryA = `${temporary}/repo-a`;
          const repositoryB = `${temporary}/repo-b`;
          const firstPath = `${temporary}/first`;
          const secondPath = `${temporary}/second`;
          const thirdPath = `${temporary}/third`;
          const independentPath = `${temporary}/independent`;
          for (const directory of [
            `${repositoryA}/.git`,
            `${repositoryB}/.git`,
            firstPath,
            secondPath,
            thirdPath,
            independentPath,
          ])
            yield* fileSystem.makeDirectory(directory, { recursive: true });

          const layer = ManagedWorktreesLive.pipe(
            Layer.provide(
              makeLayer(
                [
                  record(repositoryA, firstPath, "agent/first"),
                  record(repositoryA, secondPath, "agent/second"),
                  record(repositoryA, thirdPath, "agent/third"),
                  record(repositoryB, independentPath, "agent/independent"),
                ],
                {
                  commonDirectory: (workingDirectory) =>
                    workingDirectory === independentPath || workingDirectory === repositoryB
                      ? repositoryB
                      : repositoryA,
                },
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const worktrees = yield* ManagedWorktrees;
            yield* worktrees.prepareLanding(firstPath, "first");
            const queued = yield* Deferred.make<void>();
            yield* worktrees.prepareLanding(secondPath, "second");
            const second = yield* worktrees
              .land(secondPath, "second", { strategy: "preserve" }, (phase) =>
                phase === "queued"
                  ? Deferred.succeed(queued, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              )
              .pipe(Effect.forkScoped);

            const awaitQueued = Effect.fn("Test.awaitQueued")(function* (
              worktreePath: string,
              position: number,
            ) {
              while (true) {
                const status = yield* worktrees.status(worktreePath);
                if (status?.landingState === "queued") {
                  expect(status.landingQueuePosition).toBe(position);
                  return;
                }
                yield* Effect.yieldNow;
              }
            });
            yield* Deferred.await(queued);
            yield* awaitQueued(secondPath, 1);
            yield* worktrees.prepareLanding(thirdPath, "third");
            yield* awaitQueued(thirdPath, 2);

            // Interrupting a pending reservation removes it rather than leaving a FIFO ghost.
            yield* Fiber.interrupt(second);
            expect(yield* worktrees.status(thirdPath)).toMatchObject({
              landingState: "queued",
              landingQueuePosition: 1,
            });

            // A different repository acquires immediately despite repository A's queue.
            yield* worktrees.prepareLanding(independentPath, "independent");
            expect(yield* worktrees.status(independentPath)).toMatchObject({
              landingState: "running",
            });

            yield* worktrees.cancelLanding(firstPath, "first");
            expect(yield* worktrees.status(thirdPath)).toMatchObject({
              landingState: "running",
            });
            yield* worktrees.cancelLanding(thirdPath, "third");
            yield* worktrees.cancelLanding(independentPath, "independent");
          }).pipe(Effect.provide(layer));
        }).pipe(Effect.provide(BootstrapLive)),
      ),
  );

  it.effect("shares landing queues across subdirectory and symlink project paths", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const alias = `${temporary}/repo-alias`;
        const nested = `${repository}/nested`;
        const firstPath = `${temporary}/first`;
        const secondPath = `${temporary}/second`;
        for (const directory of [`${repository}/.git`, nested, firstPath, secondPath])
          yield* fileSystem.makeDirectory(directory, { recursive: true });
        yield* fileSystem.symlink(repository, alias);

        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer(
              [record(nested, firstPath, "agent/first"), record(alias, secondPath, "agent/second")],
              {
                commonDirectory: (workingDirectory) =>
                  workingDirectory === alias ? alias : repository,
              },
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          yield* worktrees.prepareLanding(firstPath, "first");
          yield* worktrees.prepareLanding(secondPath, "second");

          while (true) {
            const status = yield* worktrees.status(secondPath);
            if (status?.landingState === "queued") {
              expect(status.landingQueuePosition).toBe(1);
              break;
            }
            yield* Effect.yieldNow;
          }

          yield* worktrees.cancelLanding(firstPath, "first");
          expect(yield* worktrees.status(secondPath)).toMatchObject({ landingState: "running" });
          yield* worktrees.cancelLanding(secondPath, "second");
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("returns a background-created record before setup completes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        const setupStarted = yield* Deferred.make<void>();
        const finishSetup = yield* Deferred.make<void>();
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([], {
              commonDirectory: () => repository,
              run: (_cwd, arguments_) =>
                arguments_[0] === "rev-parse" && arguments_[1] === "--show-toplevel"
                  ? Effect.succeed(`${repository}\n`)
                  : undefined,
              runCommand: () =>
                Deferred.succeed(setupStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(finishSetup)),
                ),
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const settings = {
            ...defaultProjectSettings(),
            worktreeCreateCommand: "",
            worktreeSetupCommands: "setup",
          };
          const created = yield* createCheckout(
            repository,
            undefined,
            "background",
            settings,
            true,
          );
          yield* Deferred.await(setupStarted);

          const awaiting = yield* worktrees
            .awaitSetup(created.worktreePath)
            .pipe(Effect.forkScoped);
          yield* Deferred.succeed(finishSetup, undefined);
          yield* Fiber.join(awaiting);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("keeps an existing record unchanged when update persistence fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const worktreePath = `${temporary}/worktree`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fileSystem.makeDirectory(worktreePath, { recursive: true });
        const initial = record(repository, worktreePath, "agent/existing");
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([initial], {
              commonDirectory: () => repository,
              save: () =>
                Effect.fail(
                  new WorktreeStorageError({
                    operation: "WorktreeStorage.save",
                    message: "disk full",
                  }),
                ),
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const result = yield* Effect.result(worktrees.setResolveAfterLanding(worktreePath, true));
          expect(result._tag).toBe("Failure");
          expect(yield* worktrees.records()).toEqual([initial]);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("rolls back checkout and branch when creation persistence fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        const calls: Array<{
          readonly cwd: string;
          readonly arguments_: ReadonlyArray<string>;
        }> = [];
        const saveError = new WorktreeStorageError({
          operation: "WorktreeStorage.save",
          message: "disk full",
        });
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([], {
              commonDirectory: () => repository,
              save: () => Effect.fail(saveError),
              run: (cwd, arguments_) => {
                calls.push({ cwd, arguments_ });
                if (arguments_[0] === "rev-parse" && arguments_[1] === "--show-toplevel")
                  return Effect.succeed(`${repository}\n`);
                return undefined;
              },
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const result = yield* Effect.result(
            createCheckout(repository, undefined, "rollback", undefined),
          );
          expect(result._tag).toBe("Failure");
          expect(yield* worktrees.records()).toEqual([]);
          const add = calls.find(
            (call) => call.arguments_[0] === "worktree" && call.arguments_[1] === "add",
          );
          expect(add).toBeDefined();
          const worktreePath = add?.arguments_[2];
          expect(calls).toContainEqual({
            cwd: add?.cwd,
            arguments_: ["worktree", "remove", "--force", worktreePath],
          });
          expect(
            calls.some((call) => call.arguments_[0] === "branch" && call.arguments_[1] === "-D"),
          ).toBe(true);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("waits for an interrupted Git checkout before rolling it back", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });

        let checkoutExists = false;
        let checkout: { readonly path: string; readonly branch: string } | undefined;
        let finishAdd: (() => void) | undefined;
        let markAddStarted: (() => void) | undefined;
        const addStarted = new Promise<void>((resolve) => {
          markAddStarted = resolve;
        });
        const runner: GitRunner = (_cwd, arguments_) => {
          const [command, ...args] = arguments_;
          if (command === "worktree" && args[0] === "list")
            return Promise.resolve(
              checkoutExists && checkout
                ? `worktree ${checkout.path}\nbranch refs/heads/${checkout.branch}\n`
                : "",
            );
          if (command === "worktree" && args[0] === "add") {
            checkout = { path: args[1] ?? "", branch: args[2] ?? "" };
            markAddStarted?.();
            return new Promise<string>((resolve) => {
              finishAdd = () => {
                checkoutExists = true;
                resolve("");
              };
            });
          }
          if (command === "worktree" && args[0] === "remove") {
            checkoutExists = false;
            return Promise.resolve("");
          }
          if (command === "rev-parse" && args[0] === "--show-toplevel")
            return Promise.resolve(`${repository}\n`);
          if (
            command === "rev-parse" &&
            args[0] === "--path-format=absolute" &&
            args[1] === "--git-common-dir"
          )
            return Promise.resolve(`${repository}/.git\n`);
          if (command === "rev-parse" && args[0] === "--abbrev-ref")
            return Promise.resolve("main\n");
          if (command === "rev-parse" && args[0] === "--verify")
            return Promise.reject(new Error("missing"));
          if (command === "symbolic-ref") return Promise.reject(new Error("missing"));
          if (command === "rev-parse") return Promise.resolve("head\n");
          return Promise.resolve("");
        };
        const layer = ManagedWorktreesLive.pipe(Layer.provide(makeLiveLayer([], runner)));

        yield* Effect.gen(function* () {
          const creation = yield* createCheckout(
            repository,
            undefined,
            "interrupted",
            undefined,
          ).pipe(Effect.forkScoped);
          yield* Effect.promise(() => addStarted);

          const interruption = yield* Fiber.interrupt(creation).pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          expect(interruption.pollUnsafe()).toBeUndefined();
          expect(checkoutExists).toBe(false);

          finishAdd?.();
          yield* Fiber.join(interruption);
          expect(checkoutExists).toBe(false);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  /** Creates a worktree whose file checkout and contribution record wait for the test. */
  const creationWithHeldGit = Effect.fnUntraced(function* (
    hold: (step: "add" | "record") => Effect.Effect<void, GitError>,
    onRun: (arguments_: ReadonlyArray<string>) => Effect.Effect<void> = () => Effect.void,
  ) {
    const fileSystem = yield* FileSystem.FileSystem;
    const temporary = yield* fileSystem.makeTempDirectoryScoped();
    const repository = `${temporary}/repo`;
    yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
    const calls: Array<string> = [];
    const provenance = contributionGit();
    const checkouts = new Map<string, string>();
    const layer = ManagedWorktreesLive.pipe(
      Layer.provide(
        makeLayer([], {
          commonDirectory: () => repository,
          checkouts,
          onRun: (_cwd, arguments_) =>
            Effect.sync(() => calls.push(arguments_.slice(0, 2).join(" "))).pipe(
              Effect.andThen(onRun(arguments_)),
            ),
          provenance: (arguments_) =>
            arguments_[0] === "update-ref" && arguments_[1] !== "-d"
              ? undefined
              : provenance(arguments_),
          run: (_cwd, arguments_) => {
            const [command, action, target, branch] = arguments_;
            if (command === "rev-parse" && action === "--show-toplevel")
              return Effect.succeed(`${repository}\n`);
            if (command === "update-ref" && action !== "-d")
              return hold("record").pipe(Effect.map(() => provenance(arguments_) as string));
            if (command === "worktree" && action === "add")
              return hold("add").pipe(
                Effect.map(() => {
                  mkdirSync(target!, { recursive: true });
                  checkouts.set(target!, branch!);
                  return "";
                }),
              );
            return undefined;
          },
        }),
      ),
    );
    const result = yield* Effect.gen(function* () {
      const created = yield* Effect.result(createCheckout(repository, undefined, "held"));
      return { created, records: yield* (yield* ManagedWorktrees).records() };
    }).pipe(Effect.provide(layer));
    return { ...result, calls, checkouts };
  });

  it.effect("records the contribution while Git writes the checkout", () =>
    Effect.gen(function* () {
      const recorded = yield* Deferred.make<void>();
      // The checkout ends only once the record exists, so doing them in turn would never finish.
      const { created, records } = yield* creationWithHeldGit((step) =>
        step === "record"
          ? Deferred.succeed(recorded, undefined).pipe(Effect.asVoid)
          : Deferred.await(recorded),
      );
      expect(created._tag).toBe("Success");
      expect(records).toHaveLength(1);
      expect(records[0]?.contributionRef).toMatch(/^refs\/cake\/contributions\//);
    }).pipe(Effect.scoped, Effect.provide(BootstrapLive)),
  );

  it.effect("finishes the checkout before rolling back a contribution that was not recorded", () =>
    Effect.gen(function* () {
      const adding = yield* Deferred.make<void>();
      const failed = yield* Deferred.make<void>();
      const { created, records, calls, checkouts } = yield* creationWithHeldGit((step) =>
        step === "record"
          ? Deferred.await(adding).pipe(
              Effect.andThen(Deferred.succeed(failed, undefined)),
              Effect.andThen(
                Effect.fail(
                  new GitError({
                    operation: "git update-ref",
                    workingDirectory: "",
                    message: "The ref is locked",
                  }),
                ),
              ),
            )
          : Deferred.succeed(adding, undefined).pipe(
              Effect.andThen(Deferred.await(failed)),
              Effect.andThen(Effect.yieldNow),
            ),
      );
      expect(created).toMatchObject({ _tag: "Failure", failure: { message: "The ref is locked" } });
      expect(records).toEqual([]);
      expect(checkouts.size).toBe(0);
      expect(calls.indexOf("worktree remove")).toBeGreaterThan(calls.indexOf("worktree add"));
      expect(calls).toContain("branch -D");
      expect(calls).toContain("update-ref -d");
    }).pipe(Effect.scoped, Effect.provide(BootstrapLive)),
  );

  it.effect("plans the base, name and Project folder together", () =>
    Effect.gen(function* () {
      const starts = ["symbolic-ref -q", "worktree list", "rev-parse --show-prefix"];
      const seen = new Set<string>();
      const all = yield* Deferred.make<void>();
      const { created } = yield* creationWithHeldGit(
        () => Effect.void,
        (arguments_) => {
          const call = arguments_.slice(0, 2).join(" ");
          if (!starts.includes(call)) return Effect.void;
          seen.add(call);
          return seen.size === starts.length
            ? Deferred.succeed(all, undefined).pipe(Effect.asVoid)
            : Deferred.await(all);
        },
      );
      expect(created._tag).toBe("Success");
    }).pipe(Effect.scoped, Effect.provide(BootstrapLive)),
  );

  it.effect("keeps an interrupted landing mutation inside its repository lock", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        const worktreePath = `${temporary}/worktree`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fileSystem.makeDirectory(worktreePath, { recursive: true });

        let mutationRunning = false;
        let lockViolation = false;
        let finishRebase: (() => void) | undefined;
        let markRebaseStarted: (() => void) | undefined;
        const rebaseStarted = new Promise<void>((resolve) => {
          markRebaseStarted = resolve;
        });
        const runner: GitRunner = (_cwd, arguments_) => {
          const [command, ...args] = arguments_;
          if (command === "rebase") {
            mutationRunning = true;
            markRebaseStarted?.();
            return new Promise<string>((resolve) => {
              finishRebase = () => {
                mutationRunning = false;
                resolve("");
              };
            });
          }
          if (command === "worktree" && args[0] === "remove") {
            if (mutationRunning) lockViolation = true;
            rmSync(worktreePath, { recursive: true, force: true });
            return Promise.resolve("");
          }
          if (
            command === "rev-parse" &&
            args[0] === "--path-format=absolute" &&
            args[1] === "--git-common-dir"
          )
            return Promise.resolve(`${repository}/.git\n`);
          if (command === "rev-parse" && args[0] === "--verify")
            return Promise.reject(new Error("missing"));
          if (command === "rev-parse" && args[0] === "--git-path") return Promise.resolve("\n");
          if (command === "rev-parse" && args[0] === "--abbrev-ref")
            return Promise.resolve(_cwd === worktreePath ? "agent/interrupted\n" : "main\n");
          if (command === "rev-parse") return Promise.resolve("head\n");
          if (command === "status" || command === "diff") return Promise.resolve("");
          if (command === "rev-list") return Promise.resolve("1\n");
          return Promise.resolve("");
        };
        const initial = record(repository, worktreePath, "agent/interrupted");
        const layer = ManagedWorktreesLive.pipe(Layer.provide(makeLiveLayer([initial], runner)));

        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const landing = yield* worktrees
            .land(worktreePath, "landing", { strategy: "preserve" })
            .pipe(Effect.forkScoped);
          yield* Effect.promise(() => rebaseStarted);

          const interruption = yield* Fiber.interrupt(landing).pipe(Effect.forkScoped);
          const discard = yield* worktrees
            .discard(worktreePath, false, builtIn)
            .pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          expect(interruption.pollUnsafe()).toBeUndefined();
          expect(discard.pollUnsafe()).toBeUndefined();
          expect(lockViolation).toBe(false);

          finishRebase?.();
          yield* Fiber.join(interruption);
          yield* Fiber.join(discard);
          expect(lockViolation).toBe(false);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );

  it.effect("rolls back a persisted creation when interrupted during save", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const temporary = yield* fileSystem.makeTempDirectoryScoped();
        const repository = `${temporary}/repo`;
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        const saveStarted = yield* Deferred.make<void>();
        const finishSave = yield* Deferred.make<void>();
        const saveCount = yield* Ref.make(0);
        const calls: Array<ReadonlyArray<string>> = [];
        const layer = ManagedWorktreesLive.pipe(
          Layer.provide(
            makeLayer([], {
              commonDirectory: () => repository,
              save: () =>
                Ref.updateAndGet(saveCount, (count) => count + 1).pipe(
                  Effect.flatMap((count) =>
                    count === 1
                      ? Deferred.succeed(saveStarted, undefined).pipe(
                          Effect.andThen(Deferred.await(finishSave)),
                        )
                      : Effect.void,
                  ),
                ),
              run: (_cwd, arguments_) => {
                calls.push(arguments_);
                if (arguments_[0] === "rev-parse" && arguments_[1] === "--show-toplevel")
                  return Effect.succeed(`${repository}\n`);
                return undefined;
              },
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const worktrees = yield* ManagedWorktrees;
          const creation = yield* createCheckout(
            repository,
            undefined,
            "interrupted",
            undefined,
          ).pipe(Effect.forkScoped);
          yield* Deferred.await(saveStarted);
          const interruption = yield* Fiber.interrupt(creation).pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          yield* Deferred.succeed(finishSave, undefined);
          yield* Fiber.join(interruption);

          expect(yield* worktrees.records()).toEqual([]);
          expect(yield* Ref.get(saveCount)).toBe(2);
          expect(
            calls.some((arguments_) => arguments_[0] === "worktree" && arguments_[1] === "remove"),
          ).toBe(true);
          expect(
            calls.some((arguments_) => arguments_[0] === "branch" && arguments_[1] === "-D"),
          ).toBe(true);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(BootstrapLive)),
  );
});
