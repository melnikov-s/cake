import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { Effect, Option, Stream } from "effect";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { readSessionWebUrl } from "../../contracts/integrations/session-web-url";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import type {
  ProjectSessionSignal,
  ProjectSessionSignalsUpdate,
} from "../../contracts/project-sessions/project-session-signals";
import {
  familyMember,
  familyMemberIds,
  type SessionFamily,
  type SessionFamilyDocument,
} from "../../contracts/session-families/session-family-document";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import {
  SessionCatalogChanges,
  type SessionCatalogChange,
} from "../../services/session-catalogs/SessionCatalogChanges";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import * as projectSessionLocations from "./projectSessionLocations";

const signalFor = Effect.fn("ProjectSessions.signalFor")(function* (
  sessionId: string,
  location: Pick<ProjectSessionLocation, "projectPath" | "workingDirectory" | "sessionDirectory">,
  families: SessionFamilyDocument,
  family: SessionFamily | undefined = families.families.find((family) =>
    familyMember(family, sessionId),
  ),
) {
  const sessions = yield* CakeSessionRuntimes;
  const application = yield* ApplicationState;
  const spawn = families.spawnedSessions.find((spawn) => spawn.sessionId === sessionId);
  const status = yield* sessions.currentStatus({ ...location, sessionId });
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const binding = Option.isSome(bindings)
    ? yield* bindings.value.get(sessionId).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  const webUrl = readSessionWebUrl(binding?.webUrl);
  return {
    sessionId,
    ...(binding ? { integration: binding.integration } : null),
    ...(binding?.handoffFrom ? { handoffFrom: binding.handoffFrom } : null),
    ...(webUrl ? { webUrl } : null),
    purpose: sessionPurpose(families, sessionId),
    projectPath: location.projectPath,
    workingDirectory: location.workingDirectory,
    running: status?.streaming ?? false,
    ...(status?.workingStartedAt !== undefined
      ? { workingStartedAt: status.workingStartedAt }
      : null),
    unread: application.snapshot().unreadSessionIds.includes(sessionId),
    ...(status?.recoveryIssue ? { recoveryIssue: status.recoveryIssue } : null),
    ...(status?.latestTurnOutcome ? { latestTurnOutcome: status.latestTurnOutcome } : null),
    ...(spawn?.requester.kind === "cake-chat"
      ? {
          cakeChatLaunch: {
            requesterSessionId: spawn.requester.sessionId,
            ...(spawn.launchedAt ? { launchedAt: spawn.launchedAt } : null),
            ...(spawn.lastReport ? { lastReport: spawn.lastReport } : null),
          },
        }
      : null),
    ...(family
      ? {
          familyParentSessionId: familyMember(family, sessionId)?.parentSessionId ?? sessionId,
          familyChildSessionIds: family.children
            .filter((child) => child.parentSessionId === sessionId)
            .map((child) => child.sessionId),
        }
      : null),
  } satisfies ProjectSessionSignal;
});

