import { Context, Schema, type Effect } from "effect";
import type { WidgetTemplateLibrary } from "../../contracts/widgets/widget-template-library";

export class WidgetTemplatesError extends Schema.TaggedError<WidgetTemplatesError>()(
  "WidgetTemplatesError",
  { message: Schema.String },
) {}

type Result<Operation extends keyof WidgetTemplateLibrary> = Effect.Effect<
  Awaited<ReturnType<WidgetTemplateLibrary[Operation]>>,
  WidgetTemplatesError
>;

/** The files of Cake's own widget templates. Compiling and rendering them happens elsewhere. */
export class WidgetTemplates extends Context.Service<
  WidgetTemplates,
  {
    readonly [Operation in Exclude<keyof WidgetTemplateLibrary, "load">]: (
      ...input: Parameters<WidgetTemplateLibrary[Operation]>
    ) => Result<Operation>;
  }
>()("cake/services/widgets/WidgetTemplates") {}
