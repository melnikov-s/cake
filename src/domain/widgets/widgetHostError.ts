import { Schema } from "effect";

/** The side chat, compiler or renderer that builds widgets failed, or this chat has none. */
export class WidgetHostError extends Schema.TaggedError<WidgetHostError>()("WidgetHostError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const widgetHostError = (cause: unknown) =>
  new WidgetHostError({
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });
