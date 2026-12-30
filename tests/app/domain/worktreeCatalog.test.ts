import { it } from "@effect/vitest";
import { expect } from "vitest";
import { Effect, FileSystem, Layer, Queue, Stream } from "effect";
import type { ManagedWorktreeCatalogUpdate } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { observe } from "../../../src/domain/worktrees/worktreeCatalog";
import { Git, GitError } from "../../../src/services/git/Git";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { changeFeedResync } from "../../../src/services/change-feeds/ChangeFeed";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { workLayer } from "../helpers/workLayer";

/** No session works, and no checkout is on disk. */
const idle = Layer.mergeAll(
  workLayer(),
  fakeApplicationState(),
  FileSystem.layerNoop({ exists: () => Effect.succeed(false) }),
);

it.effect(
  "reads the local default once per Project per update and preserves ordered lifecycle facts",
  () =>
    Effect.gen(function* () {
      const record: WorktreeRecord = {
        projectPath: "/project",
        worktreePath: "/worktree",
        branch: "agent/change",
        baseBranch: "feature/base",
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      const sibling = { ...record, worktreePath: "/sibling", branch: "agent/sibling" };
      const landed = { ...record, state: "landed" as const };
      const calls: string[] = [];
      const updates = yield* observe().pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            idle,
            Layer.mock(SessionCatalogChanges, { initialThenChanges: (initial) => initial }),
            fakeManagedWorktrees({
              observe: () =>
                Stream.make(
                  { _tag: "Snapshot", worktrees: [record, sibling] },
                  { _tag: "Event", event: { _tag: "Upserted", worktree: landed } },
                ),
            }),
            Layer.succeed(
              Git,
              Git.of({
                run: (cwd, args) => {
                  if (args[0] === "symbolic-ref") {
                    calls.push(cwd);
                    return Effect.succeed("origin/trunk\n");
                  }
                  return Effect.fail(
                    new GitError({ operation: "read", workingDirectory: cwd, message: "No refs" }),
                  );
                },
              }),
            ),
          ),
        ),
      );
      expect(updates).toEqual([
        {
          _tag: "Snapshot",
          worktrees: [
            {
              ...record,
              defaultBranch: "trunk",
              contributionStats: undefined,
            },
            {
              ...sibling,
              defaultBranch: "trunk",
              contributionStats: undefined,
            },
          ],
        },
        {
          _tag: "Event",
          event: {
            _tag: "Upserted",
            worktree: {
              ...landed,
              defaultBranch: "trunk",
              contributionStats: undefined,
            },
          },
        },
      ]);
      expect(calls).toEqual(["/project", "/project"]);
      expect(record).not.toHaveProperty("defaultBranch");
      expect(record).not.toHaveProperty("contributionStats");
    }),
);

