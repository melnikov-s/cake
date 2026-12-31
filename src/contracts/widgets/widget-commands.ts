import { Schema } from "effect";
import { ArtifactRuntimeTool } from "../artifacts/artifact-runtime-descriptor";

/**
 * The body of a function that returns `{ name: { description, inputSchema, run(state, input) } }`.
 * `run` returns `{ edits, result }` and has nothing but its arguments.
 */
export const WidgetCommandsSource = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(131_072),
).annotate({
  description:
    "Commands for agents that read or change the widget's saved data: the body of a JavaScript function that returns {name: {description, inputSchema, run(state, input) {return {edits, result}}}}.",
});

export const WidgetCommand = Schema.Struct({
  name: ArtifactRuntimeTool.fields.name,
  description: ArtifactRuntimeTool.fields.description,
  inputSchema: ArtifactRuntimeTool.fields.inputSchema,
});
export interface WidgetCommand extends Schema.Schema.Type<typeof WidgetCommand> {}

/** Fixed with the published revision. `list` is what `source` declared when it was published. */
export const WidgetCommands = Schema.Struct({
  source: WidgetCommandsSource,
  list: Schema.Array(WidgetCommand).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
});
export interface WidgetCommands extends Schema.Schema.Type<typeof WidgetCommands> {}

export class WidgetCommandError extends Schema.TaggedError<WidgetCommandError>()(
  "WidgetCommandError",
  { message: Schema.String },
) {}
