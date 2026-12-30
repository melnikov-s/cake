import { Effect, Schema } from "effect";
import {
  ArtifactStableRef,
  parseArtifactRef,
  artifactRevisionToRecord,
} from "../../contracts/artifacts/artifact-lineage";
import { ArtifactProjection } from "../../services/artifacts/ArtifactProjection";
import { ClientEvents } from "../../services/clients/ClientEvents";
import * as workflows from "./artifactWorkflows";

export const resolve = Effect.fn("AgentArtifacts.resolve")(function* (
  sessionId: string,
  reference: string,
) {
  const ref = yield* Schema.decodeUnknownEffect(ArtifactStableRef)(reference);
  const effective = yield* workflows.resolveEffectiveReference(sessionId, ref);
  const metadata = yield* (yield* ArtifactProjection).materialize({
    sessionId,
    revision: effective.revision,
    latestRevision: effective.latestRevision,
    linkMode: effective.link.selection.mode,
  });
  return { record: artifactRevisionToRecord(effective.revision), metadata };
});

/** As `resolve`, for a look that needs no files. */
export const read = Effect.fn("AgentArtifacts.read")(function* (
  sessionId: string,
  reference: string,
) {
  const ref = yield* Schema.decodeUnknownEffect(ArtifactStableRef)(reference);
  return artifactRevisionToRecord(
    (yield* workflows.resolveEffectiveReference(sessionId, ref)).revision,
  );
});

/** A present request is an explicit link intent, but existing link selection is preserved. */
export const resolveForPresentation = Effect.fn("AgentArtifacts.resolveForPresentation")(function* (
  sessionId: string,
  reference: string,
) {
  return yield* resolve(sessionId, reference).pipe(
    Effect.catchTag("ArtifactNotLinked", () =>
      link(sessionId, reference).pipe(Effect.andThen(resolve(sessionId, reference))),
    ),
  );
});

export const listMetadata = Effect.fn("AgentArtifacts.listMetadata")(function* (sessionId: string) {
  const effective = yield* workflows.listEffectiveSessionArtifacts(sessionId);
  const projection = yield* ArtifactProjection;
  return yield* Effect.forEach(effective.slice(0, 100), (item) =>
    projection.materialize({
      sessionId,
      revision: item.revision,
      latestRevision: item.latestRevision,
      linkMode: item.link.selection.mode,
    }),
  );
});

export const historyMetadata = Effect.fn("AgentArtifacts.historyMetadata")(function* (
  sessionId: string,
  reference: string,
) {
  const ref = yield* Schema.decodeUnknownEffect(ArtifactStableRef)(reference);
  const parsed = parseArtifactRef(ref);
  const effective = yield* workflows.resolveEffectiveReference(sessionId, ref);
  const revisions = yield* workflows.historyForSession(sessionId, parsed.lineageId);
  const projection = yield* ArtifactProjection;
  return yield* Effect.forEach(revisions.slice(-100), (revision) =>
    projection.materialize({
      sessionId,
      revision,
      latestRevision: effective.latestRevision,
      linkMode: effective.link.selection.mode,
    }),
  );
});

export const link = Effect.fn("AgentArtifacts.link")(function* (
  sessionId: string,
  reference: string,
) {
  const ref = yield* Schema.decodeUnknownEffect(ArtifactStableRef)(reference);
  const parsed = parseArtifactRef(ref);
  yield* workflows.resolveReferenceMetadata(ref);
  yield* workflows.linkForSession(
    parsed.lineageId,
    sessionId,
    parsed.revision === undefined
      ? { mode: "follow-latest" }
      : { mode: "pinned", revision: parsed.revision },
  );
  (yield* ClientEvents).broadcast({
    type: "artifact-catalog-invalidated",
    lineageId: parsed.lineageId,
  });
  return (yield* resolve(sessionId, reference)).metadata;
});
