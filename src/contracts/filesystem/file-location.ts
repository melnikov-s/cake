import { Schema } from "effect";
import { editorLocationSchema } from "../editor/editor-location";
import { LinkedFileToken } from "./linked-file-address";

export const PrepareFileLocation = Schema.Struct({
  workspacePath: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_096))),
  /** Omitted only for global Cake Chat, whose Working Directory is the host home. */
  originatingDirectory: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_096))),
  /** The linking conversation; a Cake Chat's scratch directory is tried first for relative paths. */
  sessionId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  location: editorLocationSchema,
});
export interface PrepareFileLocation extends Schema.Schema.Type<typeof PrepareFileLocation> {}

export const PreparedFileLocation = Schema.Union([
  Schema.Struct({ viewer: Schema.Literal("vscode"), location: editorLocationSchema }),
  Schema.Struct({
    viewer: Schema.Literal("text"),
    path: Schema.String,
    content: Schema.String.check(Schema.isMaxLength(2_000_000)),
  }),
  Schema.Struct({
    viewer: Schema.Literal("image"),
    path: Schema.String,
    data: Schema.String.check(Schema.isMaxLength(11_184_812)),
    mimeType: Schema.String.check(Schema.isMaxLength(128)),
  }),
  /** Streamed from its token's address, never sent here. */
  Schema.Struct({
    viewer: Schema.Literal("media"),
    path: Schema.String,
    token: LinkedFileToken,
    mediaType: Schema.Literals(["audio", "video"]),
    byteSize: Schema.Number,
  }),
  /** Cake has no view for it. The device decides what it can do with the token. */
  Schema.Struct({
    viewer: Schema.Literal("external"),
    path: Schema.String,
    token: LinkedFileToken,
    folder: Schema.Boolean,
    byteSize: Schema.Number,
  }),
]);
export type PreparedFileLocation = typeof PreparedFileLocation.Type;
