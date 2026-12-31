import { Effect, Option, Stream } from "effect";
import {
  isCakeChatSideChatId,
  isCakeChatSessionId,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { DiscussionSessionEnvironment } from "../../services/discussion-sessions/DiscussionSessionEnvironment";
import { resolveSessionReference } from "../../contracts/project-sessions/session-reference";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { AutomationRecords } from "../../services/automations/AutomationRecords";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  familyMember,
  familyMemberIds,
} from "../../contracts/session-families/session-family-document";
import type { ProjectSessionArchiveMetadata } from "../../services/storage/SessionArchiveStorage";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import { logSlowPhases } from "../../utils/slow-phases";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import * as discussionReferences from "../discussion-sessions/discussionSessionReferences";
import { widgetOfAddress } from "../../contracts/widgets/widget-address";
import * as projectSessionLocations from "./projectSessionLocations";
import * as metadata from "./projectSessionMetadata";

export interface SessionReferenceEntry {
  readonly sessionId: string;
  readonly title?: string;
}

/** Explicit rosters let Workboards and reminders use their already-authorized membership. */
export const resolveIn = Effect.fn("SessionReferences.resolveIn")(function* (
  reference: string,
  roster: readonly SessionReferenceEntry[],
) {
  const result = resolveSessionReference(
    reference,
    roster.map((entry) => entry.sessionId),
  );
  if (!result.ok)
    return yield* new ProjectSessionError({
      operation: "resolveSessionReference",
      message: result.error,
    });
  return result.sessionId;
});

