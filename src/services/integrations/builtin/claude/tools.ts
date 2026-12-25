import type {
  CanUseTool,
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
  McpSdkServerConfigWithInstance,
  Options as ClaudeOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import type { InterviewDefinition } from "../../../../contracts/interviews/interview";
import type { IntegrationTool, OpenSessionRequest, Options } from "../../../../integration-sdk";

/** Where Claude Code puts the ID of the transcript row that a tool call belongs to. */
const CallMetadata = Schema.Struct({ "claudecode/toolUseId": Schema.NonEmptyString });
const sevenDays = 7 * 24 * 60 * 60 * 1000;
const Arguments = Schema.Record(Schema.String, Schema.Json);

interface ToolHost {
  readonly tools: () => readonly IntegrationTool[];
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
      _meta: { "anthropic/alwaysLoad": true },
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
/** `cake` refuses its operations one by one. */
const readingTools = new Set([
  "Read",
  "Grep",
  "Glob",
  "ToolSearch",
  "WebFetch",
  "WebSearch",
  "mcp__cake__cake",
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

const Questions = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      question: Schema.String,
      header: Schema.optional(Schema.String),
      multiSelect: Schema.optional(Schema.Boolean),
      options: Schema.Array(
        Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) }),
      ),
    }),
  ).check(Schema.isMinLength(1)),
});
type Questions = typeof Questions.Type;

/** Claude's question as Cake's question card. */
function interviewFor({ questions }: Questions): InterviewDefinition {
  const [first] = questions;
  return {
    protocol: "cake.request/v1",
    id: "claude-question",
    title:
      questions.length === 1 && first
        ? (first.header ?? "Claude has a question")
        : "Claude has questions",
    responseSchema: { type: "object" },
    view: {
      type: "form",
      fields: questions.map(({ question, options, multiSelect }, index) => ({
        id: `question-${index}`,
        label: question.slice(0, 512) || "Question",
        type: "select",
        ...(multiSelect ? { multiple: true } : null),
        options: options.map(({ label, description }) => ({
          value: label.slice(0, 256),
          label: label.slice(0, 512),
          ...(description ? { description: description.slice(0, 1_024) } : null),
        })),
      })),
    },
    fallback: {
      markdown: questions
        .map(({ question, options }) =>
          [question, ...options.map(({ label }) => `- ${label}`)].join("\n"),
        )
        .join("\n\n"),
    },
  };
}

const Answer = Schema.Struct({
  cancelled: Schema.Boolean,
  value: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  ),
});

/**
 * Claude Code asks its host before two kinds of call, even with full access. A question goes to
 * the user. Everything else is allowed: the user chose no approval prompts.
 */
export function answerClaude(host: Pick<ToolHost, "tools" | "stopped">): CanUseTool {
  return async (name, input, { toolUseID, signal }) => {
    if (name !== "AskUserQuestion") return { behavior: "allow", updatedInput: input };
    const asked = Option.getOrUndefined(Schema.decodeUnknownOption(Questions)(input));
    const cake = host.tools().find((tool) => tool.name === "cake");
    if (!asked || !cake)
      return {
        behavior: "deny",
        message:
          "Nobody can answer questions in this session. Decide yourself and say what you assumed.",
      };
    try {
      const { value } = await cake.call(
        {
          command: "interview.open",
          input: Schema.decodeUnknownSync(Arguments)({ request: interviewFor(asked) }),
        },
        { callId: toolUseID, signal: AbortSignal.any([signal, host.stopped()]) },
      );
      const answer = Schema.decodeUnknownSync(Answer)(value);
      const answers = Object.fromEntries(
        asked.questions.flatMap(({ question }, index) => {
          const chosen = answer.value?.[`question-${index}`];
          return chosen?.length
            ? [[question, Schema.is(Schema.String)(chosen) ? chosen : chosen.join(", ")]]
            : [];
        }),
      );
      return {
        behavior: "allow",
        updatedInput: {
          ...input,
          answers,
          ...(Object.keys(answers).length
            ? null
            : { response: "Skipped without an answer. Decide yourself and say what you assumed." }),
        },
      };
    } catch (error) {
      return {
        behavior: "deny",
        message: error instanceof Error ? error.message : "The question was closed.",
      };
    }
  };
}
