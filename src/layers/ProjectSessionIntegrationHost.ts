import type {
  ArtifactNotFound,
  ArtifactNotLinked,
} from "../contracts/artifacts/artifact-workflow-errors";
import type {
  ArtifactStateError,
  ArtifactStateConflict,
} from "../contracts/artifacts/artifact-state";
import type { ArtifactProjectionError } from "../contracts/artifacts/artifact-projection-data";
import type { Schema } from "effect";
import type {
  ArtifactStorageError,
  ArtifactPublicationConflict,
} from "../contracts/storage/artifact-storage-errors";
import type { ArtifactError } from "../contracts/artifacts/artifact-data";
import type { SessionFamilyStorageError } from "../contracts/storage/session-family-storage-errors";
import type { WidgetGenerationReviewError } from "../domain/widgets/widgetGenerationReview";
import type { WidgetCaptureViewport } from "../contracts/widgets/widget-capture-viewport";
import type { InterviewRecord } from "../contracts/interviews/interview";
import { resolve } from "node:path";
import { Effect } from "effect";
import type { SourceLocation } from "../contracts/editor/source-location";
import type { UtilityModel } from "../contracts/conversations/session-contract";
import type { CakeModelPresetCatalog } from "../contracts/model-presets/cake-model-selection";
import type { WorktreeLandingCoordinator } from "../contracts/worktrees/worktree-contract";
import type { JsonValue } from "../contracts/serialization/json-contract";
import type { WidgetCandidate } from "../contracts/widgets/widget-candidate";
import type { WidgetTemplateLibrary } from "../contracts/widgets/widget-template-library";
import type { AgentWidgetGuide } from "../contracts/widgets/widget-guide";
import type { WidgetBrowserOutput } from "../contracts/widgets/widget-browser-output";
import type { CompiledInlineWidgetDocument } from "../services/widgets/inline-widget-service";
import type { ProjectSessionControlInvocation } from "../contracts/project-sessions/project-session-data";
import type { VscodeActionResult } from "../contracts/vscode/vscode-action-result";
import {
  parseArtifactInput,
  type ArtifactRecord,
  type CakeArtifactV1,
} from "../contracts/artifacts/artifact-contract";
import type { CakeEvent } from "../contracts/application/cake-rpc-contract";
import { compileInlineWidget } from "../services/widgets/inline-widget-service";
import { assembleWidgetSource, widgetFilesFromSource } from "../services/widgets/widget-files";
import { staticHtmlPreview } from "../services/widgets/static-html-preview";
import { openWidgetBuilderTurns } from "../services/widgets/widget-builder-turns";
import type {
  ChosenModelHtml,
  ChosenModelHtmlRequest,
  ChosenModelWidget,
  ChosenModelWidgetRequest,
} from "../contracts/widgets/widget-builder";
import {
  publishInlineWidget,
  revokeInlineWidget,
} from "../services/widgets/inline-widget-document-registry";
import {
  runInlineWidgetGeneration,
  runInlineWidgetRepair,
  runInlineWidgetVisualReview,
} from "../services/pi/runtime/sidecar-runtime";
import {
  type AuthoredWidgetRender,
  type AuthoredWidgetRequest,
  type InlineWidgetRevisionRequest,
  type InlineWidgetGenerationRequest,
} from "../contracts/widgets/widget-generation";
import type {
  InlineWidgetGenerationRequest as WidgetReviewInput,
  InlineWidgetGenerationResult,
  WidgetGenerationReviewDependencies,
} from "../domain/widgets/widgetGenerationReview";
import { widgetHostError } from "../domain/widgets/widgetHostError";
import { RenderedWidgetCaptureError } from "../contracts/widgets/rendered-widget-capture-errors";
import type { CakeSessionRuntimeOptions } from "../services/pi/runtime/cake-session-runtime";
import type { RuntimeUiRequest } from "../services/pi/runtime/runtime-ui-request";
import type { ImportWorkspaceFileInput } from "../services/artifacts/importWorkspaceFile";
import type { ArtifactProjectionMetadata } from "../contracts/artifacts/artifact-projection-data";
import type {
  CakeArtifactOperationOptions,
  ResolvedAgentArtifact,
} from "../contracts/artifacts/artifact-agent-control";

