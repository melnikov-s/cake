import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import type { InterviewDefinition } from "../../../../contracts/interviews/interview";
import type { IntegrationTool, OpenSessionRequest, Options } from "../../../../integration-sdk";
import type { AcpElicitationRequest, AcpMcpHttpServer, AcpPermissionRequest } from "./acp";
import { stripToolSummary } from "./conversation";

const Arguments = Schema.Record(Schema.String, Schema.Json);
const isString = Schema.is(Schema.String);
const needsRow = /^(?:html|widgets|artifacts|interview)\./;
const withoutRow =
  "Cake did not run this. It could not find the call in the conversation, so the user would not see the result. Try again with one call at a time. If that fails too, tell the user.";

export interface ToolHost {
  readonly tools: () => readonly IntegrationTool[];
  readonly stopped: () => AbortSignal;
  readonly rowOf: (tool: string, input: Options) => Promise<string | undefined>;
}

export interface RunningCakeMcp {
  readonly server: AcpMcpHttpServer;
  readonly close: () => Promise<void>;
}

function createCakeMcpInstance(host: ToolHost): McpServer {
  const instance = new McpServer(
    { name: "cake", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const { server } = instance;
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: host.tools().map(({ name, description, parameters }) => ({
      name,
      description,
      inputSchema: { ...parameters, type: "object" as const },
    })),
  }));
  server.setRequestHandler(
    CallToolRequestSchema,
    async ({ params }, { signal }): Promise<CallToolResult> => {
      const tool = host.tools().find(({ name }) => name === params.name);
      if (!tool) throw new Error(`Cake has no tool named ${params.name}`);
      const raw = Schema.decodeUnknownSync(Arguments)(params.arguments ?? {});
      const cleaned = stripToolSummary(raw);
      const input = Schema.decodeUnknownSync(Arguments)(cleaned ?? {});
      const callId = await host.rowOf(params.name, input);
      const either = AbortSignal.any([signal, host.stopped()]);
      try {
        if (!callId) {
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
  return instance;
}

function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const header = request.headers.authorization;
  if (!header) return false;
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Runs a loopback Streamable HTTP MCP server for this session's Cake tools. Antigravity connects
 * directly over HTTP (`mcpCapabilities.http: true`), so tools execute in-process and can place
 * questions, HTML visuals and widgets onto their conversation rows.
 */
export async function startCakeMcpServer(host: ToolHost): Promise<RunningCakeMcp> {
  const token = randomBytes(24).toString("hex");
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  const httpServer: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (!authorized(req, expectedAuth)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    const mcp = createCakeMcpInstance(host);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.once("close", () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => resolve());
  });
  const address = httpServer.address();
  if (!address || isString(address)) {
    httpServer.close();
    throw new Error("Could not determine loopback port for Cake MCP server");
  }
  return {
    server: {
      type: "http",
      name: "cake",
      url: `http://127.0.0.1:${address.port}/mcp`,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    },
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      }),
  };
}

const Answer = Schema.Struct({
  cancelled: Schema.Boolean,
  value: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  ),
});

const ChoiceEntry = Schema.Struct({
  const: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
});
const FormSchema = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Json),
  required: Schema.optional(Schema.Array(Schema.String)),
});
const FieldProperty = Schema.Struct({
  type: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  oneOf: Schema.optional(Schema.Array(ChoiceEntry)),
  items: Schema.optional(
    Schema.Struct({
      anyOf: Schema.optional(Schema.Array(ChoiceEntry)),
    }),
  ),
});
const decodeFormSchema = Schema.decodeUnknownOption(FormSchema);
const decodeFieldProperty = Schema.decodeUnknownOption(FieldProperty);
const askQuestionId = /^q\d+$/;
/** ACP tool kinds that write to disk. A shell command is `execute`. */
const changesFiles: ReadonlySet<string> = new Set(["edit", "delete", "move"]);

/**
 * Handles `session/request_permission` from `agy acp`:
 * - Native `interaction_*` questions go to Cake's interview card.
 * - Tool approval requests are auto-approved, matching Cake's full-access model, except that a
 *   read-only session refuses to change files.
 */
