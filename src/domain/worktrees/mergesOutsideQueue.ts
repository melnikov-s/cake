import { Clock, Effect, Option, SubscriptionRef } from "effect";
import {
  mergedUnchecked,
  type MergeBatchRecord,
} from "../../contracts/worktrees/merge-queue-history";
import { onFastTrack } from "../../contracts/session-families/session-family-document";
import type { UncheckedMerge } from "../../contracts/worktrees/fast-track";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { hasMergeQueue } from "./mergeQueuePolicy";
import { repositoryOf } from "./mergeQueueRepository";

/** Work that reached a target branch without the merge queue, and so without its full check. */

/**
 * Remembers one such merge, however often this runs. The landing engine also runs where no merge
 * queue exists, so its storage is optional, as for the activity history.
 */
export const recordOutsideQueue = Effect.fn("MergesOutsideQueue.record")(
  function* ({
    automatic,
    ...merge
  }: Omit<UncheckedMerge, "title" | "repository" | "mergedAt" | "how"> & {
    /** Nobody asked for this one merge. */
    readonly automatic: boolean;
  }) {
    const storage = yield* Effect.serviceOption(MergeQueueStorage);
    if (Option.isNone(storage)) return;
    const { operationId, projectPath, sessionId } = merge;
    const known = yield* SubscriptionRef.get(storage.value.state);
    if (known.outside.some((item) => item.operationId === operationId)) return;
    const { projects } = (yield* ApplicationState).snapshot();
    if (!hasMergeQueue(projects.find((item) => item.path === projectPath))) return;
    const document = yield* (yield* SessionFamilyStorage).state();
    // Automatic merges without it go into the branch of another worktree, which the queue checks later.
    if (automatic && !onFastTrack(document, sessionId)) return;
    const entry: UncheckedMerge = {
      ...merge,
      how: automatic ? "fast-track" : "manual",
      title:
        document.spawnedSessions.find((item) => item.sessionId === sessionId)?.title ?? "Session",
      repository: yield* repositoryOf(projectPath),
      mergedAt: yield* Clock.currentTimeMillis,
    };
    yield* storage.value.update((document) =>
      document.outside.some((item) => item.operationId === operationId)
        ? document
        : { ...document, outside: [entry, ...document.outside] },
    );
  },
  Effect.ignore({ log: "Warn", message: "A merge outside the queue was not recorded" }),
);

/** When a batch last merged into this branch after its full check. */
const lastFullCheck = (batches: ReadonlyArray<MergeBatchRecord>, targetBranch: string) => {
  const batch = batches.find(
    (item) =>
      item.targetBranch === targetBranch &&
      !mergedUnchecked(item) &&
      item.sessions.some(({ outcome }) => outcome === "merged"),
  );
  // What merged while the check ran moved the target, so the check ran again after that.
  return batch && (batch.checks.at(-1)?.startedAt ?? batch.startedAt);
};

export interface RecentMerge {
  readonly sessionId: string;
  readonly title: string;
  readonly commit?: string | undefined;
  readonly mergedAt: number;
  readonly how: UncheckedMerge["how"] | "merge-now";
}
const RECENT = 20;

/** What merged into this branch since its last full check without one, newest first. */
export const recentlyUnchecked = Effect.fn("MergesOutsideQueue.recent")(function* (
  repository: string,
  targetBranch: string,
) {
  const document = yield* SubscriptionRef.get((yield* MergeQueueStorage).state);
  const batches = document.batches.filter((item) => item.repository === repository);
  const since = lastFullCheck(batches, targetBranch) ?? 0;
  const mergedNow = batches.flatMap((batch): RecentMerge[] =>
    batch.targetBranch === targetBranch && mergedUnchecked(batch)
      ? batch.sessions.flatMap(({ sessionId, title, outcome, landedCommit }) =>
          outcome === "merged"
            ? [
                {
                  sessionId,
                  title,
                  commit: landedCommit,
                  mergedAt: batch.endedAt ?? batch.startedAt,
                  how: "merge-now",
                },
              ]
            : [],
        )
      : [],
  );
  const outside = document.outside.filter(
    (item) => item.repository === repository && item.targetBranch === targetBranch,
  );
  return [...outside, ...mergedNow]
    .filter(({ mergedAt }) => mergedAt >= since)
    .sort((a, b) => b.mergedAt - a.mergedAt)
    .slice(0, RECENT);
});

const ways = {
  "fast-track": "fast track",
  manual: "merged outside the queue",
  "merge-now": "Merge now",
} satisfies Record<RecentMerge["how"], string>;
/** One line each, for an agent that looks for what broke the branch. */
export const recentMergesText = (merges: ReadonlyArray<RecentMerge>) =>
  merges
    .map(
      ({ sessionId, title, commit, mergedAt, how }) =>
        `- ${title.replaceAll("\n", " ")}: session ${sessionId}${commit ? `, commit ${commit}` : ""}, ${new Date(mergedAt).toISOString()}, ${ways[how]}`,
    )
    .join("\n");