import type {
  ArtifactState,
  ArtifactStateReceipt,
  ArtifactStateReplacement,
  ArtifactStateUpdate,
  ArtifactStagedState,
} from "../contracts/artifacts/artifact-state";

type ArtifactRepositoryError =
  | ArtifactNotFound
  | ArtifactNotLinked
  | ArtifactStateError
  | ArtifactProjectionError
  | Schema.SchemaError
  | ArtifactStorageError
  | ArtifactPublicationConflict
  | ArtifactStateConflict
  | ArtifactError
  | SessionFamilyStorageError;
interface ArtifactRepositoryPort {
  readonly readState: (
    sessionId: string,
    lineageId: string,
  ) => Effect.Effect<ArtifactState, ArtifactRepositoryError>;
  readonly replaceState: (
    sessionId: string,
    input: ArtifactStateReplacement,
  ) => Effect.Effect<ArtifactStateReceipt, ArtifactRepositoryError>;
  readonly updateState: (
    sessionId: string,
    input: ArtifactStateUpdate,
  ) => Effect.Effect<ArtifactStateReceipt, ArtifactRepositoryError>;
  readonly readGuide: (
    sessionId: string,
    lineageId: string,
  ) => Effect.Effect<AgentWidgetGuide | undefined, ArtifactRepositoryError>;
  readonly upsert: (
    workingDirectory: string,
    artifact: CakeArtifactV1,
    stagedState?: ArtifactStagedState,
    inPlace?: boolean,
  ) => Effect.Effect<ArtifactRecord, ArtifactRepositoryError>;
  readonly get: (
    workingDirectory: string,
    sessionId: string,
    artifactId: string,
  ) => Effect.Effect<ArtifactRecord | undefined, ArtifactRepositoryError>;
  readonly listSession: (
    workingDirectory: string,
    sessionId: string,
  ) => Effect.Effect<ReadonlyArray<ArtifactRecord>, ArtifactRepositoryError>;
  readonly linkSession: (
    record: ArtifactRecord,
    sessionId: string,
  ) => Effect.Effect<void, ArtifactRepositoryError>;
  readonly read: (
    sessionId: string,
    reference: string,
  ) => Effect.Effect<ArtifactRecord, ArtifactRepositoryError>;
  readonly resolve: (
    sessionId: string,
    reference: string,
  ) => Effect.Effect<ResolvedAgentArtifact, ArtifactRepositoryError>;
  readonly hasAnyLinked: (sessionId: string) => Effect.Effect<boolean, ArtifactRepositoryError>;
  readonly listMetadata: (
    sessionId: string,
  ) => Effect.Effect<ReadonlyArray<ArtifactProjectionMetadata>, ArtifactRepositoryError>;
  readonly history: (
    sessionId: string,
    reference: string,
  ) => Effect.Effect<ReadonlyArray<ArtifactProjectionMetadata>, ArtifactRepositoryError>;
  readonly restore: (
    workingDirectory: string,
    sessionId: string,
    input: {
      readonly lineageId: string;
      readonly sourceRevision: number;
      readonly expectedRevision: number;
    },
  ) => Effect.Effect<ResolvedAgentArtifact, ArtifactRepositoryError>;
  readonly link: (
    sessionId: string,
    reference: string,
  ) => Effect.Effect<ArtifactProjectionMetadata, ArtifactRepositoryError>;
  readonly unlink: (
    sessionId: string,
    lineageId: string,
  ) => Effect.Effect<void, ArtifactRepositoryError>;
}
interface ReviewRepositoryPort {
  readonly reviewContextPath?: (workingDirectory: string, sessionId: string) => string;
}

import type { ProjectSessionRuntimeIntegrations } from "../services/pi/ProjectSessionRuntimeHost";

/**
 * Cake-owned artifact, UI-request, review, and inline-widget integrations for
 * Pi Session runtimes. Pi runtime lifecycle belongs exclusively to CakeSessionRuntimes.
 */
