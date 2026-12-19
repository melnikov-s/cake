import { inheritTaskInputProtection } from "../conversations/taskInputs";
import { ensureAdmittedSession as ensureSessionTodo } from "../projects/projectTodos";
import { Effect, Schema, Stream } from "effect";
import { recordActivity } from "../../services/storage/ActivityHistory";
import type { ArtifactPointer } from "../../contracts/artifacts/artifact-contract";
import {
  ArtifactLineageId,
  ArtifactRevisionNumber,
} from "../../contracts/artifacts/artifact-lineage";
import * as artifactWorkflows from "../artifacts/artifactWorkflows";
import * as projectSessionLocations from "./projectSessionLocations";
import { resolutionNamespace } from "./projectSessionResolution";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import {
  ProjectSessionError,
  type ProjectSessionTarget,
} from "../../contracts/project-sessions/project-session-data";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { announceUserSessionCreation } from "./projectSessionCreationNotice";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  archiveLocation,
  asError,
  findLocation,
  nextCopyTitle,
  publishCatalogChange,
} from "./projectSessionMetadata";
import { acquireTarget } from "./projectSessionOperations";
import * as sessionChats from "../conversations/sessionChats";
import { resolve, restore } from "./projectSessionLifecycle";

const withContinuationSource = Effect.fn("ProjectSessions.withContinuationSource")(function* <
  A,
  E,
  R,
>(
  target: ProjectSessionTarget,
  operation: "fork",
  use: (location: ProjectSessionLocation, archived: boolean) => Effect.Effect<A, E, R>,
) {
  const source = yield* findLocation(target);
  const archive = yield* SessionArchiveStorage;
  const namespace = yield* archive
    .locate(target.sessionId, archiveLocation(source))
    .pipe(asError(operation));
  const effective = yield* resolutionNamespace(target.sessionId, archiveLocation(source)).pipe(
    asError(operation),
  );
  // Read resolved sources in place without changing the family's metadata.
  return {
    result: yield* use(source, namespace === "resolved"),
    source,
    sourceWasResolved: effective === "resolved",
  };
});

