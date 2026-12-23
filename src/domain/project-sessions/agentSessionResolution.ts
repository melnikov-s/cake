import { Effect, Option } from "effect";
import type { SessionResolveInput } from "../../contracts/project-sessions/session-resolve-control";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import type { ResolutionCleanupFailure } from "../../contracts/project-sessions/project-session-resolution";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { SavedDraftStorage } from "../../services/storage/SavedDraftStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import * as lifecycle from "./projectSessionLifecycle";
import { findLocation } from "./projectSessionMetadata";
import * as savedDrafts from "./savedDrafts";
import * as sessionReferences from "./sessionReferences";

interface ResolutionScope {
  readonly callingSessionId?: string;
  /** Omitted only for global Cake Chat and trusted artifacts without a calling session. */
  readonly projectPath?: string;
}

const rejected = (message: string) => new ProjectSessionError({ operation: "resolve", message });

const requireScope = Effect.fn("AgentSessionResolution.requireScope")(function* (
  projectPath: string,
  scope: ResolutionScope,
) {
  if (
    (scope.projectPath !== undefined && scope.projectPath !== projectPath) ||
    !(yield* (yield* ProjectAccess).isAllowed(projectPath))
  )
    return yield* rejected("The target is outside the caller's authorized project scope.");
});

const transitionOne = Effect.fn("AgentSessionResolution.transitionOne")(function* (
  sessionId: string,
  resolved: boolean,
  scope: ResolutionScope,
) {
  const storage = yield* Effect.serviceOption(SavedDraftStorage);
  const draft = Option.isSome(storage)
    ? (yield* storage.value.list()).find(
        (record) => record.sessionId === sessionId && record.status !== "activated",
      )
    : undefined;
  if (draft && Option.isSome(storage)) {
    yield* requireScope(draft.projectPath, scope);
    if (!resolved || draft.resolved || draft.status !== "saved")
      return yield* rejected("This saved Draft cannot be resolved or restored.");
    // An unsent Draft has no history to archive; resolving it discards it.
    yield* savedDrafts
      .remove(sessionId, draft.revision)
      .pipe(Effect.provideService(SavedDraftStorage, storage.value));
    return [];
  }
  const location = yield* findLocation({ sessionId });
  yield* requireScope(location.projectPath, scope);
  const target = { sessionId, workingDirectory: location.workingDirectory };
  if (!resolved) {
    yield* lifecycle.restore(target);
    return [];
  }
  return yield* lifecycle.resolve(target).pipe(
    Effect.as<readonly ResolutionCleanupFailure[]>([]),
    // The archive already committed; only checkout retirement needs attention.
    Effect.catchTag("ResolutionCleanupFailed", (failure) =>
      Effect.succeed(failure.cleanupFailures),
    ),
  );
});

/**
 * Agent Resolve/restore needs no window: the lifecycle authority owns idle, family, worktree and
 * to-do rules, and never stops a running reply to satisfy them.
 */
export const setResolved = Effect.fn("AgentSessionResolution.setResolved")(function* (
  input: SessionResolveInput,
  scope: ResolutionScope,
) {
  // Reject an ambiguous batch before changing anything.
  const requested = new Set(
    yield* Effect.forEach(input.targets, (target) =>
      sessionReferences.resolve(target.sessionId, scope.callingSessionId),
    ),
  );
  const families = yield* SessionFamilyStorage;
  // The root's transition already covers members named beside it.
  const plans = new Map<string, string[]>();
  for (const sessionId of requested) {
    const root = (yield* families.familyForMember(sessionId))?.parentSessionId;
    const owner = root !== undefined && requested.has(root) ? root : sessionId;
    plans.set(owner, [...(plans.get(owner) ?? []), sessionId]);
  }
  const changed: string[] = [];
  const failures: { sessionId: string; reason: string }[] = [];
  const cleanupFailures: ResolutionCleanupFailure[] = [];
  for (const [owner, sessionIds] of plans) {
    const outcome = yield* transitionOne(owner, input.resolved, scope).pipe(Effect.result);
    if (outcome._tag === "Failure") {
      const reason = outcome.failure.message;
      failures.push(...sessionIds.map((sessionId) => ({ sessionId, reason })));
    } else {
      changed.push(...sessionIds);
      cleanupFailures.push(...outcome.success);
    }
  }
  return { changed, failures, cleanupFailures };
});