export interface ProjectSessionIntegrationHostOptions {
  readonly workspacePath: string;
  readonly agentDir: string;
  readonly sessionDir: string;
  readonly widgetSessionDir?: string;
  readonly emit: (event: CakeEvent) => void;
  readonly requestUi: (request: RuntimeUiRequest) => Promise<string | undefined>;
  readonly requestInterview: (
    record: InterviewRecord,
    signal: AbortSignal,
  ) => Promise<JsonValue | undefined>;
  readonly requestApplicationControl: (
    invocation: ProjectSessionControlInvocation,
    signal: AbortSignal,
    turnIds?: readonly string[],
  ) => Promise<JsonValue>;
  readonly runWidgetGeneration?: typeof runInlineWidgetGeneration;
  readonly runWidgetRepair?: typeof runInlineWidgetRepair;
  readonly runWidgetVisualReview?: typeof runInlineWidgetVisualReview;
  readonly compileWidget?: typeof compileInlineWidget;
  readonly retainWidgetBrowser?: (
    compiled: CompiledInlineWidgetDocument,
  ) => Promise<WidgetBrowserOutput>;
  /** The files of Cake's own templates. This host compiles them. */
  readonly templateFiles?: Omit<WidgetTemplateLibrary, "load">;
  readonly openWidgetBrowser?: (
    browser: WidgetBrowserOutput,
  ) => Promise<CompiledInlineWidgetDocument>;
  readonly runReviewedWidget: (
    input: WidgetReviewInput,
    dependencies: WidgetGenerationReviewDependencies,
  ) => Effect.Effect<InlineWidgetGenerationResult, WidgetGenerationReviewError>;
  /** Final Pi callback adapter. This is the only place this host executes Effects. */
  readonly execute: <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal) => Promise<A>;
  readonly captureWidget?: (
    sessionId: string,
    widget: { readonly token: string; readonly url: string },
    signal: AbortSignal,
    initialState?: JsonValue,
    viewport?: WidgetCaptureViewport,
  ) => Promise<{ readonly pngBase64: string; readonly diagnostics: ReadonlyArray<string> }>;
  readonly requireVisionModel?: (
    model: { provider: string; id: string } | undefined,
  ) => Promise<void>;
  /** Fails before any work when this host cannot render widgets. */
  readonly requireWidgetCapture?: () => Promise<void>;
  readonly artifactRepository?: ArtifactRepositoryPort;
  readonly importWorkspaceFile?: (input: ImportWorkspaceFileInput) => Promise<CakeArtifactV1>;
  readonly reviewRepository?: ReviewRepositoryPort;
  readonly enterEditor?: (signal: AbortSignal) => Promise<void>;
  readonly openInEditor?: (
    location: SourceLocation,
    signal: AbortSignal,
  ) => Promise<VscodeActionResult<SourceLocation>>;
  readonly runEditorScript?: (
    source: string,
    input: JsonValue,
    signal: AbortSignal,
  ) => Promise<VscodeActionResult<JsonValue>>;
  readonly utilityModel?: () => UtilityModel | undefined;
  readonly generateSessionTitle?: NonNullable<CakeSessionRuntimeOptions["generateSessionTitle"]>;
  readonly modelPresets?: () => CakeModelPresetCatalog;
  readonly worktreeLanding?: WorktreeLandingCoordinator;
  readonly fastMode?: (sessionId: string) => boolean;
  readonly setFastMode?: (sessionId: string, enabled: boolean) => Promise<void>;
  readonly sessionResolved?: (sessionId: string) => boolean;
  readonly setSessionResolved?: (sessionId: string, resolved: boolean) => Promise<void>;
  readonly sessionTitleChanged?: (sessionId: string, title: string) => Promise<void>;
}

const noVisionModel = "Rendered widget review requires a configured vision-capable model";

/** Who writes and checks the widget, and what differs for static HTML. */
interface WidgetTurns {
  readonly requireModel: () => Promise<void>;
  readonly generate: () => Promise<object>;
  readonly repair: (diagnostic: string) => Promise<object>;
  readonly review: (
    diagnostic: string,
    pngBase64: string,
  ) => Promise<{ readonly accepted: boolean; readonly changed: boolean }>;
  readonly compile?: () => Promise<{ source: string; compiled: CompiledInlineWidgetDocument }>;
  readonly retain?: (compiled: CompiledInlineWidgetDocument) => Promise<WidgetBrowserOutput>;
  readonly viewport?: WidgetCaptureViewport;
}

