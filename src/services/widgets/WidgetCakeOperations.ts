import { Context, Schema, type Effect } from "effect";
import type { JsonObject, JsonValue } from "../../contracts/serialization/json-contract";

export class WidgetCakeError extends Schema.TaggedError<WidgetCakeError>()("WidgetCakeError", {
  command: Schema.String,
  message: Schema.String,
}) {}

export interface WidgetCaller {
  /** From `widgetAddress`. */
  readonly sessionId: string;
  readonly title: string;
  /** The window of the open view that asks. Backend logic has none. */
  readonly windowConnectionId?: number;
}

export interface WidgetCommand {
  readonly command: string;
  readonly description: string;
  readonly parameters: JsonObject;
}

/**
 * Every command of global Cake Chat, for widgets. A widget runs them as itself: no chat is opened,
 * and none is named as the one who asked.
 */
export class WidgetCakeOperations extends Context.Service<
  WidgetCakeOperations,
  {
    readonly commands: () => Effect.Effect<readonly WidgetCommand[], WidgetCakeError>;
    /** Undefined if there is no such command. */
    readonly invoke: (
      caller: WidgetCaller,
      command: string,
      input: JsonObject,
    ) => Effect.Effect<JsonValue | undefined, WidgetCakeError>;
  }
>()("cake/services/widgets/WidgetCakeOperations") {}