const catalogError = (cause: unknown) =>
  new ProjectSessionError({
    operation: "sessionReferenceCatalog",
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** Identity-only roster, not a sidebar catalog. Never open transcripts just to resolve a suffix.
 * The history service merges integration bindings with legacy identities; archived project
 * metadata also retains identities whose worktree no longer exists. Never acquire runtimes here.
 */
export const discover = Effect.fn("SessionReferences.discover")(
  (projectPath?: string) =>
    logSlowPhases("sessionReferences.discover", "locations", (timer) =>
      Effect.gen(function* () {
        const sessions = yield* CakeSessionRuntimes;
        const archive = yield* SessionArchiveStorage;
        const families = yield* SessionFamilyStorage;
        const application = yield* ApplicationState;
        const locations = (yield* projectSessionLocations.locations({
          includeInactive: true,
        })).filter((location) => projectPath === undefined || location.projectPath === projectPath);
        const projects = application
          .snapshot()
          .projects.filter((project) => projectPath === undefined || project.path === projectPath);
        const roster = new Map<string, SessionReferenceEntry>();
        timer.enter("families");
        const allFamilies = yield* families.state();
        const familyState = {
          ...allFamilies,
          families: allFamilies.families.filter(
            (family) => projectPath === undefined || family.projectPath === projectPath,
          ),
        };
        const archives = new Map<string, ProjectSessionArchiveMetadata>();
        const routes = new Map<string, ProjectSessionLocation[]>();
        const idsByLocation = new Map<ProjectSessionLocation, ReadonlySet<string>>();
        for (const project of projects) {
          const sessionId = projectChatSessionId(project.path);
          roster.set(sessionId, { sessionId, title: `${project.name} / Project Chat` });
        }
        for (const family of familyState.families)
          for (const sessionId of familyMemberIds(family)) roster.set(sessionId, { sessionId });
        timer.enter("archives");
        for (const project of projects)
          for (const entry of yield* Stream.runCollect(archive.resolvedProjects(project.path))) {
            roster.set(entry.sessionId, { sessionId: entry.sessionId });
            archives.set(entry.sessionId, entry);
          }
        timer.enter("sessionIds");
        const found = yield* sessions.sessionIdsAt(locations);
        for (const [index, location] of locations.entries()) {
          const ids = found[index] ?? [];
          idsByLocation.set(location, new Set(ids));
          for (const sessionId of ids) {
            roster.set(sessionId, { sessionId });
            const candidates = routes.get(sessionId) ?? [];
            candidates.push(location);
            routes.set(sessionId, candidates);
          }
        }
        timer.count({
          locations: locations.length,
          archives: archives.size,
          identities: roster.size,
        });
        return {
          roster: [...roster.values()],
          locations,
          familyState,
          archives,
          routes,
          idsByLocation,
        };
      }),
    ),
  (effect, _projectPath?: string) => effect.pipe(Effect.mapError(catalogError)),
);

/**
 * Every session whose ID an agent can have read, also those that no list shows: attached and
 * automation sessions, native Side Chats and the sessions behind permanent chats.
 */
export const catalog = Effect.fn("SessionReferences.catalog")(function* () {
  const { roster, familyState } = yield* discover();
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const automations = yield* Effect.serviceOption(AutomationRecords);
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  const unlisted = [
    ...(familyState.sessionParents ?? []).map((item) => item.sessionId),
    ...familyState.spawnedSessions.map((item) => item.sessionId),
    ...(Option.isSome(bindings)
      ? (yield* bindings.value.list()).filter((item) => !item.deleted).map((item) => item.sessionId)
      : []),
    ...(Option.isSome(automations)
      ? automations.value.snapshot().runs.map((run) => run.sessionId)
      : []),
    // Without its database a permanent chat cannot run, but other sessions can still be found.
    ...(Option.isSome(memory)
      ? yield* memory.value.sourceIds().pipe(Effect.orElseSucceed((): readonly string[] => []))
      : []),
  ];
  return [...roster, ...unlisted.map((sessionId): SessionReferenceEntry => ({ sessionId }))];
}, Effect.mapError(catalogError));

/** Resolve recorded provenance, never infer an owner from the working directory. */
const parentTarget = Effect.fn("SessionReferences.parentTarget")(function* (
  callerSessionId?: string,
) {
  const fail = (message: string) =>
    new ProjectSessionError({ operation: "resolveSessionReference", message });
  if (callerSessionId === undefined) return yield* fail("parent requires a calling conversation");
  if (isCakeChatSessionId(callerSessionId))
    return yield* fail("This permanent chat has no parent; provide an explicit sessionId.");
  const storage = yield* SessionFamilyStorage;
  const family = yield* storage.familyForMember(callerSessionId);
  const member = family && familyMember(family, callerSessionId);
  const state = yield* storage.state();
  const target =
    member?.parentSessionId ??
    state.sessionParents?.find((item) => item.sessionId === callerSessionId)?.parentSessionId ??
    state.spawnedSessions.find((item) => item.sessionId === callerSessionId)?.requester.sessionId ??
    (isCakeChatSideChatId(callerSessionId)
      ? (yield* discussionReferences.lookup(callerSessionId)).record.parentSessionId
      : undefined);
  if (widgetOfAddress(target) !== undefined)
    return yield* fail(
      "A widget started this session. It reads your final answer and can't receive messages. For anyone else, provide an explicit sessionId.",
    );
  if (!target || target === callerSessionId)
    return yield* fail("No recorded parent is available; provide an explicit sessionId.");
  return target;
});

/** Omitted sends and explicit parent agree. Do not restore a resolved parent as a side effect. */
export const messageTarget = Effect.fn("SessionReferences.messageTarget")(function* (
  reference: string | undefined,
  callerSessionId: string,
) {
  if (reference !== undefined && reference !== "parent")
    return yield* resolve(reference, callerSessionId);
  const target = yield* parentTarget(callerSessionId);
  if (target === callerSessionId)
    return yield* new ProjectSessionError({
      operation: "resolveSessionReference",
      message: "A session thread requires two different sessions.",
    });
  if (
    isProjectChatSessionId(target) &&
    !(yield* ApplicationState)
      .snapshot()
      .projects.some((project) => projectChatSessionId(project.path) === target)
  )
    return yield* new ProjectSessionError({
      operation: "resolveSessionReference",
      message: "The recorded parent Project Chat is unavailable; provide an explicit sessionId.",
    });
  const sideChat = (yield* (yield* SessionFamilyStorage).state()).sessionParents?.find(
    (item) => item.sessionId === target && item.kind === "side-chat",
  );
  let resolved = false;
  if (isCakeChatSideChatId(target))
    resolved = (yield* discussionReferences.lookup(target)).reference.resolved;
  else if (sideChat) {
    const environment = yield* Effect.serviceOption(DiscussionSessionEnvironment);
    if (Option.isNone(environment))
      return yield* new ProjectSessionError({
        operation: "resolveSessionReference",
        message: "Parent Side Chat metadata is unavailable; provide an explicit sessionId.",
      });
    const location = yield* metadata.findLocation({ sessionId: sideChat.parentSessionId });
    const record = (yield* environment.value.list(
      location.workingDirectory,
      sideChat.parentSessionId,
    )).find((record) => record.sidecarSessionId === target);
    if (!record)
      return yield* new ProjectSessionError({
        operation: "resolveSessionReference",
        message: "The recorded parent Side Chat is unavailable; provide an explicit sessionId.",
      });
    resolved = record.status === "resolved";
  } else if (!isCakeChatSessionId(target))
    resolved = (yield* metadata.lookup({ sessionId: target })).resolved;
  if (resolved)
    return yield* new ProjectSessionError({
      operation: "resolveSessionReference",
      message: "The recorded parent is resolved; provide an explicit sessionId.",
    });
  return target;
});

export const resolve = Effect.fn("SessionReferences.resolve")(function* (
  reference: string,
  callerSessionId?: string,
) {
  if (reference === "parent") return yield* parentTarget(callerSessionId);
  // Canonical identities still undergo existence/access checks at their authoritative route.
  // Only suffixes and other roster-bound references need global identity discovery.
  const canonical = resolveSessionReference(reference, []);
  if (canonical.ok) return canonical.sessionId;
  return yield* resolveIn(reference, yield* catalog());
});