/** Filename membership and recovery/activity only. Never calls catalog, catalogEntry or inspect. */
const snapshot = Effect.fn("ProjectSessions.signalsSnapshot")(function* () {
  const runtimes = yield* CakeSessionRuntimes;
  const archive = yield* SessionArchiveStorage;
  const configuration = yield* ProjectSessionConfiguration;
  const locations = [...(yield* projectSessionLocations.locations({ includeInactive: true }))];
  const families = yield* (yield* SessionFamilyStorage).state();
  const focus = new Set(
    families.sessionPurposes
      ?.filter((item) => item.subject?.mode === "focus")
      .map((item) => item.sessionId),
  );
  const registered = new Set(locations.map((location) => location.projectPath));
  const familyMembers = new Set<string>();
  const resolution = yield* archive.resolutionSnapshot();
  const resolvedSessionIds = new Set(Object.values(resolution.directories).flat());
  // A family can outlive its retired checkout's registration.
  for (const family of families.families) {
    const namespace = yield* archive.locate(family.parentSessionId, {
      cwd: family.workingDirectory,
      activeRoot: configuration.sessionDirectory,
      resolvedRoot: configuration.resolvedSessionDirectory,
    });
    for (const id of familyMemberIds(family)) {
      familyMembers.add(id);
      if (namespace === "resolved") resolvedSessionIds.add(id);
      else resolvedSessionIds.delete(id);
    }
    if (!registered.has(family.projectPath)) continue;
    for (const id of familyMemberIds(family)) {
      const member = familyMember(family, id);
      if (
        member &&
        !locations.some((location) => location.workingDirectory === member.workingDirectory)
      )
        locations.push({
          projectPath: family.projectPath,
          projectName: family.projectPath,
          workingDirectory: member.workingDirectory,
          sessionDirectory: configuration.sessionDirectory,
          resolvedSessionDirectory: configuration.resolvedSessionDirectory,
        });
    }
  }
  const signals = new Map<string, ProjectSessionSignal>();
  for (const location of locations) {
    const resolved = yield* archive.resolvedIds({
      cwd: location.workingDirectory,
      activeRoot: location.sessionDirectory,
      resolvedRoot: location.resolvedSessionDirectory,
    });
    const ids = yield* runtimes.sessionIds(location).pipe(Stream.runCollect);
    for (const id of ids) {
      // A member's own storage bit is not lifecycle authority, even on reconnect.
      if (
        !(familyMembers.has(id) ? resolvedSessionIds.has(id) : resolved.has(id)) &&
        !isCakeChatSessionId(id) &&
        !focus.has(id)
      )
        signals.set(id, yield* signalFor(id, location, families));
    }
  }
  return {
    registeredPaths: JSON.stringify([...registered]),
    update: {
      _tag: "Snapshot",
      purposes: Object.fromEntries(
        (families.sessionPurposes ?? [])
          .filter((item) => registered.has(item.projectPath) && !focus.has(item.sessionId))
          .map((item) => [item.sessionId, item.purpose]),
      ),
      sessions: [...signals.values()],
      resolvedSessionIds: [...resolvedSessionIds],
    } satisfies ProjectSessionSignalsUpdate,
  };
});

type StructuralChange = Extract<
  SessionCatalogChange,
  { _tag: "ProjectSessionChanged" | "ProjectSessionsTransitioned" }
>;

type Reconciled = Extract<ProjectSessionSignalsUpdate, { _tag: "Reconciled" }>;

const reconcile = Effect.fn("ProjectSessions.reconcileSignals")(function* (
  change: StructuralChange,
) {
  const application = yield* ApplicationState;
  const archive = yield* SessionArchiveStorage;
  const configuration = yield* ProjectSessionConfiguration;
  const families = yield* (yield* SessionFamilyStorage).state();
  const registered = application
    .snapshot()
    .projects.some(({ path }) => path === change.projectPath);
  const entries: Reconciled["entries"][number][] = [];
  const seen = new Set<string>();
  for (const target of change._tag === "ProjectSessionChanged" ? [change] : change.sessions) {
    if (
      seen.has(target.sessionId) ||
      isCakeChatSessionId(target.sessionId) ||
      families.sessionPurposes?.some(
        (item) => item.sessionId === target.sessionId && item.subject?.mode === "focus",
      )
    )
      continue;
    const family = families.families.find((family) => familyMember(family, target.sessionId));
    const locate = (sessionId: string, workingDirectory: string) =>
      archive.locate(sessionId, {
        cwd: workingDirectory,
        activeRoot: configuration.sessionDirectory,
        resolvedRoot: configuration.resolvedSessionDirectory,
      });
    const authorityId = family?.parentSessionId ?? target.sessionId;
    const authority = yield* locate(
      authorityId,
      family?.workingDirectory ?? target.workingDirectory,
    );
    for (const sessionId of family ? familyMemberIds(family) : [target.sessionId]) {
      seen.add(sessionId);
      const workingDirectory =
        (family && familyMember(family, sessionId)?.workingDirectory) ?? target.workingDirectory;
      const purpose = registered
        ? families.sessionPurposes?.find((record) => record.sessionId === sessionId)?.purpose
        : undefined;
      const resolved = authority === "resolved";
      const active =
        registered &&
        !resolved &&
        (sessionId === authorityId ? authority : yield* locate(sessionId, workingDirectory)) !==
          undefined;
      entries.push({
        sessionId,
        resolved,
        ...(purpose ? { purpose } : null),
        ...(active
          ? {
              session: yield* signalFor(
                sessionId,
                {
                  projectPath: change.projectPath,
                  workingDirectory,
                  sessionDirectory: configuration.sessionDirectory,
                },
                families,
                family,
              ),
            }
          : null),
      });
    }
  }
  return { _tag: "Reconciled", entries } satisfies Reconciled;
});

