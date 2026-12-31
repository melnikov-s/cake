import type { WidgetCaptureViewport } from "../widgets/widget-capture-viewport";
import type {
  AuthoredWidgetRender,
  AuthoredWidgetRequest,
  InlineWidgetGenerationRequest,
  InlineWidgetGenerationResult,
  InlineWidgetRevisionRequest,
} from "../widgets/widget-generation";

import type {
  ChosenModelHtml,
  ChosenModelHtmlRequest,
  ChosenModelWidget,
  ChosenModelWidgetRequest,
  WidgetBuildRequest,
  WidgetBuildResult,
} from "../widgets/widget-builder";
import type {
  CakeModelSelection,
  ExplicitCakeModelSelection,
} from "../model-presets/cake-model-selection";
import type { LoadWidgetTemplate } from "../widgets/widget-template";
import type { WidgetTemplateLibrary } from "../widgets/widget-template-library";
import type { WidgetBrowserOutput } from "../widgets/widget-browser-output";
import type { AgentWidgetGuide } from "../widgets/widget-guide";
import type { WidgetPreview } from "../widgets/widget-preview";
import type { JsonValue } from "../serialization/json-contract";

import type {
  ArtifactStagedState,
  ArtifactState,
  ArtifactStateReceipt,
  ArtifactStateReplacement,
  ArtifactStateUpdate,
} from "./artifact-state";
import type { ArtifactRecord, CakeArtifactV1 } from "./artifact-contract";
import type { ArtifactProjectionMetadata } from "./artifact-projection-data";

export interface ResolvedAgentArtifact {
  readonly record: ArtifactRecord;
  readonly metadata: ArtifactProjectionMetadata;
}

export interface CakeArtifactOperationOptions {
  readArtifactState?(lineageId: string): Promise<ArtifactState>;
  replaceArtifactState?(input: ArtifactStateReplacement): Promise<ArtifactStateReceipt>;
  updateArtifactState?(input: ArtifactStateUpdate): Promise<ArtifactStateReceipt>;
  /** Undefined without access to the widget, as for one without a guide. */
  readWidgetGuide?(lineageId: string): Promise<AgentWidgetGuide | undefined>;
  persistArtifact(
    artifact: CakeArtifactV1,
    stagedState?: ArtifactStagedState,
    /** Cards that show the previous revision move to this one. */
    inPlace?: boolean,
  ): Promise<ArtifactRecord>;
  generateInlineWidget?(
    input: InlineWidgetGenerationRequest,
  ): Promise<InlineWidgetGenerationResult>;
  reviseInlineWidget?(input: InlineWidgetRevisionRequest): Promise<InlineWidgetGenerationResult>;
  /** Compiles and renders source the calling agent wrote. Never runs a model. */
  renderAuthoredWidget?(input: AuthoredWidgetRequest): Promise<AuthoredWidgetRender>;
  /** Build with the session that the request opens, which is the model that the caller chose. */
  buildChosenModelWidget?(input: ChosenModelWidgetRequest): Promise<ChosenModelWidget>;
  buildChosenModelHtml?(input: ChosenModelHtmlRequest): Promise<ChosenModelHtml>;
  /** Absent where nobody would receive a build that outlasts its call. */
  chosenModel?:
    | {
        resolve(selection: CakeModelSelection): ExplicitCakeModelSelection;
        build<A>(
          request: WidgetBuildRequest<A>,
          call: { readonly signal: AbortSignal; readonly toolCallId: string },
        ): Promise<WidgetBuildResult<A>>;
      }
    | undefined;
  /** Rejects when the caller could not see a screenshot returned from this call. */
  requireImageResults?(toolCallId: string): Promise<void>;
  /** The templates of skills that this session can use. They come before Cake's own. */
  resolveWidgetTemplate?: LoadWidgetTemplate;
  /** The session's folder. A template inside it can be another version than in other folders. */
  cwd?: string;
  /** Cake's own templates. */
  templateLibrary?: WidgetTemplateLibrary;
  captureWidgetInstance?(input: {
    sessionId: string;
    browser: WidgetBrowserOutput;
    /** Absent when nothing was saved yet. */
    initialState?: JsonValue;
    /** Otherwise the size of the pictures that Cake keeps. */
    viewport?: WidgetCaptureViewport;
    signal: AbortSignal;
  }): Promise<WidgetPreview>;
  resolveArtifact?(reference: string): Promise<ResolvedAgentArtifact>;
  /** The same record without writing its files for the agent. */
  readArtifact?(reference: string): Promise<ArtifactRecord>;
  /** Permanent chats may establish an effective link when explicitly presenting a reference. */
  resolveArtifactForPresentation?(reference: string): Promise<ResolvedAgentArtifact>;
  hasLinkedArtifacts?(): Promise<boolean>;
  /** Pi's widget specialist gets the brief and data, but not the caller's conversation. */
  widgetsFromBriefOnly?: boolean;
  listArtifactMetadata?(): Promise<ReadonlyArray<ArtifactProjectionMetadata>>;
  historyArtifact?(reference: string): Promise<ReadonlyArray<ArtifactProjectionMetadata>>;
  restoreArtifact?(input: {
    lineageId: string;
    sourceRevision: number;
    expectedRevision: number;
  }): Promise<ResolvedAgentArtifact>;
  linkArtifact?(reference: string): Promise<ArtifactProjectionMetadata>;
  unlinkArtifact?(lineageId: string): Promise<void>;
  importArtifactFile?(input: ArtifactFileImportInput): Promise<CakeArtifactV1>;
}

interface ArtifactFileImportInput {
  path: string;
  id: string;
  revision: number;
  title?: string;
}