export async function answerPermission(
  host: Pick<ToolHost, "tools" | "stopped">,
  request: AcpPermissionRequest,
  { readOnly, refusal }: Pick<OpenSessionRequest, "readOnly" | "refusal"> = {},
): Promise<{
  readonly outcome:
    | { readonly outcome: "selected"; readonly optionId: string }
    | { readonly outcome: "cancelled" };
}> {
  const { toolCall, options } = request;
  if (toolCall.toolCallId.startsWith("interaction_") && options.length > 0) {
    const cake = host.tools().find((tool) => tool.name === "cake");
    if (!cake) return { outcome: { outcome: "cancelled" } };
    const question = toolCall.title?.trim() || "Choose an option";
    const interview: InterviewDefinition = {
      protocol: "cake.request/v1",
      id: "antigravity-question",
      title: "Antigravity has a question",
      responseSchema: { type: "object" },
      view: {
        type: "form",
        fields: [
          {
            id: "choice",
            label: question.slice(0, 512),
            type: "select",
            options: options.map(({ optionId, name }) => ({
              value: optionId.slice(0, 256),
              label: (name.trim() || optionId).slice(0, 512),
            })),
          },
        ],
      },
      fallback: {
        markdown: [question, ...options.map(({ name, optionId }) => `- ${name || optionId}`)].join(
          "\n",
        ),
      },
    };
    try {
      const { value } = await cake.call(
        {
          command: "interview.open",
          input: Schema.decodeUnknownSync(Arguments)({ request: interview }),
        },
        { callId: toolCall.toolCallId, signal: host.stopped() },
      );
      const answer = Schema.decodeUnknownSync(Answer)(value);
      const chosen = answer.value?.choice;
      const selected = isString(chosen) ? chosen : chosen?.[0];
      const match = options.find((option) => option.optionId === selected);
      if (match && !answer.cancelled)
        return { outcome: { outcome: "selected", optionId: match.optionId } };
    } catch {
      // Stopped or closed.
    }
    return { outcome: { outcome: "cancelled" } };
  }

  const edits = changesFiles.has(toolCall.kind ?? "");
  if (
    (readOnly && edits) ||
    ((edits || toolCall.kind === "execute") && (await refusal?.()) !== undefined)
  ) {
    const refusal = options.find((option) => option.kind?.startsWith("reject"));
    return refusal
      ? { outcome: { outcome: "selected", optionId: refusal.optionId } }
      : { outcome: { outcome: "cancelled" } };
  }

  const chosen =
    options.find((option) => option.kind === "allow_once") ??
    options.find((option) => option.kind === "allow_always") ??
    options[0];
  return chosen
    ? { outcome: { outcome: "selected", optionId: chosen.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

/**
 * Translates `agy`'s `elicitation/create` (`ask_question` form) into Cake's interview card.
 * `agy` sends `q1`, `q2`, ... alongside `qN_other` free-text fields in lexical key order.
 */
export async function answerElicitation(
  host: Pick<ToolHost, "tools" | "stopped">,
  request: AcpElicitationRequest,
): Promise<{
  readonly action: "accept" | "decline" | "cancel";
  readonly content?: Readonly<Record<string, Schema.Json>>;
}> {
  const cake = host.tools().find((tool) => tool.name === "cake");
  const form = Option.getOrUndefined(decodeFormSchema(request.requestedSchema));
  if (!cake || !form) return { action: "cancel" };

  const entries = Object.entries(form.properties)
    .filter(([key]) => !key.endsWith("_other"))
    .toSorted(([left], [right]) =>
      askQuestionId.test(left) && askQuestionId.test(right)
        ? Number(left.slice(1)) - Number(right.slice(1))
        : left.localeCompare(right),
    );
  if (!entries.length) return { action: "cancel" };

  const fields = entries.map(([key, rawProperty], index) => {
    const property = Option.getOrUndefined(decodeFieldProperty(rawProperty));
    const label = (
      property?.title?.trim() ||
      property?.description?.trim() ||
      `Question ${index + 1}`
    ).slice(0, 512);
    const singleChoices = property?.oneOf;
    const multiChoices = property?.items?.anyOf;
    const choices = singleChoices ?? multiChoices;
    if (choices?.length) {
      return {
        id: key,
        label,
        type: "select" as const,
        ...(multiChoices ? { multiple: true } : null),
        options: choices.map(({ const: value, title, description }) => ({
          value: value.slice(0, 256),
          label: (title?.trim() || value).slice(0, 512),
          ...(description?.trim() ? { description: description.trim().slice(0, 1_024) } : null),
        })),
      };
    }
    return { id: key, label, type: "text" as const };
  });

  const interview: InterviewDefinition = {
    protocol: "cake.request/v1",
    id: "antigravity-elicitation",
    title: fields.length === 1 ? "Antigravity has a question" : "Antigravity has questions",
    responseSchema: { type: "object" },
    view: { type: "form", fields },
    fallback: { markdown: request.message },
  };
  try {
    const { value } = await cake.call(
      {
        command: "interview.open",
        input: Schema.decodeUnknownSync(Arguments)({ request: interview }),
      },
      { callId: `antigravity-elicitation-${randomUUID()}`, signal: host.stopped() },
    );
    const answer = Schema.decodeUnknownSync(Answer)(value);
    if (answer.cancelled || !answer.value) return { action: "cancel" };
    const content: Record<string, Schema.Json> = {};
    for (const [key, chosen] of Object.entries(answer.value)) content[key] = chosen;
    return { action: "accept", content };
  } catch {
    return { action: "cancel" };
  }
}
