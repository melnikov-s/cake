import { toDraft07JsonSchema } from "../../contracts/serialization/json-contract";
import { Schema } from "effect";
import { CakeControlTool } from "../../contracts/cake-chats/cake-chat-data";
import type { ActivityNotice } from "../../contracts/application/activity-history";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type {
  AgentControlSource,
  AppControlCommand,
  AppControlHost,
  AppControlResult,
  SessionSummaryView,
} from "./app-control-data";
import { knownSession } from "./control-projections";
import { resolveSessionReference } from "../../contracts/project-sessions/session-reference";

export interface ControlContext {
  host: AppControlHost;
  source?: AgentControlSource;
  recordNotice?(notice: Omit<ActivityNotice, "id">): Promise<void>;
}

export type ControlScope = "global" | "session-assistant" | "internal";
type ControlExecution = { result: AppControlResult } | { value: JsonValue };

export interface RegisteredControl {
  command: string;
  scope: ControlScope;
  tool(): CakeControlTool | undefined;
  invoke(untrustedInput: unknown, context: ControlContext): Promise<ControlExecution>;
}

type ControlDiscovery = Pick<CakeControlTool, "topic" | "summary"> &
  Partial<Omit<CakeControlTool, "command" | "parameters" | "topic" | "summary">>;

type ControlMetadata =
  | { scope: "internal"; discovery?: never; discoveryArgs?: never }
  | {
      scope: "global" | "session-assistant";
      discovery: ControlDiscovery;
      discoveryArgs?: Schema.Constraint;
    };

type ControlDefinition<
  Command extends AppControlCommand,
  Args extends Schema.ConstraintDecoder<unknown, never>,
> = {
  command: Command;
  args: Args;
  run(input: Args["Type"], context: ControlContext, command: Command): Promise<AppControlResult>;
} & ControlMetadata;

/** Capture input decoding and its typed handler before erasing the type for map dispatch.
 * Definitions are renderer-local adapters; their handlers do not own Store workflows.
 */
export function defineControl<
  const Command extends AppControlCommand,
  Args extends Schema.ConstraintDecoder<unknown, never>,
>(definition: ControlDefinition<Command, Args>): RegisteredControl {
  const invocation = Schema.Struct({
    name: Schema.Literal(definition.command),
    arguments: Schema.Unknown,
  });
  const decode = Schema.decodeUnknownPromise(invocation);
  return {
    command: definition.command,
    scope: definition.scope,
    tool: () =>
      definition.discovery
        ? Schema.decodeUnknownSync(CakeControlTool)({
            examples: [],
            result: "A bounded authoritative Cake application result.",
            ...definition.discovery,
            command: definition.command,
            parameters: toDraft07JsonSchema(definition.discoveryArgs ?? definition.args),
          })
        : undefined,
    async invoke(untrustedInput, context) {
      const decoded = await decode(untrustedInput);
      const input = await Schema.decodeUnknownPromise(definition.args, {
        onExcessProperty: [
          "sessions.review",
          "vscode.open",
          "vscode.selections.add",
          "vscode.selections.set",
        ].includes(definition.command)
          ? "error"
          : "ignore",
      })(decoded.arguments);
      return { result: await definition.run(input, context, definition.command) };
    },
  };
}

/** Explicit targets reconcile through the same authoritative lookup as navigation.
 * Short references still require unambiguous membership in the discovered roster.
 */
export function defineSessionControl<
  const Command extends AppControlCommand,
  Args extends Schema.ConstraintDecoder<{ readonly sessionId: string }, never>,
>(
  definition: ControlMetadata & {
    command: Command;
    args: Args;
    run(
      input: Args["Type"],
      context: ControlContext,
      command: Command,
      session: SessionSummaryView,
    ): Promise<AppControlResult>;
  },
): RegisteredControl {
  return defineControl({
    ...definition,
    async run(input, context, command) {
      const resolved = resolveSessionReference(
        input.sessionId,
        context.host.state.sessions().map((session) => session.sessionId),
      );
      if (!resolved.ok) return { ok: false, command, error: resolved.error };
      const cached = knownSession(context.host, resolved.sessionId);
      let session = cached;
      if (!cached?.draft) {
        try {
          session = await context.host.sessions.lookup(resolved.sessionId);
        } catch (error) {
          return {
            ok: false,
            command,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      if (!session) return { ok: false, command, error: "Cake could not find that session." };
      return definition.run({ ...input, sessionId: resolved.sessionId }, context, command, session);
    },
  });
}
