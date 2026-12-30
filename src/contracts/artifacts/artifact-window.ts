import { Schema } from "effect";
import { ArtifactLineageId, parseArtifactRef } from "./artifact-lineage";

/** Says which artifact, and which chat, a renderer document of an artifact window shows. */
export const ARTIFACT_WINDOW_QUERY = "artifactWindow";
export const ARTIFACT_WINDOW_CHAT_QUERY = "openedFrom";
export const ARTIFACT_WINDOW_CHAT_TITLE_QUERY = "chatTitle";
export const ARTIFACT_WINDOW_STATE_QUERY = "stateFrom";
export const ARTIFACT_WINDOW_ATTACHMENT_QUERY = "attachment";

const Identity = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

export const ArtifactWindowTarget = Schema.Struct({
  lineageId: ArtifactLineageId,
  /** The chat that the artifact was opened from. Without one, nothing takes its place. */
  sessionId: Schema.optionalKey(Identity),
  /** Its name, because that window loads no chats. */
  chatTitle: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  /** How a widget from the Widgets tab reads its saved state when that chat has no link to it.
   * Neither field makes another chat the caller of the widget's commands. */
  stateSessionId: Schema.optionalKey(Identity),
  attachmentId: Schema.optionalKey(Identity),
});
export interface ArtifactWindowTarget extends Schema.Schema.Type<typeof ArtifactWindowTarget> {}
export type ArtifactWindowState = Pick<ArtifactWindowTarget, "stateSessionId" | "attachmentId">;

export const ArtifactWindowInput = Schema.Struct({
  reference: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(512),
    Schema.isPattern(/^(?:cake:\/\/artifact\/)?[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?$/),
  ).annotate({ description: "Artifact ID or cake://artifact reference." }),
});

export const artifactWindowLineage = ({ reference }: typeof ArtifactWindowInput.Type) =>
  parseArtifactRef(reference.startsWith("cake://") ? reference : `cake://artifact/${reference}`)
    .lineageId;

export const artifactWindowHelp = {
  topic: "artifacts",
  summary: "Open artifact in its own window",
  guidance: [
    "Use this when the user wants an artifact beside the chat, for example to draw on an iPad that is a second display. The user moves the window there and keeps talking to you here.",
    "The window shows only the artifact, always its latest revision and current saved state. It never takes the keyboard focus. If the artifact already has a window for this chat, that window comes to the front.",
    "Use artifacts.viewing to see whether it is still open (surface: window), artifacts.capture to see its current state, and artifacts.state.read/update to work on it.",
    "Needs the desktop app. The browser version of Cake can't open windows.",
  ],
  examples: [{ input: { reference: "cake://artifact/floor-plan" } }],
  result: "{ok:true,command,opened:{reference,alreadyOpen}}, or {ok:false,command,error}.",
};
