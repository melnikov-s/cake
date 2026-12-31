import { Effect, FileSystem, Schema } from "effect";
import { ArtifactProjection } from "../../services/artifacts/ArtifactProjection";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { familyMemberIds } from "../../contracts/session-families/session-family-document";
import { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { widgetOfAddress } from "../../contracts/widgets/widget-address";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";

interface ArtifactGarbageCollectionStats {
  readonly skipped: boolean;
  readonly lineagesRemoved: number;
  readonly revisionsRemoved: number;
  readonly linksRemoved: number;
  readonly blobsRemoved: number;
  readonly projectionSessionsRemoved: number;
  readonly projectionLineagesRemoved: number;
}

/**
 * Conservatively reconciles the artifact repository against Cake family state and
 * Pi's authoritative durable transcripts. Any incomplete Pi enumeration fails the
 * operation before storage metadata is changed.
 */
export const collectGarbage = Effect.fn("Artifacts.collectGarbage")(function* () {
  const storage = yield* ArtifactStorage;
  const projection = yield* ArtifactProjection;
  const sessions = yield* CakeSessionRuntimes;
  const families = yield* SessionFamilyStorage;
  const configuration = yield* ProjectSessionConfiguration;

  // Snapshot first. Any concurrent publish or link changes the token and makes the
  // eventual storage mutation a conservative no-op.
  const snapshot = yield* storage.collectionSnapshot();
  const sessionRoots = [configuration.sessionDirectory, configuration.resolvedSessionDirectory];
  // Pi and Resolve create these on first use, but the scan refuses a missing one: its transcripts
  // could still hold artifacts. Without any artifact none can be lost, so create them here. One
  // that is missing later has really gone.
  if (snapshot.catalog.lineages.length === 0) {
    const files = yield* FileSystem.FileSystem;
    yield* Effect.forEach(sessionRoots, (root) =>
      files.makeDirectory(root, { recursive: true, mode: 0o700 }),
    );
  }
  const [references, familyRecords] = yield* Effect.all([
    sessions.durableArtifactReferences(sessionRoots),
    families.list(),
  ]);
  const transcriptLineageIds = yield* Effect.forEach(references.lineageIds, (lineageId) =>
    Schema.decodeUnknownEffect(ArtifactLineageId)(lineageId),
  );
  const lineageIds = new Set<string>(snapshot.catalog.lineages.map(({ id }) => id));
  /** What a widget made or linked is kept as long as the widget. A link to itself keeps nothing. */
  const keptByWidget = ({ target, lineageId }: (typeof snapshot.catalog.links)[number]) => {
    const widget = target.type === "session" ? widgetOfAddress(target.sessionId) : undefined;
    return widget !== undefined && widget !== lineageId && lineageIds.has(widget);
  };
  // The permanent coordinator survives independently of regular Pi session files.
  const survivingSessions = new Set([
    ...references.sessionIds,
    CAKE_CHAT_SESSION_ID,
    ...snapshot.catalog.links.flatMap((link) =>
      link.target.type === "session" &&
      (isCakeChatSessionId(link.target.sessionId) || keptByWidget(link))
        ? [link.target.sessionId]
        : [],
    ),
  ]);
  const collected = yield* storage.collectUnreachable({
    expectedCatalogToken: snapshot.token,
    survivingSessionIds: [...survivingSessions],
    survivingFamilyIds: familyRecords
      .filter((family) =>
        familyMemberIds(family).some((sessionId) => survivingSessions.has(sessionId)),
      )
      .map((family) => family.familyId),
    transcriptLineageIds: [
      ...transcriptLineageIds,
      ...(yield* ApplicationState).snapshot().widgetAttachments.map((entry) => entry.lineageId),
    ],
  });
  if (collected.skipped)
    return {
      ...collected,
      projectionSessionsRemoved: 0,
      projectionLineagesRemoved: 0,
    } satisfies ArtifactGarbageCollectionStats;

  const retained = yield* storage.catalog();
  const retainedBySession = new Map<string, Set<ArtifactLineageId>>();
  const retainProjection = (sessionId: string, lineageId: ArtifactLineageId) => {
    const lineages = retainedBySession.get(sessionId) ?? new Set<ArtifactLineageId>();
    lineages.add(lineageId);
    retainedBySession.set(sessionId, lineages);
  };
  for (const link of retained.links) {
    if (link.target.type === "session") {
      if (survivingSessions.has(link.target.sessionId))
        retainProjection(link.target.sessionId, link.lineageId);
      continue;
    }
    const familyId = link.target.familyId;
    const family = familyRecords.find((candidate) => candidate.familyId === familyId);
    if (!family) continue;
    for (const sessionId of familyMemberIds(family))
      if (survivingSessions.has(sessionId)) retainProjection(sessionId, link.lineageId);
  }
  const projectionStats = yield* projection
    .cleanup({
      retained: [...retainedBySession].map(([sessionId, lineageIds]) => ({
        sessionId,
        lineageIds: [...lineageIds],
      })),
    })
    .pipe(
      Effect.tapError((error) => Effect.logWarning("Artifact projection cleanup failed", error)),
      Effect.orElseSucceed(() => ({ sessionsRemoved: 0, lineagesRemoved: 0 })),
    );
  return {
    ...collected,
    projectionSessionsRemoved: projectionStats.sessionsRemoved,
    projectionLineagesRemoved: projectionStats.lineagesRemoved,
  } satisfies ArtifactGarbageCollectionStats;
});
