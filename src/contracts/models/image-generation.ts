import { Schema } from "effect";
import { NonChatModelReference } from "./non-chat-model-data";

export const ImageGenerationRequest = Schema.Struct({
  prompt: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(20_000)),
  model: Schema.optionalKey(NonChatModelReference),
});
export interface ImageGenerationRequest extends Schema.Schema.Type<typeof ImageGenerationRequest> {}

export const GeneratedImageFile = Schema.Struct({
  path: Schema.String,
  markdown: Schema.String,
  mimeType: Schema.String,
  model: NonChatModelReference,
  /** What the image was made from, if the provider changed the prompt. */
  revisedPrompt: Schema.optionalKey(Schema.String),
});
export interface GeneratedImageFile extends Schema.Schema.Type<typeof GeneratedImageFile> {}

/** A failure written for the agent, which passes it on to the user. */
export class ImageGenerationError extends Schema.TaggedError<ImageGenerationError>()(
  "ImageGenerationError",
  { message: Schema.String },
) {}
