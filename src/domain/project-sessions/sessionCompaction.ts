import { Effect, Option } from "effect";
import type { AgentControlCaller } from "../application/agentControl";
import type { SessionCompactionResult } from "../../contracts/project-sessions/session-compaction";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { batchOfAgent } from "../worktrees/mergeBatchHistory";
import * as references from "./sessionReferences";
import * as metadata from "./projectSessionMetadata";
import { acquireMaintenanceTarget } from "./projectSessionOperations";

interface CompactionScope {
  readonly global: boolean;
  readonly projectPath?: string | undefined;
  readonly callingSessionId?: string;
  /** Limits the agent of a merge batch to the sessions of that batch, whatever their project. */
  readonly batchSessionIds?: ReadonlySet<string>;
}

const compactOne = Effect.fn("SessionCompaction.compactOne")(function* (
  sessionId: string,
  { global, projectPath: scope, batchSessionIds }: CompactionScope,
  locations: readonly ProjectSessionLocation[],
  instructions: string | undefined,
  mode: "normal" | "tools",
) {
  if (batchSessionIds && !batchSessionIds.has(sessionId))
    return {
      status: "unauthorized" as const,
      message:
        "Cake gave this session a merge batch, so it can only prune the sessions of that batch, and only while it has the batch.",
    };
  if (!global && !batchSessionIds && !scope)
    return {
      status: "unauthorized" as const,
      message: "The caller has no registered project scope.",
    };
  if (isCakeChatSessionId(sessionId))
    return {
      status: "unavailable" as const,
      message: "Target a Project Session; this operation is unavailable for permanent chats.",
    };
  const { session, location } = yield* metadata.lookupWithLocation({ sessionId });
  if (
    (!global && !batchSessionIds && session.projectPath !== scope) ||
    !(yield* (yield* ProjectAccess).isAllowed(location.workingDirectory))
  )
    return {
      status: "unauthorized" as const,
      message: "The target is outside the caller's authorized project scope.",
    };
  // Archived routing metadata deliberately omits the Managed Worktree record.
  // Consult the retained registered locations rather than treating that omission
  // as an active checkout (or implicitly restoring it during acquisition).
  const registered = locations.find(
    (item) =>
      item.projectPath === location.projectPath &&
      item.workingDirectory === location.workingDirectory,
  );
  const worktree = registered?.managedWorktree;
  if (
    !registered ||
    (worktree?.state !== undefined && !["active", "landed"].includes(worktree.state))
  )
    return {
      status: "unavailable" as const,
      message:
        "The target worktree is retired or missing; restore it explicitly before maintenance.",
    };
  const runtimes = yield* CakeSessionRuntimes;
  const current = yield* runtimes.currentStatus({ ...location, sessionId });
  if (current?.streaming || current?.pending || current?.recoveryIssue)
    return {
      status: "busy" as const,
      message: "Target has active, pending or blocked work; nothing was aborted or queued.",
    };
  const handle = yield* acquireMaintenanceTarget(location, sessionId);
  return yield* mode === "tools" ? handle.toolPruneIfIdle() : handle.compactIfIdle(instructions);
});

/** Shared maintenance only. No lifecycle transition or message admission. */
const compactInScope = Effect.fn("SessionCompaction.compactInScope")(function* (
  targets: readonly string[],
  instructions: string | undefined,
  authority: CompactionScope,
  mode: "normal" | "tools",
) {
  const roster = yield* references.discover();
  const results: SessionCompactionResult[] = [];
  const firstByIdentity = new Map<string, number>();
  for (const reference of targets) {
    const resolved = yield* (
      reference === "parent"
        ? references.resolve(reference, authority.callingSessionId)
        : references.resolveIn(reference, roster.roster)
    ).pipe(Effect.result);
    if (resolved._tag === "Failure") {
      results.push({ reference, status: "invalid", message: resolved.failure.message });
      continue;
    }
    const sessionId = resolved.success;
    const duplicateOf = firstByIdentity.get(sessionId);
    if (duplicateOf !== undefined) {
      const first = results[duplicateOf];
      if (first) results.push({ ...first, reference, duplicateOf });
      continue;
    }
    firstByIdentity.set(sessionId, results.length);
    if (!roster.roster.some((entry) => entry.sessionId === sessionId)) {
      results.push({
        reference,
        sessionId,
        status: "invalid",
        message: "Unknown Project Session identity.",
      });
      continue;
    }
    const outcome = yield* Effect.scoped(
      compactOne(sessionId, authority, roster.locations, instructions, mode),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          status: "failed" as const,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    results.push({ reference, sessionId, ...outcome });
  }
  return results;
});

/**
 * Maintenance in the genuine invoking session's scope. The user requested it, or it is the agent of
 * a merge batch that prunes the sessions of its batch.
 */
export const compact = Effect.fn("SessionCompaction.compact")(function* (
  targets: readonly string[],
  instructions: string | undefined,
  caller: AgentControlCaller,
  mode: "normal" | "tools" = "normal",
) {
  const global = caller.kind === "cake-chat" && caller.sessionId === CAKE_CHAT_SESSION_ID;
  const projectPath = global
    ? undefined
    : caller.kind === "cake-chat"
      ? (yield* ApplicationState)
          .snapshot()
          .projects.find((project) => projectChatSessionId(project.path) === caller.sessionId)?.path
      : (caller.projectPath ??
        (yield* metadata.lookup({ sessionId: caller.sessionId })).projectPath);
  // As for the queue's own operations, which a runtime without a merge queue does not have.
  const mergeQueue = yield* Effect.serviceOption(MergeQueueStorage);
  const batch =
    mode === "tools" && Option.isSome(mergeQueue)
      ? yield* batchOfAgent(caller.sessionId).pipe(
          Effect.provideService(MergeQueueStorage, mergeQueue.value),
        )
      : undefined;
  return yield* compactInScope(
    targets,
    instructions,
    {
      global,
      projectPath,
      callingSessionId: caller.sessionId,
      ...(batch
        ? {
            batchSessionIds: new Set(
              batch.endedAt === undefined && batch.agent?.sessionId === caller.sessionId
                ? batch.sessions.map((item) => item.sessionId)
                : [],
            ),
          }
        : null),
    },
    mode,
  );
});

/** Trusted artifact command bridge only: host authority, not creator impersonation.
 * Explicit targets still require registered routing and ProjectAccess authorization.
 * No calling session means parent cannot resolve. Normal compaction is not exposed here.
 */
export const toolPruneFromArtifact = (sessionId: string) =>
  compactInScope([sessionId], undefined, { global: true }, "tools");