export class ProjectSessionIntegrationHost {
  readonly workspacePath: string;
  private readonly agentDir: string;
  private readonly widgetSessionDir: string;
  private readonly widgetSessionRoots: ReadonlyArray<string>;
  private readonly emitEvent: (event: CakeEvent) => void;
  private readonly requestUiFromRenderer: ProjectSessionIntegrationHostOptions["requestUi"];
  private readonly requestInterviewFromRenderer: ProjectSessionIntegrationHostOptions["requestInterview"];
  private readonly requestApplicationControlFromRenderer: ProjectSessionIntegrationHostOptions["requestApplicationControl"];
  private readonly runWidgetGeneration: typeof runInlineWidgetGeneration;
  private readonly runWidgetRepair: typeof runInlineWidgetRepair;
  private readonly runWidgetVisualReview: typeof runInlineWidgetVisualReview;
  private readonly compileWidget: typeof compileInlineWidget;
  private readonly retainWidgetBrowser: NonNullable<
    ProjectSessionIntegrationHostOptions["retainWidgetBrowser"]
  >;
  private readonly templateFiles: ProjectSessionIntegrationHostOptions["templateFiles"];
  private readonly openWidgetBrowser: NonNullable<
    ProjectSessionIntegrationHostOptions["openWidgetBrowser"]
  >;
  private readonly runReviewedWidget: ProjectSessionIntegrationHostOptions["runReviewedWidget"];
  private readonly execute: ProjectSessionIntegrationHostOptions["execute"];
  private readonly captureWidget: NonNullable<
    ProjectSessionIntegrationHostOptions["captureWidget"]
  >;
  private readonly requireVisionModel: NonNullable<
    ProjectSessionIntegrationHostOptions["requireVisionModel"]
  >;
  private readonly requireWidgetCapture: () => Promise<void>;
  private readonly artifactRepository: ArtifactRepositoryPort;
  private readonly importWorkspaceFile: NonNullable<
    ProjectSessionIntegrationHostOptions["importWorkspaceFile"]
  >;
  private readonly reviewRepository: ReviewRepositoryPort;
  private disposed = false;

  constructor(options: ProjectSessionIntegrationHostOptions) {
    this.workspacePath = options.workspacePath;
    this.agentDir = options.agentDir;
    this.widgetSessionDir =
      options.widgetSessionDir ?? resolve(options.sessionDir, "..", "widget-sessions");
    this.widgetSessionRoots = [options.sessionDir, this.widgetSessionDir];
    this.emitEvent = options.emit;
    this.requestUiFromRenderer = options.requestUi;
    this.requestInterviewFromRenderer = options.requestInterview;
    this.requestApplicationControlFromRenderer = options.requestApplicationControl;
    this.runWidgetGeneration = options.runWidgetGeneration ?? runInlineWidgetGeneration;
    this.runWidgetRepair = options.runWidgetRepair ?? runInlineWidgetRepair;
    this.runWidgetVisualReview = options.runWidgetVisualReview ?? runInlineWidgetVisualReview;
    this.compileWidget = options.compileWidget ?? compileInlineWidget;
    this.retainWidgetBrowser =
      options.retainWidgetBrowser ??
      (async () => {
        throw new Error("Durable widget browser output retention is unavailable");
      });
    this.templateFiles = options.templateFiles;
    this.openWidgetBrowser =
      options.openWidgetBrowser ??
      (async () => {
        throw new Error("Retained widget browser output access is unavailable");
      });
    this.runReviewedWidget = options.runReviewedWidget;
    this.execute = options.execute;
    this.captureWidget =
      options.captureWidget ??
      (async () => {
        throw new Error(
          "Rendered widget review is unavailable because no Cake renderer capture service is configured",
        );
      });
    this.requireVisionModel =
      options.requireVisionModel ??
      (async (model) => {
        if (!model) throw new Error(noVisionModel);
      });
    this.requireWidgetCapture = options.requireWidgetCapture ?? (async () => undefined);
    this.importWorkspaceFile =
      options.importWorkspaceFile ??
      (async () => {
        throw new Error("Workspace file artifact import is unavailable");
      });
    this.artifactRepository = options.artifactRepository ?? {
      readState: () => Effect.die(new Error("Artifact state is unavailable")),
      replaceState: () => Effect.die(new Error("Artifact state is unavailable")),
      updateState: () => Effect.die(new Error("Artifact state is unavailable")),
      readGuide: () => Effect.succeed(undefined),
      upsert: (workingDirectory, artifact) =>
        Effect.sync(() => {
          const now = new Date().toISOString();
          return {
            artifact: parseArtifactInput(artifact),
            workspacePath: workingDirectory,
            digest: "0".repeat(64),
            createdAt: now,
            updatedAt: now,
          };
        }),
      get: () => Effect.succeed(undefined),
      listSession: () => Effect.succeed([]),
      linkSession: () => Effect.void,
      resolve: () => Effect.die(new Error("Artifact resolution is unavailable")),
      read: () => Effect.die(new Error("Artifact resolution is unavailable")),
      hasAnyLinked: () => Effect.succeed(false),
      listMetadata: () => Effect.succeed([]),
      history: () => Effect.die(new Error("Artifact history is unavailable")),
      restore: () => Effect.die(new Error("Artifact restore is unavailable")),
      link: () => Effect.die(new Error("Artifact linking is unavailable")),
      unlink: () => Effect.die(new Error("Artifact unlinking is unavailable")),
    };
    this.reviewRepository = options.reviewRepository ?? {};
  }

