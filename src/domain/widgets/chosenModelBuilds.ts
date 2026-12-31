import { Schema } from "effect";
import {
  cakeOperationImageResult,
  type CakeOperationExecutionContext,
  type CakeOperationResult,
} from "../../contracts/agent/cake-operation";
import type { CakeCardOrigin } from "../../contracts/agent/cake-operation-context";
import type { CakeArtifactOperationOptions } from "../../contracts/artifacts/artifact-agent-control";
import type { ArtifactRecord, CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import type { ArtifactState, ArtifactStagedState } from "../../contracts/artifacts/artifact-state";
import type { CakeModelSelection } from "../../contracts/model-presets/cake-model-selection";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type { InlineWidgetLanguage } from "../../contracts/widgets/inline-widget-contract";
import {
  WidgetBuilderModel,
  widgetBuilderLabel,
  type WidgetBuildRequest,
} from "../../contracts/widgets/widget-builder";
import type { WidgetPreview } from "../../contracts/widgets/widget-preview";
import { retainedWidgetPreviewEvidence } from "../../contracts/widgets/widget-view-evidence";
import { widgetProgressReporter } from "./widgetProgress";

type WidgetArtifact = Extract<CakeArtifactV1, { kind: "widget" }>;
const DEFAULT_HTML_HEIGHT = 240;

const shared =
  "The model writes it in a private session, checks its own screenshot and corrects it. You have no session to manage. If the integration is off, refuses the model or can’t work without its own tools, or the model can’t see images, nothing starts: report it, never substitute another.";
const late =
  'It usually returns the finished result. After 4 minutes it returns status "building" and a handleId instead, goes on, and appears here when done; a message then tells you. Don’t wait or start it again; subagents.abort stops it.';

/** Help for the three commands that can hand the work to another model. */
export const chosenModelGuidance = {
  widget: [
    'To have another model build it ("build this widget with X"), send {widget: {id, title, brief, data?, initialState?, fallback}, model} without source. model takes the same values as in sessions.create, from any integration. Only when the user names a model.',
    shared,
    "That model’s provider gets brief, data, initialState and fallback, and Cake’s widget rules. It doesn’t get this conversation, your instructions, files or a preset’s prompt file, so put every fact it needs in brief and data.",
    late,
  ],
  html: [
    "To have another model build it, send brief, data? and model instead of html. model takes the same values as in sessions.create, from any integration. Only when the user names a model.",
    shared,
    "That model’s provider gets title, brief, data and height, and Cake’s HTML rules. It doesn’t get this conversation, your instructions, files or a preset’s prompt file.",
    late,
  ],
  replace: [
    "Widgets only: to have another model make the change, send instructions and model. model takes the same values as in sessions.create, from any integration. Only when the user names a model.",
    shared,
    "That model’s provider gets the widget’s current source, brief, fallback and saved state, and your instructions. It doesn’t get this conversation, files or a preset’s prompt file.",
    late,
  ],
} as const;

const BuildingResult = Schema.Struct({
  status: Schema.Literal("building"),
  handleId: Schema.String,
  builder: WidgetBuilderModel,
  next: Schema.String,
});
/** What a command answers that hands static HTML to another model. */
export const ChosenModelHtmlResult = Schema.Union([
  Schema.Struct({
    artifactId: Schema.String,
    artifactRevision: Schema.Int,
    exactRef: Schema.String,
    digest: Schema.String,
    builder: WidgetBuilderModel,
    shown: Schema.optionalKey(Schema.Literal(false)),
    notice: Schema.optionalKey(Schema.String),
  }),
  BuildingResult,
]);

interface Target {
  readonly sessionId: string;
  readonly origin: CakeCardOrigin | undefined;
  readonly model: CakeModelSelection;
}
interface Published {
  readonly artifact: CakeArtifactV1;
  readonly preview: WidgetPreview;
  readonly stagedState?: ArtifactStagedState;
}

const notShown = {
  shown: false as const,
  notice:
    "Saved, but not shown: Cake could not add it to this conversation. Show it with artifacts.present.",
};

/** Builds by a model that the caller names. Undefined where that is not offered. */
export function createChosenModelBuilds(
  options: CakeArtifactOperationOptions,
  publication: {
    readonly persist: (
      artifact: CakeArtifactV1,
      sessionId: string,
      stagedState?: ArtifactStagedState,
    ) => Promise<ArtifactRecord>;
    /** Absent where the calls are not part of a conversation. */
    readonly show?: (record: ArtifactRecord, origin: CakeCardOrigin) => Promise<void>;
  },
) {
  const { chosenModel, buildChosenModelHtml, buildChosenModelWidget } = options;
  if (!chosenModel || !buildChosenModelHtml || !buildChosenModelWidget) return undefined;

  const run = async (
    { sessionId, origin, model, title }: Target & { readonly title: string },
    context: CakeOperationExecutionContext,
    build: (
      parts: Parameters<WidgetBuildRequest<CakeOperationResult>["build"]>[0] & {
        readonly sessionId: string;
        readonly onProgress: ReturnType<typeof widgetProgressReporter>;
      },
    ) => Promise<Published>,
  ): Promise<CakeOperationResult> => {
    let inCall = true;
    const progress = widgetProgressReporter(context);
    const result = await chosenModel
      .build<CakeOperationResult>(
        {
          title,
          model: chosenModel.resolve(model),
          async build(parts) {
            const { artifact, preview, stagedState } = await build({
              ...parts,
              sessionId,
              onProgress: (update) => {
                if (inCall) progress(update);
              },
            });
            // The last moment at which stopping the build still leaves nothing behind.
            parts.signal.throwIfAborted();
            const record = await publication.persist(artifact, sessionId, stagedState);
            const exactRef = `cake://artifact/${record.artifact.id}@r${record.artifact.revision}`;
            const shown =
              origin !== undefined &&
              publication.show !== undefined &&
              (await publication.show(record, origin).then(
                () => true,
                () => false,
              ));
            const builder = widgetBuilderLabel(parts.model);
            const metadata = {
              artifactId: record.artifact.id,
              artifactRevision: record.artifact.revision,
              exactRef,
              digest: record.digest,
              builder: { ...parts.model },
              ...(shown ? null : notShown),
            };
            return {
              // Cake keeps no picture of static HTML, so there is none to refer to later.
              value:
                record.artifact.kind === "widget"
                  ? cakeOperationImageResult(
                      { ...metadata, previewEvidence: retainedWidgetPreviewEvidence(exactRef) },
                      [{ type: "image", ...preview }],
                    )
                  : metadata,
              report: `${builder} built “${title}”: ${exactRef}. ${
                shown
                  ? "The user can see it in this chat, at the call that started it."
                  : notShown.notice
              }`,
            };
          },
        },
        context,
      )
      .finally(() => {
        inCall = false;
      });
    if (result.status === "complete") return result.value;
    return {
      status: result.status,
      handleId: result.handleId,
      builder: { ...result.model },
      next: `${widgetBuilderLabel(result.model)} is still building “${title}”. It appears in this conversation when it is done, and a message then tells you. Don’t wait for it or start it again. subagents.abort stops it.`,
    };
  };

  return {
    html: (
      input: Target & {
        readonly id: string;
        readonly title: string;
        readonly description?: string;
        readonly height?: number;
        readonly brief: string;
        readonly data?: JsonValue;
      },
      context: CakeOperationExecutionContext,
    ) =>
      run(input, context, async ({ model, ...parts }) => {
        const { html, preview } = await buildChosenModelHtml({
          ...parts,
          title: input.title,
          brief: input.brief,
          height: input.height ?? DEFAULT_HTML_HEIGHT,
          ...(input.data === undefined ? null : { data: input.data }),
        });
        return {
          preview,
          artifact: {
            protocol: "cake.artifact/v1",
            id: input.id,
            sessionId: input.sessionId,
            revision: 1,
            kind: "html",
            title: input.title,
            ...(input.description === undefined ? null : { description: input.description }),
            payload: {
              html,
              builder: model,
              ...(input.height === undefined ? null : { height: input.height }),
            },
            fallback: { markdown: input.title },
            interaction: { mode: "present" },
          },
        };
      }),
    widget: (
      input: Target & {
        readonly widget: {
          readonly id: string;
          readonly title: string;
          readonly description?: string;
          readonly language?: InlineWidgetLanguage;
          readonly brief: string;
          readonly data?: JsonValue;
          readonly initialState?: JsonValue;
          readonly guide?: string;
          readonly fallback: { readonly markdown: string };
        };
      },
      context: CakeOperationExecutionContext,
    ) => {
      // Written by the caller for other agents, not a part of what to build.
      const { guide, ...widget } = input.widget;
      const brief = JSON.stringify(widget);
      if (new TextEncoder().encode(brief).byteLength > 262_144)
        throw new Error("Widget brief exceeds the 262144-byte limit");
      return run({ ...input, title: widget.title }, context, async ({ model, ...parts }) => {
        const language = widget.language ?? "react";
        const { source, preview, browser, state } = await buildChosenModelWidget({
          ...parts,
          language,
          brief: widget.brief,
          fallback: widget.fallback.markdown,
          ...(widget.data === undefined ? null : { data: widget.data }),
          ...(widget.initialState === undefined ? null : { initialState: widget.initialState }),
        });
        const initialState = state === undefined ? widget.initialState : state;
        return {
          preview,
          artifact: {
            protocol: "cake.artifact/v1",
            id: widget.id,
            sessionId: input.sessionId,
            revision: 1,
            kind: "widget",
            title: widget.title,
            ...(widget.description === undefined ? null : { description: widget.description }),
            payload: {
              language,
              source,
              brief,
              preview,
              browser,
              builder: model,
              ...(guide === undefined ? null : { guide }),
            },
            fallback: widget.fallback,
            interaction: { mode: "present" },
          },
          ...(initialState === undefined
            ? null
            : { stagedState: { expectedVersion: 0, value: initialState } }),
        };
      });
    },
    revision: (
      input: Target & {
        readonly widget: WidgetArtifact;
        readonly state: ArtifactState;
        readonly instructions: string;
        readonly title?: string;
        readonly description?: string;
        /** Null removes the widget's guide. */
        readonly guide?: string | null;
        /** Extra rules for the new source. */
        readonly check: (source: string) => void;
      },
      context: CakeOperationExecutionContext,
    ) => {
      const { widget, state: saved } = input;
      const title = input.title ?? widget.title ?? widget.id;
      return run({ ...input, title }, context, async ({ model, ...parts }) => {
        // Another builder's private history no longer describes this source.
        const { generationSessionId: _history, guide: previousGuide, ...retained } = widget.payload;
        const guide = input.guide === undefined ? previousGuide : input.guide;
        const { source, preview, browser, state } = await buildChosenModelWidget({
          ...parts,
          language: retained.language,
          brief: retained.brief,
          fallback: widget.fallback.markdown,
          ...(saved.version === 0 ? null : { initialState: saved.value }),
          revision: { source: retained.source, instructions: input.instructions },
        });
        input.check(source);
        return {
          preview,
          artifact: {
            ...widget,
            sessionId: input.sessionId,
            revision: widget.revision + 1,
            ...(input.title === undefined ? null : { title: input.title }),
            ...(input.description === undefined ? null : { description: input.description }),
            payload: {
              ...retained,
              source,
              preview,
              browser,
              builder: model,
              ...(guide == null ? null : { guide }),
            },
          },
          ...(state === undefined
            ? null
            : { stagedState: { expectedVersion: saved.version, value: state } }),
        };
      });
    },
  };
}
