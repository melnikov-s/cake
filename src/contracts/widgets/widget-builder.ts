import { Schema } from "effect";
import type { IntegrationTool } from "../../integration-sdk";
import type { ExplicitCakeModelSelection } from "../model-presets/cake-model-selection";
import type { JsonValue } from "../serialization/json-contract";
import type { InlineWidgetLanguage } from "./inline-widget-contract";
import type { WidgetBrowserOutput } from "./widget-browser-output";
import type { WidgetGenerationProgress } from "./widget-generation";
import type { WidgetPreview } from "./widget-preview";

/** The model that a caller chose to build a widget. Kept with the result, so the user can see it. */
export const WidgetBuilderModel = Schema.Struct({
  integration: Schema.String.check(Schema.isMaxLength(256)),
  integrationName: Schema.String.check(Schema.isMaxLength(256)),
  provider: Schema.String.check(Schema.isMaxLength(256)),
  modelId: Schema.String.check(Schema.isMaxLength(512)),
  name: Schema.String.check(Schema.isMaxLength(512)),
});
export interface WidgetBuilderModel extends Schema.Schema.Type<typeof WidgetBuilderModel> {}

export const widgetBuilderLabel = ({ name, integrationName }: WidgetBuilderModel) =>
  `${name} (${integrationName})`;

/** A private conversation with the chosen model. It has only the tools it was opened with. */
export interface WidgetBuilderSession {
  /** Resolves with the model's final reply once its turn has ended. */
  prompt(text: string, pngBase64?: string): Promise<string>;
}
export type OpenWidgetBuilder = (assignment: {
  readonly systemPrompt: string;
  readonly tools: readonly IntegrationTool[];
}) => Promise<WidgetBuilderSession>;

interface ChosenModelBuild {
  readonly sessionId: string;
  readonly open: OpenWidgetBuilder;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: WidgetGenerationProgress) => void;
}

export interface ChosenModelWidgetRequest extends ChosenModelBuild {
  readonly language: InlineWidgetLanguage;
  readonly brief: string;
  readonly data?: unknown;
  readonly initialState?: JsonValue;
  readonly fallback: string;
  /** Changes the widget with this source, instead of building a new one. */
  readonly revision?: { readonly source: string; readonly instructions: string };
}
export interface ChosenModelWidget {
  readonly source: string;
  readonly preview: WidgetPreview;
  readonly browser: WidgetBrowserOutput;
  /** Absent when the builder left the state as it was. */
  readonly state?: JsonValue;
}

export interface ChosenModelHtmlRequest extends ChosenModelBuild {
  readonly title: string;
  readonly brief: string;
  readonly data?: unknown;
  readonly height: number;
}
export interface ChosenModelHtml {
  readonly html: string;
  readonly preview: WidgetPreview;
}

/** What one accepted build published. */
export interface WidgetBuildOutcome<A> {
  readonly value: A;
  /** Tells the caller about it if the call has already ended. */
  readonly report: string;
}

export interface WidgetBuildRequest<A> {
  readonly title: string;
  readonly model: ExplicitCakeModelSelection;
  /** Builds and publishes. `signal` belongs to the build, which can outlast the call. */
  build(context: {
    readonly open: OpenWidgetBuilder;
    readonly model: WidgetBuilderModel;
    readonly signal: AbortSignal;
  }): Promise<WidgetBuildOutcome<A>>;
}

export type WidgetBuildResult<A> =
  | { readonly status: "complete"; readonly value: A }
  | {
      readonly status: "building";
      readonly handleId: string;
      readonly model: WidgetBuilderModel;
    };