  [Symbol.dispose]() {
    this.disposed = true;
  }

  runtimeIntegrations(sessionId: string): ProjectSessionRuntimeIntegrations {
    const reviewContextPath = this.reviewRepository.reviewContextPath;
    const { templateFiles } = this;
    return {
      requestUi: (request) => this.requestUiFromRenderer(request),
      requestApplicationControl: (invocation, signal, turnIds) =>
        this.requestApplicationControlFromRenderer(invocation, signal, turnIds),
      emitExtensionUiIntent: (intent) =>
        this.emit({ type: "extension-ui-intent", sessionId, intent }),
      persistArtifact: (artifact, stagedState, inPlace) =>
        this.execute(this.persistArtifact(artifact, sessionId, stagedState, inPlace)),
      compileArtifactBrowser: async (language, source) =>
        this.retainWidgetBrowser(await this.compileWidget(language, source, "artifact")),
      requestInterview: (record, signal) => this.requestInterviewFromRenderer(record, signal),
      generateInlineWidget: (input) => this.execute(this.generateInlineWidget(input), input.signal),
      reviseInlineWidget: (input) => this.execute(this.reviseInlineWidget(input), input.signal),
      renderAuthoredWidget: (input) => this.renderAuthoredWidget(input),
      buildChosenModelWidget: (input) => this.buildChosenModelWidget(input),
      buildChosenModelHtml: (input) => this.buildChosenModelHtml(input),
      captureWidgetInstance: (input) => this.captureWidgetInstance(input),
      ...(templateFiles
        ? {
            templateLibrary: {
              ...templateFiles,
              load: async (name) => {
                const template = await templateFiles.read(name);
                if (!template) return undefined;
                const { language, source, guide, commands } = template;
                const compiled = await this.compileWidget(language, source, "artifact");
                return {
                  language,
                  source,
                  browser: await this.retainWidgetBrowser(compiled),
                  library: true,
                  ...(guide === undefined ? null : { guide }),
                  ...(commands === undefined ? null : { commands }),
                };
              },
            },
          }
        : null),
      readArtifactState: (lineageId) =>
        this.execute(this.artifactRepository.readState(sessionId, lineageId)),
      replaceArtifactState: (input) =>
        this.execute(this.artifactRepository.replaceState(sessionId, input)),
      updateArtifactState: (input) =>
        this.execute(this.artifactRepository.updateState(sessionId, input)),
      readWidgetGuide: (lineageId) =>
        this.execute(this.artifactRepository.readGuide(sessionId, lineageId)),
      readArtifact: (reference) => this.execute(this.artifactRepository.read(sessionId, reference)),
      resolveArtifact: (reference) =>
        this.execute(this.artifactRepository.resolve(sessionId, reference)),
      hasLinkedArtifacts: () => this.execute(this.artifactRepository.hasAnyLinked(sessionId)),
      listArtifactMetadata: () => this.execute(this.artifactRepository.listMetadata(sessionId)),
      historyArtifact: (reference) =>
        this.execute(this.artifactRepository.history(sessionId, reference)),
      restoreArtifact: (input) =>
        this.execute(this.artifactRepository.restore(this.workspacePath, sessionId, input)),
      linkArtifact: (reference) => this.execute(this.artifactRepository.link(sessionId, reference)),
      unlinkArtifact: (lineageId) =>
        this.execute(this.artifactRepository.unlink(sessionId, lineageId)),
      importArtifactFile: (input) =>
        this.importWorkspaceFile({
          ...input,
          workingDirectory: this.workspacePath,
          sessionId,
        }),
      reviewContextPath: reviewContextPath
        ? (activeSessionId) => reviewContextPath(this.workspacePath, activeSessionId)
        : undefined,
    };
  }