it.effect(
  "refreshes stats through existing activity and lifecycle updates, and clears stats of a missing branch",
  () =>
    Effect.gen(function* () {
      const record: WorktreeRecord = {
        projectPath: "/project",
        worktreePath: "/worktree",
        branch: "agent/change",
        baseBranch: "main",
        createdAt: "",
      };
      let tip: string | undefined = "first";
      let additions = 110;
      const lifecycle = yield* Queue.unbounded<ManagedWorktreeCatalogUpdate>();
      const updates = yield* Queue.unbounded<ManagedWorktreeCatalogUpdate>();
      const changes = yield* SessionCatalogChanges;
      yield* observe().pipe(
        Stream.runForEach((update) => Queue.offer(updates, update)),
        Effect.provide(
          Layer.mergeAll(
            idle,
            fakeManagedWorktrees({
              records: () => Effect.succeed([record]),
              observe: () =>
                Stream.make({
                  _tag: "Snapshot" as const,
                  worktrees: [record],
                }).pipe(Stream.concat(Stream.fromQueue(lifecycle))),
            }),
            Layer.succeed(
              Git,
              Git.of({
                run: (cwd, args) => {
                  if (args[0] === "symbolic-ref") return Effect.succeed("origin/main\n");
                  if (!tip)
                    return Effect.fail(
                      new GitError({
                        operation: "read",
                        workingDirectory: cwd,
                        message: "Missing branch",
                      }),
                    );
                  if (args[0] === "rev-parse") {
                    const ref = args.at(-1)?.replace(/\^\{commit\}$/, "") ?? "";
                    return Effect.succeed(
                      ref === "refs/heads/agent/change"
                        ? tip
                        : ref === "refs/heads/main"
                          ? "base"
                          : ref,
                    );
                  }
                  if (args[0] === "merge-base") return Effect.succeed("base");
                  if (args[0] === "ls-files")
                    return Effect.fail(
                      new GitError({
                        operation: "read",
                        workingDirectory: cwd,
                        message: "No checkout",
                      }),
                    );
                  if (args[0] === "diff") {
                    additions += 10;
                    return Effect.succeed(`${additions}\t35\tcode.ts\0`);
                  }
                  return Effect.die(`Unexpected Git command: ${args.join(" ")}`);
                },
              }),
            ),
          ),
        ),
        Effect.forkScoped,
      );
      const initial = yield* Queue.take(updates);
      expect(initial._tag === "Snapshot" && initial.worktrees[0]?.contributionStats).toEqual({
        additions: 120,
        deletions: 35,
      });
      tip = "next";
      const activity = {
        _tag: "ProjectSessionActivityChanged" as const,
        sessionId: "session",
        projectPath: "/project",
        workingDirectory: "/worktree",
        sessionDirectory: "/sessions",
      };
      yield* changes.publish(activity);
      const refreshed = yield* Queue.take(updates);
      expect(refreshed._tag === "Event" && refreshed.event.worktree.contributionStats).toEqual({
        additions: 130,
        deletions: 35,
      });
      // Activity in the landing target must refresh the unchanged source branch too.
      yield* changes.publish({ ...activity, workingDirectory: "/project" });
      const landed = yield* Queue.take(updates);
      expect(landed._tag === "Event" && landed.event.worktree.contributionStats).toEqual({
        additions: 140,
        deletions: 35,
      });
      tip = undefined;
      yield* Queue.offer(lifecycle, {
        _tag: "Event",
        event: { _tag: "Upserted", worktree: { ...record, state: "missing" } },
      });
      const missing = yield* Queue.take(updates);
      expect(missing._tag === "Event" && missing.event.worktree.contributionStats).toBeUndefined();
    }).pipe(Effect.provide(SessionCatalogChanges.layer)),
);

it.effect("refreshes every worktree after the catalog dropped activity changes", () =>
  Effect.gen(function* () {
    const records: WorktreeRecord[] = [
      {
        projectPath: "/project",
        worktreePath: "/worktree",
        branch: "agent/change",
        baseBranch: "main",
        createdAt: "",
      },
      {
        projectPath: "/other",
        worktreePath: "/other-worktree",
        branch: "agent/other",
        baseBranch: "main",
        createdAt: "",
      },
    ];
    const updates = yield* observe().pipe(
      Stream.take(3),
      Stream.runCollect,
      Effect.provide(
        Layer.mergeAll(
          idle,
          // The missed notices could have named any worktree, so none may keep stale stats.
          Layer.mock(SessionCatalogChanges, {
            initialThenChanges: () => Stream.make(changeFeedResync),
          }),
          fakeManagedWorktrees({
            records: () => Effect.succeed(records),
            observe: () =>
              Stream.make({ _tag: "Snapshot" as const, worktrees: records }).pipe(
                Stream.concat(Stream.never),
              ),
          }),
          Layer.succeed(
            Git,
            Git.of({
              run: (cwd) =>
                Effect.fail(
                  new GitError({ operation: "read", workingDirectory: cwd, message: "No refs" }),
                ),
            }),
          ),
        ),
      ),
    );
    expect(
      Array.from(updates)
        .map((update) =>
          update._tag === "Snapshot" ? "snapshot" : update.event.worktree.worktreePath,
        )
        .toSorted(),
    ).toEqual(["/other-worktree", "/worktree", "snapshot"]);
  }),
);
