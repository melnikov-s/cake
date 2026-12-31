import { Effect, Layer, Option, Schema } from "effect";
import {
  ArtifactLineageId,
  ArtifactRevisionNumber,
  ArtifactStableRef,
  artifactRevisionToRecord,
  parseArtifactRef,
} from "../contracts/artifacts/artifact-lineage";
import * as artifactWorkflows from "../domain/artifacts/artifactWorkflows";
import * as artifactState from "../domain/artifacts/artifactState";
import * as agentArtifactAccess from "../domain/artifacts/agentArtifactAccess";
import * as messageBoards from "../domain/artifacts/messageBoards";
import type { MessageBoardStorage } from "../services/storage/MessageBoardStorage";
import { ClientEvents } from "../services/clients/ClientEvents";
import { runInOperationWith } from "../utils/promise-operation";
import { ArtifactStorage } from "../services/storage/ArtifactStorage";
import { ArtifactRuntime } from "../services/artifact-runtime/ArtifactRuntime";
import { ReviewStorage } from "../services/storage/ReviewStorage";
import { SessionFamilyStorage } from "../services/storage/SessionFamilyStorage";
import type { SessionArchiveStorage } from "../services/storage/SessionArchiveStorage";
import { RendererRequestCoordinator } from "../services/renderer-requests/RendererRequestCoordinator";
import { ProjectSessionIntegrationHost } from "./ProjectSessionIntegrationHost";
import { PiModels } from "../services/pi/PiModels";
import { RenderedWidgetCapture } from "../services/widgets/RenderedWidgetCapture";
import { WidgetBrowserOutputs } from "../services/widgets/WidgetBrowserOutputs";
import { WidgetTemplates } from "../services/widgets/WidgetTemplates";
import { WidgetPackages } from "../services/widgets/WidgetPackages";
import { compileInlineWidget } from "../services/widgets/inline-widget-service";
import { RenderedWidgetCaptureError } from "../contracts/widgets/rendered-widget-capture-errors";
import { generateReviewedWidget } from "../domain/widgets/widgetGenerationReview";
import { importWorkspaceFile } from "../services/artifacts/importWorkspaceFile";
import { ArtifactProjection } from "../services/artifacts/ArtifactProjection";
import {
  ProjectSessionRuntimeHost,
  ProjectSessionRuntimeHostError,
  type ProjectSessionRuntimeIntegrations,
} from "../services/pi/ProjectSessionRuntimeHost";

interface SessionIntegration {
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly host: ProjectSessionIntegrationHost;
}

const runtimeError = (operation: string, cause: unknown) =>
  new ProjectSessionRuntimeHostError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

export interface ProjectSessionRuntimeHostLiveOptions {
  readonly agentDirectory: string;
  readonly sessionDirectory: string;
  readonly widgetSessionDirectory: string;
}

export const makeProjectSessionRuntimeHostLive = (
  options: ProjectSessionRuntimeHostLiveOptions,
): Layer.Layer<
  ProjectSessionRuntimeHost,
  never,
  | WidgetBrowserOutputs
  | WidgetPackages
  | WidgetTemplates
  | ArtifactProjection
  | ArtifactStorage
  | MessageBoardStorage
  | ClientEvents
  | PiModels
  | RendererRequestCoordinator
  | ReviewStorage
  | SessionArchiveStorage
  | SessionFamilyStorage