  private emit(event: CakeEvent) {
    if (!this.disposed) this.emitEvent(event);
  }

  private persistArtifact(
    artifact: CakeArtifactV1,
    activeSessionId: string,
    stagedState?: ArtifactStagedState,
    inPlace?: boolean,
  ) {
    const repository = this.artifactRepository;
    const workingDirectory = this.workspacePath;
    const emit = (event: CakeEvent) => this.emit(event);
    return Effect.gen(function* () {
      const record = yield* repository.upsert(workingDirectory, artifact, stagedState, inPlace);
      if (activeSessionId !== artifact.sessionId)
        yield* repository.linkSession(record, activeSessionId);
      emit({ type: "artifact-updated", record });
      return record;
    });
  }

  private async captureWidgetInstance(
    input: Parameters<NonNullable<CakeArtifactOperationOptions["captureWidgetInstance"]>>[0],
  ) {
    input.signal.throwIfAborted();
    return (await this.renderCompiled(await this.openWidgetBrowser(input.browser), input)).preview;
  }

  /** The compile and sandboxed render checks of a specialist-built widget, without a model. */
  private async renderAuthoredWidget(input: AuthoredWidgetRequest): Promise<AuthoredWidgetRender> {
    await this.requireWidgetCapture();
    input.signal.throwIfAborted();
    const source = assembleWidgetSource(input.files, input.language);
    const compiled = await this.compileWidget(input.language, source, "artifact");
    return {
      source,
      ...(await this.renderCompiled(compiled, input)),
      retain: () => this.retainWidgetBrowser(compiled),
    };
  }

  private async renderCompiled(
    compiled: CompiledInlineWidgetDocument,
    {
      sessionId,
      signal,
      initialState,
      viewport,
    }: {
      sessionId: string;
      signal: AbortSignal;
      initialState?: JsonValue;
      viewport?: WidgetCaptureViewport;
    },
  ) {
    signal.throwIfAborted();
    const widget = publishInlineWidget(compiled);
    try {
      const { pngBase64, diagnostics } = await this.captureWidget(
        sessionId,
        widget,
        signal,
        initialState,
        viewport,
      );
      signal.throwIfAborted();
      return { preview: { mimeType: "image/png" as const, data: pngBase64 }, diagnostics };
    } finally {
      revokeInlineWidget(widget.token);
    }
  }

  private async buildChosenModelWidget(
    input: ChosenModelWidgetRequest,
  ): Promise<ChosenModelWidget> {
    const { language, brief, data, fallback, initialState, revision, signal, onProgress } = input;
    await this.requireWidgetCapture();
    signal.throwIfAborted();
    const candidate: WidgetCandidate = {
      files: revision ? widgetFilesFromSource(revision.source, language) : {},
      state: initialState ?? null,
    };
    const turns = await openWidgetBuilderTurns({
      open: input.open,
      target: { kind: "widget", language },
      candidate,
      signal,
      ...(onProgress ? { onProgress } : null),
    });
    const { source, preview, browser, state } = await this.execute(
      this.reviewWidget({ ...input, brief }, candidate, {
        requireModel: async () => undefined,
        generate: () =>
          revision
            ? turns.revise({
                brief,
                fallback,
                initialState: initialState ?? null,
                revisionInstructions: revision.instructions,
              })
            : turns.build({ brief, data, fallback, initialState: initialState ?? null }),
        repair: turns.repair,
        review: turns.review,
      }),
      signal,
    );
    return { source, preview, browser, ...(state === undefined ? null : { state }) };
  }