const projectChange = Effect.fn("ProjectSessions.projectSignalChange")(function* (
  change: SessionCatalogChange,
) {
  if (change._tag === "ProjectSessionChanged" || change._tag === "ProjectSessionsTransitioned")
    return yield* reconcile(change);
  if (change._tag === "ProjectSessionRemoved")
    return { _tag: "Removed", sessionId: change.sessionId } as const;
  if (change._tag === "ProjectSessionTitleChanged")
    return { _tag: "TitleChanged", sessionId: change.sessionId, title: change.title } as const;
  if (
    change._tag === "ProjectSessionActivityChanged" ||
    change._tag === "ProjectSessionTurnSettled" ||
    change._tag === "ProjectSessionStatusChanged"
  ) {
    const application = yield* ApplicationState;
    if (!application.snapshot().projects.some(({ path }) => path === change.projectPath)) return;
    const configuration = yield* ProjectSessionConfiguration;
    const archive = yield* SessionArchiveStorage;
    const families = yield* (yield* SessionFamilyStorage).state();
    if (
      families.sessionPurposes?.some(
        (item) => item.sessionId === change.sessionId && item.subject?.mode === "focus",
      )
    )
      return;
    const family = families.families.find((family) => familyMember(family, change.sessionId));
    const workingDirectory =
      (family && familyMember(family, change.sessionId)?.workingDirectory) ??
      change.workingDirectory;
    const sessionDirectory =
      "sessionDirectory" in change ? change.sessionDirectory : configuration.sessionDirectory;
    const location = (cwd: string) => ({
      cwd,
      activeRoot: sessionDirectory,
      resolvedRoot: configuration.resolvedSessionDirectory,
    });
    // Resolve against the same authority as reconnect. A member's own namespace
    // can answer presence, but can neither resolve nor restore the family.
    const rootNamespace = family
      ? yield* archive.locate(family.parentSessionId, location(family.workingDirectory))
      : undefined;
    const resolved = family
      ? rootNamespace === "resolved"
      : (change._tag === "ProjectSessionStatusChanged" && change.resolved) ||
        (yield* archive.resolvedIds(location(workingDirectory))).has(change.sessionId);
    if (resolved) return { _tag: "Resolved", sessionId: change.sessionId } as const;
    const session = yield* signalFor(
      change.sessionId,
      { ...change, workingDirectory, sessionDirectory },
      families,
      family,
    );
    const namespace =
      family?.parentSessionId === change.sessionId
        ? rootNamespace
        : yield* archive.locate(change.sessionId, location(workingDirectory));
    if (!family && namespace === "resolved")
      return { _tag: "Resolved", sessionId: change.sessionId } as const;
    if (namespace === undefined) {
      // Turn admission precedes Pi's first durable message. Keep live activity,
      // but defer details demand until the first-transcript catalog change.
      if (session.running)
        return { _tag: "Upserted", session: { ...session, awaitingTranscript: true } } as const;
      const purpose = families.sessionPurposes?.find(
        ({ sessionId }) => sessionId === change.sessionId,
      )?.purpose;
      return {
        _tag: "Reconciled",
        entries: [
          { sessionId: change.sessionId, resolved: false, ...(purpose ? { purpose } : null) },
        ],
      } satisfies Reconciled;
    }
    return { _tag: "Upserted", session } as const;
  }
});

/** Always-on summary signals are independent of the disposable Sessions list observation. */
export const observeSignals = Effect.fn("ProjectSessions.observeSignals")(function* () {
  const catalogs = yield* SessionCatalogChanges;
  const application = yield* ApplicationState;
  return Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* catalogs.subscribe();
      const initial = yield* snapshot();
      const projects = application.changes().pipe(
        Stream.map(({ state }) => JSON.stringify(state.projects.map(({ path }) => path))),
        // Current-first catches registrations that changed during the initial scan.
        Stream.prepend([initial.registeredPaths]),
        Stream.changes,
        Stream.drop(1),
        Stream.map(() => ({ _tag: "RefreshSignals" as const })),
      );
      return Stream.succeed(initial.update).pipe(
        Stream.concat(
          Stream.merge(changes, projects).pipe(
            Stream.mapEffect((change) =>
              Effect.gen(function* () {
                if (change._tag === "RefreshSignals" || change._tag === "Resync")
                  return (yield* snapshot()).update;
                return yield* projectChange(change);
              }),
            ),
            Stream.filter((update) => update !== undefined),
          ),
        ),
      );
    }),
  ).pipe(
    Stream.mapError(
      (error) =>
        new ProjectSessionError({
          operation: "signals",
          message: error instanceof Error ? error.message : String(error),
        }),
    ),
  );
});