> =>
  Layer.effect(
    ProjectSessionRuntimeHost,
    Effect.gen(function* () {
      const artifacts = yield* ArtifactStorage;
      const artifactRuntime = yield* Effect.serviceOption(ArtifactRuntime);
      const browserOutputs = yield* WidgetBrowserOutputs;
      const widgetPackages = yield* WidgetPackages;
      const widgetTemplates = yield* WidgetTemplates;
      const artifactProjection = yield* ArtifactProjection;
      const families = yield* SessionFamilyStorage;
      const clientEvents = yield* ClientEvents;
      const reviews = yield* ReviewStorage;
      const rendererRequests = yield* RendererRequestCoordinator;
      const models = yield* PiModels;
      const widgetCapture = yield* Effect.serviceOption(RenderedWidgetCapture);
      const adapterContext = yield* Effect.context<
        | ArtifactProjection
        | ArtifactStorage
        | MessageBoardStorage
        | PiModels
        | RendererRequestCoordinator
        | SessionArchiveStorage
        | SessionFamilyStorage
      >();
      const runAdapter = runInOperationWith(adapterContext);
      /** Open widgets then look again whether their template has a newer version. */
      const templatesChange = <A, E>(change: Effect.Effect<A, E>) =>
        Effect.tap(change, () =>
          Effect.sync(() => clientEvents.broadcast({ type: "widget-templates-invalidated" })),
        );
      const provideArtifactServices = <A, E>(
        effect: Effect.Effect<A, E, ArtifactStorage | SessionFamilyStorage>,
      ): Effect.Effect<A, E> => {
        const provided = effect.pipe(
          Effect.provideService(ArtifactStorage, artifacts),
          Effect.provideService(SessionFamilyStorage, families),
        );
        return Option.isSome(artifactRuntime)
          ? provided.pipe(Effect.provideService(ArtifactRuntime, artifactRuntime.value))
          : provided;
      };
      const projectEffective = Effect.fn("ProjectSessionRuntimeHost.projectArtifact")(function* (
        sessionId: string,
        effective: artifactWorkflows.EffectiveArtifact,
        latestRevision: ArtifactRevisionNumber,
      ) {
        return yield* artifactProjection.materialize({
          sessionId,
          revision: effective.revision,
          latestRevision,
          linkMode: effective.link.selection.mode,
        });
      });
      const resolveForSession = Effect.fn("ProjectSessionRuntimeHost.resolveArtifact")(function* (
        sessionId: string,
        reference: string,
      ) {
        return yield* provideArtifactServices(
          agentArtifactAccess
            .resolve(sessionId, reference)
            .pipe(Effect.provideService(ArtifactProjection, artifactProjection)),
        );
      });
      const listMetadataForSession = Effect.fn("ProjectSessionRuntimeHost.listArtifactMetadata")(
        function* (sessionId: string) {
          const effective = yield* provideArtifactServices(
            artifactWorkflows.listEffectiveSessionArtifacts(sessionId),
          );
          const catalog = yield* artifacts.catalog();
          return yield* Effect.forEach(effective.slice(0, 100), (item) => {
            const lineage = catalog.lineages.find(
              (candidate) => candidate.id === item.revision.lineageId,
            );
            return projectEffective(
              sessionId,
              item,
              lineage?.latestRevision ?? item.revision.metadata.revision,
            );
          });
        },
      );
      const sessions = new Map<string, SessionIntegration>();

      const release = Effect.fn("ProjectSessionRuntimeHost.release")(function* (
        integration: SessionIntegration,
      ) {
        integration.host[Symbol.dispose]();
        if (sessions.get(integration.sessionId) !== integration) return;
        sessions.delete(integration.sessionId);
        yield* rendererRequests.releaseSession({
          _tag: "ProjectSession",
          sessionId: integration.sessionId,
        });
      });
      const releaseWorkingDirectory = Effect.fn(
        "ProjectSessionRuntimeHost.releaseWorkingDirectory",
      )(function* (workingDirectory: string) {
        for (const integration of sessions.values())
          if (integration.workingDirectory === workingDirectory) yield* release(integration);
        yield* rendererRequests.releaseWorkingDirectory(workingDirectory);
      });
      const prepare = (workingDirectory: string, sessionId: string) => {
        const requireWidgetCapture = async () => {
          if (Option.isNone(widgetCapture))
            throw new RenderedWidgetCaptureError({
              kind: "infrastructure",
              message: "Rendered widget capture is unavailable in this host",
            });
          if (widgetCapture.value.preflight)
            await runAdapter(widgetCapture.value.preflight(sessionId));
        };
        const host = new ProjectSessionIntegrationHost({
          workspacePath: workingDirectory,
          agentDir: options.agentDirectory,
          sessionDir: options.sessionDirectory,
          widgetSessionDir: options.widgetSessionDirectory,
          emit: clientEvents.broadcast,
          execute: (effect, signal) => runAdapter(effect, signal ? { signal } : undefined),
          requestUi: (request) => runAdapter(rendererRequests.requestUi(sessionId, request)),
          requestInterview: (record, signal) =>
            runAdapter(rendererRequests.requestInterview(sessionId, record, signal)),
          requestApplicationControl: (invocation, signal, turnIds) =>
            runAdapter(
              rendererRequests.requestProjectControl(sessionId, invocation, signal, turnIds),
            ),

          compileWidget: (language, source, capability) =>
            compileInlineWidget(language, source, capability, {
              packageDirectory: widgetPackages.directory,
            }),
          retainWidgetBrowser: (compiled) => runAdapter(browserOutputs.retain(compiled)),
          templateFiles: {
            list: () => runAdapter(widgetTemplates.list()),
            read: (name) => runAdapter(widgetTemplates.read(name)),
            save: (draft, expectedVersion) =>
              runAdapter(templatesChange(widgetTemplates.save(draft, expectedVersion))),
            restore: (name, version) =>
              runAdapter(templatesChange(widgetTemplates.restore(name, version))),
            remove: (name) => runAdapter(templatesChange(widgetTemplates.remove(name))),
          },
          openWidgetBrowser: (browser) => runAdapter(browserOutputs.open(browser)),
          runReviewedWidget: generateReviewedWidget,
          captureWidget: (targetSessionId, widget, signal, initialState, viewport) =>
            runAdapter(
              Option.isSome(widgetCapture)
                ? widgetCapture.value.capture(
                    targetSessionId,
                    widget,
                    signal,
                    initialState,
                    viewport,
                  )
                : Effect.fail(
                    new RenderedWidgetCaptureError({
                      kind: "infrastructure",
                      message: "Rendered widget capture is unavailable in this host",
                    }),
                  ),
              { signal },
            ),
          requireWidgetCapture,
          requireVisionModel: async (model) => {
            await requireWidgetCapture();
            if (!model)
              throw new Error(
                "widgets.present requires the active session to use a configured vision-capable model",
              );
            const catalog = await runAdapter(models.list());
            const selected = catalog.find(
              (candidate) => candidate.provider === model.provider && candidate.id === model.id,
            );
            if (!selected || !selected.authenticated || !selected.available)
              throw new Error(
                `widgets.present could not resolve the configured model ${model.provider}/${model.id}`,
              );
            if (!selected.input.includes("image"))
              throw new Error(
                `widgets.present requires image input, but ${model.provider}/${model.id} is text-only`,
              );
          },
          importWorkspaceFile: (input) => runAdapter(importWorkspaceFile(input)),
          artifactRepository: {
            readState: (targetSessionId, lineageId) =>
              provideArtifactServices(
                Effect.gen(function* () {
                  return yield* artifactState.read({
                    sessionId: targetSessionId,
                    lineageId: yield* Schema.decodeUnknownEffect(ArtifactLineageId)(lineageId),
                  });
                }),
              ),
            replaceState: (targetSessionId, input) =>
              provideArtifactServices(
                artifactState
                  .replaceWithReceipt({ ...input, sessionId: targetSessionId })
                  .pipe(Effect.provideService(ClientEvents, clientEvents)),
              ),
            updateState: (targetSessionId, input) =>
              provideArtifactServices(
                artifactState
                  .updateWithReceipt({ ...input, sessionId: targetSessionId })
                  .pipe(Effect.provideService(ClientEvents, clientEvents)),
              ),
            readGuide: (targetSessionId, lineageId) =>
              provideArtifactServices(
                artifactState.readGuide({ sessionId: targetSessionId, lineageId }),
              ),
            upsert: Effect.fn("ProjectSessionRuntimeHost.artifacts.upsert")(
              function* (workingDirectory, artifact, stagedState, inPlace) {
                const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(artifact.id);
                const revision =
                  artifact.revision === 1
                    ? yield* provideArtifactServices(
                        artifactWorkflows.create({
                          sessionId: artifact.sessionId,
                          lineageId,
                          snapshot: artifact,
                          workingDirectory,
                          stagedState,
                        }),
                      )
                    : yield* provideArtifactServices(
                        artifactWorkflows.publish({
                          sessionId: artifact.sessionId,
                          lineageId,
                          expectedLatestRevision: artifact.revision - 1,
                          snapshot: artifact,
                          workingDirectory,
                          stagedState,
                          inPlace,
                        }),
                      );
                if (stagedState)
                  clientEvents.broadcast({ type: "artifact-state-invalidated", lineageId });
                return artifactRevisionToRecord(revision);
              },
            ),
            get: Effect.fn("ProjectSessionRuntimeHost.artifacts.get")(
              function* (_workingDirectory, sessionId, artifactId) {
                const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(artifactId);
                const linked = yield* provideArtifactServices(
                  artifactWorkflows.listEffectiveSessionArtifacts(sessionId),
                );
                const revision = linked.find(
                  (candidate) => candidate.revision.lineageId === lineageId,
                )?.revision;
                return revision ? artifactRevisionToRecord(revision) : undefined;
              },
            ),
            listSession: (_workingDirectory, sessionId) =>
              provideArtifactServices(
                artifactWorkflows.listEffectiveSessionArtifacts(sessionId),
              ).pipe(
                Effect.map((items) =>
                  items.map(({ revision }) => artifactRevisionToRecord(revision)),
                ),
              ),
            linkSession: Effect.fn("ProjectSessionRuntimeHost.artifacts.linkSession")(
              function* (record, sessionId) {
                const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(
                  record.artifact.id,
                );
                yield* provideArtifactServices(artifactWorkflows.linkSession(lineageId, sessionId));
              },
            ),
            resolve: resolveForSession,
            read: (targetSessionId, reference) =>
              provideArtifactServices(agentArtifactAccess.read(targetSessionId, reference)),
            hasAnyLinked: (targetSessionId) =>
              provideArtifactServices(
                artifactWorkflows.hasEffectiveSessionArtifacts(targetSessionId),
              ),
            listMetadata: listMetadataForSession,
            history: Effect.fn("ProjectSessionRuntimeHost.artifacts.history")(
              function* (targetSessionId, reference) {
                const parsed = parseArtifactRef(
                  yield* Schema.decodeUnknownEffect(ArtifactStableRef)(reference),
                );
                const revisions = yield* provideArtifactServices(
                  artifactWorkflows.historyForSession(targetSessionId, parsed.lineageId),
                );
                const effective = yield* provideArtifactServices(
                  artifactWorkflows.resolveEffectiveReference(
                    targetSessionId,
                    yield* Schema.decodeUnknownEffect(ArtifactStableRef)(
                      `cake://artifact/${parsed.lineageId}`,
                    ),
                  ),
                );
                const latest = revisions.at(-1)?.metadata.revision;
                if (latest === undefined) return [];
                return yield* Effect.forEach(revisions.slice(-100), (revision) =>
                  artifactProjection.materialize({
                    sessionId: targetSessionId,
                    revision,
                    latestRevision: latest,
                    linkMode: effective.link.selection.mode,
                  }),
                );
              },
            ),
            restore: Effect.fn("ProjectSessionRuntimeHost.artifacts.restore")(
              function* (workingDirectory, targetSessionId, input) {
                const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(
                  input.lineageId,
                );
                const sourceRevision = yield* Schema.decodeUnknownEffect(ArtifactRevisionNumber)(
                  input.sourceRevision,
                );
                const revision = yield* provideArtifactServices(
                  artifactWorkflows.restore({
                    sessionId: targetSessionId,
                    lineageId,
                    sourceRevision,
                    expectedLatestRevision: input.expectedRevision,
                    workingDirectory,
                  }),
                );
                return yield* resolveForSession(
                  targetSessionId,
                  `cake://artifact/${lineageId}@r${revision.metadata.revision}`,
                );
              },
            ),
            link: Effect.fn("ProjectSessionRuntimeHost.artifacts.link")(
              function* (targetSessionId, reference) {
                return yield* provideArtifactServices(
                  agentArtifactAccess
                    .link(targetSessionId, reference)
                    .pipe(
                      Effect.provideService(ArtifactProjection, artifactProjection),
                      Effect.provideService(ClientEvents, clientEvents),
                    ),
                );
              },
            ),
            unlink: Effect.fn("ProjectSessionRuntimeHost.artifacts.unlink")(
              function* (targetSessionId, lineageIdInput) {
                const lineageId =
                  yield* Schema.decodeUnknownEffect(ArtifactLineageId)(lineageIdInput);
                yield* provideArtifactServices(
                  artifactWorkflows.unlinkEffectiveSessionArtifact(targetSessionId, lineageId),
                );
                clientEvents.broadcast({ type: "artifact-catalog-invalidated", lineageId });
                yield* artifactProjection.cleanupLineage(targetSessionId, lineageId);
              },
            ),
          },
          reviewRepository: {
            reviewContextPath: reviews.reviewContextPath,
          },
        });
        return { sessionId, workingDirectory, host } satisfies SessionIntegration;
      };
      yield* Effect.addFinalizer(() =>
        Effect.forEach([...sessions.values()], release, { discard: true }),
      );

      return ProjectSessionRuntimeHost.of({
        stopWorkingDirectory: Effect.fn("ProjectSessionRuntimeHost.stopWorkingDirectory")(
          (workingDirectory) => releaseWorkingDirectory(workingDirectory),
        ),
        prepare: Effect.fn("ProjectSessionRuntimeHost.prepare")((workingDirectory, sessionId) =>
          Effect.try({
            try: () => {
              const candidate = prepare(workingDirectory, sessionId);
              const integrations = {
                ...candidate.host.runtimeIntegrations(sessionId),
                messageBoardControl: {
                  deliveryExclusions: () => runAdapter(messageBoards.deliveryExclusions(sessionId)),
                  append: (input) =>
                    runAdapter(
                      messageBoards.append(sessionId, input).pipe(
                        Effect.tap((result) =>
                          Effect.sync(() =>
                            clientEvents.broadcast({
                              type: "artifact-catalog-invalidated",
                              lineageId: result.boardId,
                            }),
                          ),
                        ),
                      ),
                    ),
                  readNew: (input, notificationOnly, excludeEntries) =>
                    runAdapter(
                      Effect.gen(function* () {
                        const family = yield* families.familyForMember(sessionId);
                        if (!family) return undefined;
                        // Existing families acquire their board without changing membership.
                        yield* families.withMemberLock(
                          sessionId,
                          messageBoards.ensureBoard(family),
                        );
                        return yield* messageBoards.readNew(
                          sessionId,
                          input,
                          notificationOnly,
                          excludeEntries,
                        );
                      }),
                    ),
                  current: (input) => runAdapter(messageBoards.current(sessionId, input)),
                  read: (sequences) => runAdapter(messageBoards.read(sessionId, sequences)),
                  entryReceipts: (sequence) =>
                    runAdapter(messageBoards.entryReceipts(sessionId, sequence)),
                  sessionReceipts: (target, input) =>
                    runAdapter(messageBoards.sessionReceipts(sessionId, target, input)),
                  recordIntake: (boardId, sequences, kind) =>
                    runAdapter(messageBoards.recordIntake(sessionId, boardId, sequences, kind)),
                },
              } satisfies ProjectSessionRuntimeIntegrations;
              return {
                integrations,
                initialize: Effect.try({
                  try: () => {
                    const current = sessions.get(sessionId);
                    if (current && current.workingDirectory !== workingDirectory)
                      throw new Error(`Session ID collision detected: ${sessionId}`);
                  },
                  catch: (cause) => runtimeError("initialize", cause),
                }).pipe(
                  Effect.andThen(
                    rendererRequests.registerProjectSession(sessionId, workingDirectory),
                  ),
                  Effect.andThen(
                    Effect.sync(() => {
                      sessions.set(sessionId, candidate);
                    }),
                  ),
                  Effect.mapError((cause) => runtimeError("initialize", cause)),
                ),
                release: release(candidate),
              };
            },
            catch: (cause) => runtimeError("prepare", cause),
          }),
        ),
      });
    }),
  );