  private async buildChosenModelHtml(input: ChosenModelHtmlRequest): Promise<ChosenModelHtml> {
    const { title, brief, data, height, signal, onProgress } = input;
    await this.requireWidgetCapture();
    signal.throwIfAborted();
    const candidate: WidgetCandidate = { files: {}, state: null };
    const turns = await openWidgetBuilderTurns({
      open: input.open,
      target: { kind: "static-html", height },
      candidate,
      signal,
      ...(onProgress ? { onProgress } : null),
    });
    const { source, preview } = await this.execute(
      this.reviewWidget({ ...input, fallback: title }, candidate, {
        requireModel: async () => undefined,
        generate: () => turns.build({ title, brief, data }),
        repair: turns.repair,
        review: turns.review,
        compile: async () => {
          const html = candidate.files["widget/widget.html"];
          if (!html) throw new Error("Write the HTML to widget/widget.html");
          return { source: html, compiled: staticHtmlPreview(html) };
        },
        // Static HTML is stored as it is, so there is no compiled output to keep.
        retain: async () => ({ digest: "0".repeat(64) }),
        viewport: { width: 720, height: Math.max(240, height) },
      }),
      signal,
    );
    return { html: source, preview };
  }

  private generateInlineWidget(input: InlineWidgetGenerationRequest) {
    const context = JSON.stringify({
      brief: input.brief,
      data: input.data,
      initialState: input.initialState,
      fallback: input.fallback,
    });
    const candidate: WidgetCandidate = { files: {}, state: input.initialState ?? null };
    return this.reviewPiWidget(input, context, candidate, () =>
      this.runWidgetGeneration({
        cwd: this.workspacePath,
        agentDir: this.agentDir,
        sessionDir: this.widgetSessionDir,
        sessionRoots: this.widgetSessionRoots,
        conversation: input.parentConversation
          ? { type: "parent", origin: input.parentConversation }
          : { type: "new" },
        candidate,
        allowState: true,
        brief: input.brief,
        language: input.language,
        data: input.data,
        initialState: input.initialState,
        fallback: input.fallback,
        model: input.model,
        signal: input.signal,
        onProgress: input.onProgress,
      }),
    );
  }

  private reviseInlineWidget(input: InlineWidgetRevisionRequest) {
    const context = JSON.stringify({
      brief: input.brief,
      fallback: input.fallback,
      revisionInstructions: input.instructions,
      language: input.language,
      initialState: input.initialState ?? null,
    });
    const generationInput: WidgetReviewInput = {
      sessionId: input.sessionId,
      language: input.language,
      brief: input.brief,
      fallback: input.fallback,
      initialState: input.initialStateVersion === 0 ? undefined : input.initialState,
      model: input.model,
      signal: input.signal,
      onProgress: input.onProgress,
    };
    const candidate: WidgetCandidate = {
      files: widgetFilesFromSource(input.source, input.language),
      state: input.initialState ?? null,
    };
    return this.reviewPiWidget(generationInput, context, candidate, () =>
      this.runWidgetRepair({
        cwd: this.workspacePath,
        agentDir: this.agentDir,
        sessionDir: this.widgetSessionDir,
        sessionRoots: this.widgetSessionRoots,
        conversation: { type: "revision", sessionId: input.generationSessionId },
        language: input.language,
        capability: "artifact",
        candidate,
        allowState: true,
        context,
        diagnostic: `Requested durable revision: ${input.instructions}`,
        model: input.model,
        signal: input.signal,
        onProgress: input.onProgress,
      }),
    );
  }