export const fork = Effect.fn("ProjectSessions.fork")(function* (input: {
  readonly target: ProjectSessionTarget;
  readonly purpose?: "user" | "delegated";
  readonly entryId: string;
  readonly destinationWorkingDirectory?: string;
  readonly resolveSource?: boolean;
  readonly title?: string;
  readonly prompt?: string;
}) {
  const family = yield* Effect.flatMap(SessionFamilyStorage, (storage) =>
    storage.familyForMember(input.target.sessionId),
  ).pipe(asError("fork"));
  if (family && input.resolveSource)
    return yield* new ProjectSessionError({
      operation: "fork",
      message: "Forks from Session Family members must leave the source family active",
    });
  const continuation = yield* withContinuationSource(input.target, "fork", (source, archived) =>
    Effect.gen(function* () {
      let destination = source;
      if (
        input.destinationWorkingDirectory !== undefined &&
        input.destinationWorkingDirectory !== source.workingDirectory
      ) {
        const locations = yield* projectSessionLocations.locations().pipe(asError("fork"));
        const selectedDestination = locations.find(
          (item) => item.workingDirectory === input.destinationWorkingDirectory,
        );
        if (!selectedDestination)
          return yield* new ProjectSessionError({
            operation: "fork",
            message: "Cake could not find the destination Working Directory",
          });
        if (selectedDestination.projectPath !== source.projectPath)
          return yield* new ProjectSessionError({
            operation: "fork",
            message: "The source and destination belong to different Projects",
          });
        destination = selectedDestination;
      }

      const sessions = yield* CakeSessionRuntimes;
      const archive = yield* SessionArchiveStorage;
      const titleLocations =
        destination.workingDirectory === source.workingDirectory ? [source] : [source, destination];
      const catalogTitles = yield* Effect.all(
        titleLocations.map((location) =>
          Effect.all(
            {
              active: sessions
                .catalog({
                  workingDirectory: location.workingDirectory,
                  sessionDirectory: location.sessionDirectory,
                })
                .pipe(Stream.runCollect, asError("fork")),
              resolved: archive
                .resolved(archiveLocation(location))
                .pipe(Stream.runCollect, asError("fork")),
            },
            { concurrency: "unbounded" },
          ).pipe(
            Effect.map(({ active, resolved }) =>
              [...active, ...resolved].map((item) => item.title),
            ),
          ),
        ),
        { concurrency: "unbounded" },
      );
      const sourceTitle = yield* sessions
        .catalogEntry(
          {
            workingDirectory: source.workingDirectory,
            sessionDirectory: source.sessionDirectory,
          },
          input.target.sessionId,
        )
        .pipe(
          asError("fork"),
          Effect.map((entry) => entry?.title ?? input.target.sessionId),
        );
      const forkTitle =
        input.title?.trim() || nextCopyTitle(sourceTitle, new Set(catalogTitles.flat()));

      let sessionId: string;
      let artifactPointers: ReadonlyArray<ArtifactPointer>;
      if (destination === source && !archived) {
        const handle = yield* acquireTarget(source, input.target.sessionId, false);
        const result = yield* handle.fork(input.entryId, forkTitle).pipe(asError("fork"));
        sessionId = result.sessionId;
        artifactPointers = result.artifactPointers;
      } else {
        const result = yield* projectSessionLocations
          .forkToWorkingDirectory({
            sessionId: input.target.sessionId,
            entryId: input.entryId,
            title: forkTitle,
            source,
            destination,
          })
          .pipe(asError("fork"));
        sessionId = result.sessionId;
        artifactPointers = result.artifactPointers;
      }
      const purpose = input.purpose ?? "user";
      yield* (yield* SessionFamilyStorage)
        .registerPurpose({
          sessionId,
          projectPath: source.projectPath,
          purpose,
          createdPurpose: purpose,
        })
        .pipe(asError("fork"));
      if (purpose === "user")
        yield* announceUserSessionCreation(sessionId, destination.projectPath).pipe(
          asError("fork"),
        );
      yield* ensureSessionTodo(
        source.projectPath,
        sessionId,
        forkTitle,
        input.prompt ?? `Continue the work from ${sourceTitle}.`,
      );
      yield* inheritTaskInputProtection(input.target.sessionId, sessionId).pipe(asError("fork"));
      const artifactStorage = yield* ArtifactStorage;
      yield* Effect.forEach(
        artifactPointers,
        Effect.fn("ProjectSessions.linkForkArtifact")(function* (pointer) {
          const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(
            pointer.lineageId,
          ).pipe(asError("fork"));
          const revision = yield* Schema.decodeUnknownEffect(ArtifactRevisionNumber)(
            pointer.revision,
          ).pipe(asError("fork"));
          const stored = yield* artifactStorage.read(lineageId, revision).pipe(asError("fork"));
          if (!stored || stored.metadata.digest !== pointer.digest)
            return yield* new ProjectSessionError({
              operation: "fork",
              message: `Artifact ${pointer.lineageId}@r${pointer.revision} does not match storage`,
            });
          yield* artifactWorkflows
            .linkSession(lineageId, sessionId, { mode: "pinned", revision })
            .pipe(asError("fork"));
        }),
        { discard: true },
      );
      return { sessionId, destination, forkTitle };
    }),
  );
  yield* recordActivity({
    id: `created:${continuation.result.sessionId}`,
    kind: "session-created",
    title: continuation.result.forkTitle,
    detail: "Forked Project Session",
    projectPath: continuation.result.destination.projectPath,
    sessionId: continuation.result.sessionId,
    sourceSessionId: input.target.sessionId,
  });
  if (input.resolveSource && !continuation.sourceWasResolved) yield* resolve(input.target);
  yield* publishCatalogChange(
    continuation.result.sessionId,
    continuation.result.destination,
    false,
  );
  return { sessionId: continuation.result.sessionId };
});

export const toolPrune = Effect.fn("ProjectSessions.toolPrune")(function* (input: {
  readonly target: ProjectSessionTarget;
  readonly entryId: string;
  readonly prompt?: string;
}) {
  let source = yield* findLocation(input.target);
  const namespace = yield* resolutionNamespace(
    input.target.sessionId,
    archiveLocation(source),
  ).pipe(asError("toolPrune"));
  if (namespace === "resolved") {
    yield* restore(input.target);
    source = yield* findLocation(input.target);
  }

  const handle = yield* acquireTarget(source, input.target.sessionId, false);
  const result = yield* handle.toolPrune(input.entryId).pipe(asError("toolPrune"));
  const continuationPrompt = input.prompt?.trim();
  if (continuationPrompt)
    yield* sessionChats
      .deliver(
        {
          sessionId: result.sessionId,
          text: continuationPrompt,
          attachments: [],
          renderUserMessageAsMarkdown: false,
        },
        "prompt",
      )
      .pipe(asError("toolPrune"));
  else yield* publishCatalogChange(result.sessionId, source, false);
  return { sessionId: result.sessionId };
});
