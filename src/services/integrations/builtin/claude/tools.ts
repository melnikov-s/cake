import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
  McpSdkServerConfigWithInstance,
  Options as ClaudeOptions,
  PostToolBatchToolCall,
} from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import type {
  IntegrationTool,
  IntegrationToolOutput,
  OpenSessionRequest,
  Options,
} from "../../../../integration-sdk";

/** Where Claude Code puts the ID of the transcript row that a tool call belongs to. */
const CallMetadata = Schema.Struct({ "claudecode/toolUseId": Schema.NonEmptyString });
const isString = Schema.is(Schema.String);
const cakeTool = "mcp__cake__cake";
const sevenDays = 7 * 24 * 60 * 60 * 1000;
const Arguments = Schema.Record(Schema.String, Schema.Json);

interface ToolHost {
  readonly tools: () => readonly IntegrationTool[];
  /** Tools that Claude sees only by name until it needs them. */
  readonly onDemand?: ReadonlySet<string>;
  /** Ends when the user stops the turn. */
  readonly stopped: () => AbortSignal;
  /** Finds the row of a call, which Claude Code normally names. */
  readonly rowOf: (tool: string, input: Options, named?: string) => Promise<string | undefined>;
}

/** Commands that put something in the conversation, which takes a row. */
const needsRow = /^(?:html|widgets|artifacts|interview)\./;
const withoutRow =
  "Cake did not run this. It could not find the call in the conversation, so the user would not see the result. Try again with one call at a time. If that fails too, tell the user.";

/** Gives Claude this session's Cake tools. They run here, not in another process. */
export function cakeServer(host: ToolHost): McpSdkServerConfigWithInstance {
  const instance = new McpServer(
    { name: "cake", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  // Cake describes its tools with JSON Schema, which only the underlying server accepts as is.
  const { server } = instance;
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: host.tools().map(({ name, description, parameters }) => ({
      name,
      description,
      inputSchema: { ...parameters, type: "object" as const },
      // Otherwise Claude has to search for a tool that it does not know exists.
      _meta: { "anthropic/alwaysLoad": !host.onDemand?.has(name) },
    })),
  }));
  server.setRequestHandler(
    CallToolRequestSchema,
    async ({ params }, { signal, _meta }): Promise<CallToolResult> => {
      const tool = host.tools().find(({ name }) => name === params.name);
      if (!tool) throw new Error(`Cake has no tool named ${params.name}`);
      const input = Schema.decodeUnknownSync(Arguments)(params.arguments ?? {});
      const metadata = Option.getOrUndefined(Schema.decodeUnknownOption(CallMetadata)(_meta));
      const callId = await host.rowOf(params.name, input, metadata?.["claudecode/toolUseId"]);
      const either = AbortSignal.any([signal, host.stopped()]);
      try {
        if (!callId) {
          // Cake would report success although nothing appeared.
          if (needsRow.test(String(input.command))) throw new Error(withoutRow);
          const value = await tool.execute(input, either);
          return { content: [{ type: "text", text: JSON.stringify(value) }] };
        }
        const { content } = await tool.call(input, { callId, signal: either });
        return { content: [...content] };
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return { isError: true, content: [{ type: "text", text }] };
      }
    },
  );
  // A question can wait for days; Claude Code's own limit is about a day.
  return { type: "sdk", name: "cake", instance, timeout: sevenDays };
}

const deny = (permissionDecisionReason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason,
  },
});
/** For a Project Chat or a read-only fork. Claude Code asks a hook even with full access, and
 * unlike a disallowed tool, a refused one stays in the tool list that the cached prompt begins
 * with. */
const refuseEdits: HookCallbackMatcher = {
  matcher: "Edit|MultiEdit|Write|NotebookEdit",
  hooks: [async () => deny("This session is read-only. Report the change you would make instead.")],
};
const HookedCall = Schema.Struct({
  tool_name: Schema.String,
  tool_input: Arguments,
  tool_response: Schema.Union([
    Schema.String,
    Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
  ]),
});
const decodeHookedCall = Schema.decodeUnknownOption(HookedCall);
/** What Claude Code says when a command reaches the timeout that Claude gave it. */
const movedAway = /^Command did not complete within its .* was moved to the background/;
/** Claude Code gives a hook each result as the model reads it: a string or content blocks. */
export function toolOutput(call: PostToolBatchToolCall): IntegrationToolOutput {
  const hooked = Option.getOrUndefined(decodeHookedCall(call));
  if (!hooked) return { text: "" };
  const { tool_name, tool_input, tool_response: response } = hooked;
  const text = isString(response) ? response : response.map(({ text }) => text ?? "").join("");
  return {
    text,
    ...(tool_name === cakeTool ? { cakeCall: tool_input } : null),
    ...(tool_name === "Monitor" ||
    (tool_name === "Bash" && (tool_input.run_in_background === true || movedAway.test(text)))
      ? { background: true }
      : null),
  };
}
/** `cake` refuses its operations one by one. */
const readingTools = new Set([
  "Read",
  "Grep",
  "Glob",
  "ToolSearch",
  "WebFetch",
  "WebSearch",
  cakeTool,
]);
/** What a session refuses when a tool is called. */
export function refusals({
  readOnly,
  refusal,
}: Pick<OpenSessionRequest, "readOnly" | "refusal">): NonNullable<ClaudeOptions["hooks"]> {
  return {
    PreToolUse: [
      ...(readOnly ? [refuseEdits] : []),
      ...(refusal
        ? [
            {
              hooks: [
                async (input: HookInput) => {
                  if (input.hook_event_name !== "PreToolUse" || readingTools.has(input.tool_name))
                    return {};
                  const reason = await refusal();
                  return reason ? deny(reason) : {};
                },
              ],
            },
          ]
        : []),
    ],
  };
}
