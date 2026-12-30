import { Schema } from "effect";
import { ArtifactLineageId, ArtifactRevisionNumber } from "./artifact-lineage";
import { ArtifactNavigationContext } from "./artifact-navigation-context";
import { WidgetSurface, WidgetViewTools } from "../widgets/widget-view";

export const ArtifactViewReference = Schema.Struct({
  lineageId: ArtifactLineageId,
  revision: ArtifactRevisionNumber,
  /** `window` is a window that shows only this artifact. */
  surface: Schema.Literals(["inline", "pane", "fullscreen", "library", "window"]),
});
export interface ArtifactViewReference extends Schema.Schema.Type<typeof ArtifactViewReference> {}

/** An open view, also one that is scrolled away, with the tools that its document offers. */
const ArtifactViewTools = Schema.Struct({
  view: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  lineageId: ArtifactLineageId,
  revision: ArtifactRevisionNumber,
  surface: WidgetSurface,
  /** The chat that the view belongs to. */
  sessionId: Schema.NullOr(Schema.String),
  tools: WidgetViewTools,
});
export interface ArtifactViewTools extends Schema.Schema.Type<typeof ArtifactViewTools> {}
export const MAX_ARTIFACT_VIEWS_WITH_TOOLS = 50;

/** The same view with the window that shows it. */
export const ArtifactOpenView = Schema.Struct({
  ...ArtifactViewTools.fields,
  connectionId: Schema.Int,
});
export interface ArtifactOpenView extends Schema.Schema.Type<typeof ArtifactOpenView> {}

const shownArtifacts = {
  navigation: Schema.NullOr(ArtifactNavigationContext),
  visible: Schema.Array(ArtifactViewReference).check(Schema.isMaxLength(200)),
  active: Schema.optionalKey(ArtifactViewReference),
};
export const ArtifactViewingReport = Schema.Struct({
  ...shownArtifacts,
  views: Schema.optionalKey(
    Schema.Array(ArtifactViewTools).check(Schema.isMaxLength(MAX_ARTIFACT_VIEWS_WITH_TOOLS)),
  ),
});
export interface ArtifactViewingReport extends Schema.Schema.Type<typeof ArtifactViewingReport> {}

const ArtifactWindowViewing = Schema.Struct({
  connectionId: Schema.Int,
  ...shownArtifacts,
});

export const ArtifactViewing = Schema.Struct({
  windows: Schema.Array(ArtifactWindowViewing),
  callingWindow: Schema.optionalKey(Schema.Int),
});
export interface ArtifactViewing extends Schema.Schema.Type<typeof ArtifactViewing> {}