  /** Pi's own builder, which continues the calling session's conversation. */
  private reviewPiWidget(
    input: WidgetReviewInput,
    context: string,
    candidate: WidgetCandidate,
    generate: () => ReturnType<typeof runInlineWidgetGeneration>,
  ) {
    let sessionId: string | undefined;
    const started = () => {
      if (!sessionId) throw new Error("Widget generation has not started");
      return sessionId;
    };
    const branch = () => ({
      cwd: this.workspacePath,
      agentDir: this.agentDir,
      sessionDir: this.widgetSessionDir,
      sessionRoots: this.widgetSessionRoots,
      conversation: { type: "continue" as const, sessionId: started() },
      candidate,
      allowState: true,
      model: input.model,
      signal: input.signal,
      onProgress: input.onProgress,
    });
    return this.reviewWidget(input, candidate, {
      requireModel: async () => {
        await this.requireVisionModel(input.model);
        if (!input.model) throw new Error(noVisionModel);
      },
      generate: async () => {
        const generated = await generate();
        sessionId = generated.sessionId;
        return generated;
      },
      repair: (diagnostic) =>
        this.runWidgetRepair({
          ...branch(),
          language: input.language ?? "react",
          capability: "artifact",
          context,
          diagnostic,
        }),
      review: async (diagnostic, pngBase64) => {
        const { model } = input;
        if (!model) throw new Error(noVisionModel);
        const reviewed = await this.runWidgetVisualReview({
          ...branch(),
          context: `${context}\n\nCurrent staged artifact state (authoritative for this preview):\n${JSON.stringify(candidate.state)}`,
          diagnostic,
          pngBase64,
          model,
        });
        return {
          accepted: !reviewed.changed && reviewed.response.trim() === "ACCEPT_CURRENT",
          changed: reviewed.changed,
        };
      },
    }).pipe(Effect.map((accepted) => ({ ...accepted, generationSessionId: started() })));
  }

  private reviewWidget(input: WidgetReviewInput, candidate: WidgetCandidate, turns: WidgetTurns) {
    const language = input.language ?? "react";
    const progress = (phase: "compiling" | "rendering") =>
      input.onProgress?.({
        phase,
        files: Object.keys(candidate.files).toSorted(),
        characters: Object.values(candidate.files).reduce((total, text) => total + text.length, 0),
      });
    const fromPromise = <A>(evaluate: (signal: AbortSignal) => Promise<A>) =>
      Effect.tryPromise({
        try: evaluate,
        // The review policy repairs a widget that failed to render, but not a broken host.
        catch: (cause) =>
          cause instanceof RenderedWidgetCaptureError ? cause : widgetHostError(cause),
      });
    const compile =
      turns.compile ??
      (async () => {
        const source = assembleWidgetSource(candidate.files, language);
        return { source, compiled: await this.compileWidget(language, source, "artifact") };
      });
    const retain = turns.retain ?? ((compiled) => this.retainWidgetBrowser(compiled));
    const originalState = JSON.stringify(candidate.state);
    return this.runReviewedWidget(input, {
      requireVisionModel: () => fromPromise(turns.requireModel),
      generate: () => fromPromise(turns.generate),
      compile: () =>
        fromPromise(() => {
          progress("compiling");
          return compile();
        }).pipe(
          Effect.map(({ source, compiled }) => {
            const widget = publishInlineWidget(compiled);
            return {
              source,
              widget,
              release: Effect.sync(() => revokeInlineWidget(widget.token)),
              retain: () => fromPromise(() => retain(compiled)),
            };
          }),
        ),
      repair: (diagnostic) => fromPromise(() => turns.repair(diagnostic)),
      capture: (widget) =>
        fromPromise((signal) => {
          progress("rendering");
          return this.captureWidget(
            input.sessionId,
            widget,
            signal,
            input.initialState === undefined && candidate.state === null
              ? undefined
              : candidate.state,
            turns.viewport,
          );
        }),
      review: (diagnostic, pngBase64) => fromPromise(() => turns.review(diagnostic, pngBase64)),
    }).pipe(
      Effect.map((accepted) => ({
        ...accepted,
        ...(originalState === JSON.stringify(candidate.state) ? null : { state: candidate.state }),
      })),
    );
  }
}
