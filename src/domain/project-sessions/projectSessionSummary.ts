import { Effect, Option } from "effect";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { remoteWorkspaceIntegration } from "../../services/integrations/remoteWorkspace";
import type { SessionRelationship } from "../../contracts/session-families/session-family-document";
import {
  SESSION_TITLE_MAX_LENGTH,
  type PiSessionSummary,
} from "../../contracts/conversations/session-contract";
import type {
  ProjectSessionLocation,
  ProjectSessionSummary,
} from "../../contracts/project-sessions/project-session-data";
import type { ProjectSessionArchiveMetadata } from "../../services/storage/SessionArchiveStorage";
import {
  familyChildren,
  familyDepth,
  familyMember,
  type SessionFamily,
  type SpawnedSession,
} from "../../contracts/session-families/session-family-document";

const projectHandoff = (handoff: ProjectSessionSummary["handoff"]) =>
  handoff
    ? {
        handoff: {
          currentSessionId: handoff.currentSessionId,
          currentIntegration: handoff.currentIntegration,
          index: handoff.index,
          count: handoff.count,
        },
      }
    : {};
export const summary = (
  item: PiSessionSummary,
  location: ProjectSessionLocation,
  resolved: boolean,
  unreadIds: ReadonlySet<string>,
  running: boolean,
  family?: SessionFamily,
  spawn?: SpawnedSession,
  recoveryIssue?: string,
  latestTurnOutcome?: ProjectSessionSummary["latestTurnOutcome"],
  workingStartedAt?: number,
  relationship?: SessionRelationship,
  lastCompletedAt?: number,
  handoff?: ProjectSessionSummary["handoff"],
  waitingForBackground = false,
  backgroundJobs?: ProjectSessionSummary["backgroundJobs"],
): ProjectSessionSummary => {
  const projected: ProjectSessionSummary = {
    sessionId: item.id,
    ...projectHandoff(handoff),
    ...(item.integration ? { integration: item.integration } : null),
    ...(item.integrationUnavailable ? { integrationUnavailable: true } : null),
    ...(item.remoteWorkspace ? { remoteWorkspace: true } : null),
    purpose: relationship?.purpose ?? "user",
    ...(relationship?.subject ? { subject: relationship.subject } : null),
    title: item.title,
    createdAt: item.created,
    modifiedAt: item.modified,
    messageCount: item.messageCount,
    resolved,
    unread: unreadIds.has(item.id),
    running,
    projectPath: location.projectPath,
    projectName: location.projectName,
    workingDirectory: location.workingDirectory,
  };
  if (item.parentSessionId !== undefined)
    Object.assign(projected, { parentSessionId: item.parentSessionId });
  if (location.managedWorktree !== undefined)
    Object.assign(projected, {
      worktreeName: location.managedWorktree.branch.replace(/^agent\//, ""),
    });
  if (waitingForBackground) Object.assign(projected, { waitingForBackground });
  if (backgroundJobs) Object.assign(projected, { backgroundJobs });
  if (workingStartedAt !== undefined && (running || waitingForBackground))
    Object.assign(projected, { workingStartedAt });
  if (recoveryIssue !== undefined) Object.assign(projected, { recoveryIssue });
  if (latestTurnOutcome !== undefined) Object.assign(projected, { latestTurnOutcome });
  if (lastCompletedAt !== undefined) Object.assign(projected, { lastCompletedAt });
  applyFamilySummary(projected, family);
  if (spawn?.requester.kind === "cake-chat")
    Object.assign(projected, {
      cakeChatLaunch: {
        requesterSessionId: spawn.requester.sessionId,
        ...(spawn.launchedAt ? { launchedAt: spawn.launchedAt } : null),
        ...(spawn.lastReport ? { lastReport: spawn.lastReport } : null),
      },
    });
  return projected;
};

function applyFamilySummary(projected: ProjectSessionSummary, family?: SessionFamily) {
  if (!family) return;
  const member = familyMember(family, projected.sessionId);
  const depth = familyDepth(family, projected.sessionId);
  if (!member || depth === undefined) return;
  Object.assign(projected, {
    familyId: family.familyId,
    familyParentSessionId: member.parentSessionId ?? member.sessionId,
    familyChildSessionIds: familyChildren(family, member.sessionId).map((child) => child.sessionId),
    familyDepth: depth,
  });
  if (member.parentSessionId) {
    const order = familyChildren(family, member.parentSessionId).findIndex(
      (sibling) => sibling.sessionId === member.sessionId,
    );
    Object.assign(projected, { familyChildOrder: order });
  }
}

export const archivedSummary = Effect.fn("ProjectSessions.archivedSummary")(function* (
  entry: ProjectSessionArchiveMetadata,
  title: string | undefined,
  unreadIds: ReadonlySet<string>,
  family?: SessionFamily,
  relationship?: SessionRelationship,
  handoff?: ProjectSessionSummary["handoff"],
) {
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  const unavailable =
    entry.integration &&
    (Option.isNone(registry) || !(yield* registry.value.has(entry.integration)));
  const remote = !unavailable && (yield* remoteWorkspaceIntegration(entry.integration));
  const projected: ProjectSessionSummary = {
    sessionId: entry.sessionId,
    ...projectHandoff(handoff),
    ...(unavailable ? { integrationUnavailable: true } : null),
    ...(remote ? { remoteWorkspace: true } : null),
    ...(entry.integration ? { integration: entry.integration } : null),
    purpose: relationship?.purpose ?? "user",
    ...(relationship?.subject ? { subject: relationship.subject } : null),
    // The archive index retains the last name even when the Pi file is missing.
    title: ((title && title !== entry.sessionId ? title : entry.title) || entry.sessionId).slice(
      0,
      SESSION_TITLE_MAX_LENGTH,
    ),
    createdAt: entry.createdAt,
    modifiedAt: entry.modifiedAt,
    messageCount: 0,
    resolved: true,
    unread: unreadIds.has(entry.sessionId),
    running: false,
    projectPath: entry.projectPath,
    projectName: entry.projectName,
    workingDirectory: entry.workingDirectory,
  };
  if (entry.worktreeName) Object.assign(projected, { worktreeName: entry.worktreeName });
  applyFamilySummary(projected, family);
  return projected;
});
