import type { AgentProcess } from "../../../diagnostics/agent-process";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Option, Schema } from "effect";
import { trackHostedHelper } from "../../../diagnostics/native-helpers";
import { antigravityEnvironment } from "./program";

const authStdoutPrefix = "Open the following link to authenticate the ACP server: ";
const noBrowserPrefix = "No browser is available here";
const maxStderrTail = 4_000;
const killGraceMs = 2_000;

class AcpRequestError extends Error {
  readonly code: number;
  readonly method: string;
  readonly data: Schema.Json | undefined;

  constructor(code: number, method: string, message: string, data?: Schema.Json) {
    super(message);
    this.code = code;
    this.method = method;
    this.data = data;
  }
}

class AcpAuthRequiredError extends Error {}

export function isAuthRequiredError(error: unknown): boolean {
  if (error instanceof AcpAuthRequiredError) return true;
  if (error instanceof AcpRequestError)
    return (
      error.code === -32000 || (error.code === -32603 && error.message.startsWith(noBrowserPrefix))
    );
  return false;
}

const SelectOption = Schema.Struct({
  value: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
});
const SelectGroup = Schema.Struct({
  group: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  options: Schema.Array(SelectOption),
});
const ConfigOption = Schema.Struct({
  id: Schema.optional(Schema.String),
  configId: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  category: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.String,
  currentValue: Schema.optional(Schema.Union([Schema.String, Schema.Boolean])),
  options: Schema.optional(Schema.Array(Schema.Union([SelectOption, SelectGroup]))),
});
export type AcpConfigOption = typeof ConfigOption.Type;

export interface AcpSelectOption {
  readonly value: string;
  readonly name: string;
  readonly description?: string | null;
}

export function configOptionId(option: AcpConfigOption): string {
  return (option.id ?? option.configId ?? "").trim();
}

export function selectChoicesOf(option: AcpConfigOption): readonly AcpSelectOption[] {
  if (option.type !== "select" || !option.options) return [];
  return option.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options));
}

const AvailableModel = Schema.Struct({
  modelId: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
});

const ModeEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
});

const CapabilitiesMeta = Schema.Struct({
  antigravity: Schema.optional(
    Schema.Struct({
      tier: Schema.optional(Schema.Boolean),
      systemPrompt: Schema.optional(
        Schema.Struct({
          append: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  ),
});

const TierMeta = Schema.Struct({
  antigravity: Schema.optional(
    Schema.Struct({
      tier: Schema.optional(
        Schema.Struct({
          name: Schema.optional(Schema.String),
          id: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
});

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.optional(Schema.Number),
  agentInfo: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
      version: Schema.optional(Schema.String),
    }),
  ),
  agentCapabilities: Schema.optional(
    Schema.Struct({
      loadSession: Schema.optional(Schema.Boolean),
      promptCapabilities: Schema.optional(
        Schema.Struct({
          image: Schema.optional(Schema.Boolean),
          audio: Schema.optional(Schema.Boolean),
          embeddedContext: Schema.optional(Schema.Boolean),
        }),
      ),
      mcpCapabilities: Schema.optional(
        Schema.Struct({
          http: Schema.optional(Schema.Boolean),
          sse: Schema.optional(Schema.Boolean),
        }),
      ),
      sessionCapabilities: Schema.optional(
        Schema.Struct({
          resume: Schema.optional(Schema.Json),
          close: Schema.optional(Schema.Json),
          load: Schema.optional(Schema.Json),
          list: Schema.optional(Schema.Json),
          fork: Schema.optional(Schema.Json),
        }),
      ),
      _meta: Schema.optional(CapabilitiesMeta),
    }),
  ),
  authMethods: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export type AcpInitializeResult = typeof InitializeResult.Type;

const AuthenticateResult = Schema.Struct({
  _meta: Schema.optional(TierMeta),
});
export type AcpAuthenticateResult = typeof AuthenticateResult.Type;

const SessionSetupResult = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  configOptions: Schema.optional(Schema.NullOr(Schema.Array(ConfigOption))),
  models: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        currentModelId: Schema.optional(Schema.String),
        availableModels: Schema.Array(AvailableModel),
      }),
    ),
  ),
  modes: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        currentModeId: Schema.String,
        availableModes: Schema.Array(ModeEntry),
      }),
    ),
  ),
  _meta: Schema.optional(TierMeta),
});
export type AcpSessionSetupResult = typeof SessionSetupResult.Type;

const SetConfigOptionResult = Schema.Struct({
  configOptions: Schema.optional(Schema.NullOr(Schema.Array(ConfigOption))),
});

const PromptResult = Schema.Struct({
  stopReason: Schema.String,
  usage: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        inputTokens: Schema.optional(Schema.Number),
        outputTokens: Schema.optional(Schema.Number),
        cachedReadTokens: Schema.optional(Schema.Number),
        cachedWriteTokens: Schema.optional(Schema.Number),
        totalTokens: Schema.optional(Schema.Number),
      }),
    ),
  ),
});
export type AcpPromptResult = typeof PromptResult.Type;

const ContentBlock = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
  uri: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  resource: Schema.optional(
    Schema.Struct({
      uri: Schema.optional(Schema.String),
      mimeType: Schema.optional(Schema.String),
      text: Schema.optional(Schema.String),
    }),
  ),
});

const ToolCallLocation = Schema.Struct({
  path: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Number)),
});

const ToolCallContent = Schema.Struct({
  type: Schema.String,
  content: Schema.optional(ContentBlock),
  path: Schema.optional(Schema.String),
  oldText: Schema.optional(Schema.NullOr(Schema.String)),
  newText: Schema.optional(Schema.String),
  terminalId: Schema.optional(Schema.String),
});
export type AcpToolCallContent = typeof ToolCallContent.Type;

const AvailableCommand = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  input: Schema.optional(Schema.NullOr(Schema.Struct({ hint: Schema.optional(Schema.String) }))),
});
export type AcpAvailableCommand = typeof AvailableCommand.Type;

const SessionUpdate = Schema.Struct({
  sessionUpdate: Schema.String,
  content: Schema.optional(
    Schema.Union([ContentBlock, Schema.Array(ToolCallContent), Schema.Null]),
  ),
  toolCallId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  kind: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  locations: Schema.optional(Schema.NullOr(Schema.Array(ToolCallLocation))),
  rawInput: Schema.optional(Schema.Json),
  rawOutput: Schema.optional(Schema.Json),
  _meta: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
  availableCommands: Schema.optional(Schema.Array(AvailableCommand)),
  configOptions: Schema.optional(Schema.Array(ConfigOption)),
  used: Schema.optional(Schema.Number),
  size: Schema.optional(Schema.Number),
  cost: Schema.optional(
    Schema.NullOr(Schema.Struct({ amount: Schema.Number, currency: Schema.String })),
  ),
  severity: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
});

const SessionNotification = Schema.Struct({
  sessionId: Schema.String,
  update: SessionUpdate,
  _meta: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
});
export type AcpSessionNotification = typeof SessionNotification.Type;

const PermissionOption = Schema.Struct({
  optionId: Schema.String,
  name: Schema.String,
  kind: Schema.optional(Schema.String),
});

const PermissionRequest = Schema.Struct({
  sessionId: Schema.String,
  toolCall: Schema.Struct({
    toolCallId: Schema.String,
    title: Schema.optional(Schema.NullOr(Schema.String)),
    kind: Schema.optional(Schema.NullOr(Schema.String)),
    rawInput: Schema.optional(Schema.Json),
    rawOutput: Schema.optional(Schema.Json),
    locations: Schema.optional(Schema.NullOr(Schema.Array(ToolCallLocation))),
  }),
  options: Schema.Array(PermissionOption),
});
export type AcpPermissionRequest = typeof PermissionRequest.Type;

const ElicitationRequest = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  message: Schema.String,
  requestedSchema: Schema.optional(Schema.Json),
});
export type AcpElicitationRequest = typeof ElicitationRequest.Type;

export interface AcpMcpHttpServer {
  readonly type: "http";
  readonly name: string;
  readonly url: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
}

export type AcpPromptContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly data: string }
  | {
      readonly type: "resource";
      readonly resource: { readonly uri: string; readonly mimeType: string; readonly text: string };
    }
  | {
      readonly type: "resource_link";
      readonly uri: string;
      readonly name: string;
      readonly mimeType: string;
      readonly size?: number;
    };

const JsonRpcMessage = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.optional(Schema.String),
    id: Schema.optional(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Json),
    result: Schema.optional(Schema.Json),
    error: Schema.optional(
      Schema.Struct({
        code: Schema.Number,
        message: Schema.String,
        data: Schema.optional(Schema.Json),
      }),
    ),
  }),
);
const decodeJsonRpc = Schema.decodeUnknownOption(JsonRpcMessage);
const decodeInitialize = Schema.decodeUnknownOption(InitializeResult);
const decodeAuthenticate = Schema.decodeUnknownOption(AuthenticateResult);
const decodeSessionSetup = Schema.decodeUnknownOption(SessionSetupResult);
const decodeSetConfigOption = Schema.decodeUnknownOption(SetConfigOptionResult);
const decodePromptResult = Schema.decodeUnknownOption(PromptResult);
const decodeSessionNotification = Schema.decodeUnknownOption(SessionNotification);
const decodePermissionRequest = Schema.decodeUnknownOption(PermissionRequest);
const decodeElicitationRequest = Schema.decodeUnknownOption(ElicitationRequest);

export interface AcpClientHandlers {
  readonly onSessionUpdate?: (notification: AcpSessionNotification) => void;
  readonly onRequestPermission?: (request: AcpPermissionRequest) => Promise<{
    readonly outcome:
      | { readonly outcome: "selected"; readonly optionId: string }
      | { readonly outcome: "cancelled" };
  }>;
  readonly onElicitation?: (request: AcpElicitationRequest) => Promise<{
    readonly action: "accept" | "decline" | "cancel";
    readonly content?: Readonly<Record<string, Schema.Json>>;
  }>;
  readonly onExit?: (reason: string) => void;
}

interface PendingCall {
  readonly method: string;
  readonly resolve: (value: Schema.Json | undefined) => void;
  readonly reject: (error: Error) => void;
}

/** Line-delimited JSON-RPC 2.0 ACP client over `agy acp` stdio. */
export class AcpProcess {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #handlers: AcpClientHandlers;
  readonly #pending = new Map<number, PendingCall>();
  #nextId = 1;
  #buffer = "";
  #stderr = "";
  readonly #tracked: ReturnType<typeof trackHostedHelper>;
  #closed = false;
  #exited = false;
  #exitResolve: (() => void) | undefined;
  readonly #exitPromise: Promise<void>;

  constructor(
    executable: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
    handlers: AcpClientHandlers = {},
    private readonly observer?: AgentProcess,
  ) {
    this.#handlers = handlers;
    this.#exitPromise = new Promise<void>((resolve) => {
      this.#exitResolve = resolve;
    });
    this.#child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: antigravityEnvironment(options.env),
      stdio: ["pipe", "pipe", "pipe"],
    });
    observer?.observe(this.#child);
    this.#tracked = trackHostedHelper(this.#child, "Antigravity");
    this.#child.stdin.on("error", () => undefined);
    this.#child.stdout.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => this.#onStdout(chunk));
    this.#child.stderr.setEncoding("utf8");
    this.#child.stderr.on("data", (chunk: string) => this.#onStderr(chunk));
    this.#child.once("error", (error) => this.#onTerminate(error.message));
    this.#child.once("close", (code, signal) => {
      const detail =
        signal !== null
          ? `Antigravity exited on signal ${signal}`
          : code && code !== 0
            ? `Antigravity exited with code ${code}`
            : "Antigravity closed the connection";
      this.#onTerminate(this.#stderr.trim().split("\n").at(-1) || detail);
    });
  }

  get stderrTail(): string {
    return this.#stderr.trim();
  }

  get exited(): Promise<void> {
    return this.#exitPromise;
  }

  #onStderr(chunk: string) {
    this.#stderr = `${this.#stderr}${chunk}`.slice(-maxStderrTail);
    if (chunk.includes(authStdoutPrefix)) this.#failPendingAuth();
  }

  #onStdout(chunk: string) {
    this.#buffer += chunk;
    while (true) {
      const newline = this.#buffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.#buffer.slice(0, newline).replace(/\r$/, "");
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line.trim()) continue;
      if (line.startsWith(authStdoutPrefix)) {
        this.#failPendingAuth();
        continue;
      }
      this.#handleLine(line);
    }
  }

  #failPendingAuth() {
    const error = new AcpAuthRequiredError("Antigravity requires sign-in.");
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      pending.reject(error);
    }
    void this.close();
  }

  #handleLine(line: string) {
    const message = Option.getOrUndefined(decodeJsonRpc(line));
    if (!message) return;
    // Incoming response to a request we sent.
    if (message.method === undefined && Schema.is(Schema.Number)(message.id)) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) {
        pending.reject(
          new AcpRequestError(
            message.error.code,
            pending.method,
            message.error.message,
            message.error.data,
          ),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    // Incoming notification from the agent.
    if (message.method !== undefined && message.id === undefined) {
      if (message.method === "session/update") {
        const parsed = Option.getOrUndefined(decodeSessionNotification(message.params));
        if (parsed) this.#handlers.onSessionUpdate?.(parsed);
      }
      return;
    }
    // Incoming request from the agent requiring a response.
    if (message.method !== undefined && message.id !== undefined && message.id !== null) {
      void this.#handleRequest(message.id, message.method, message.params);
    }
  }

  async #handleRequest(id: number | string, method: string, params: Schema.Json | undefined) {
    try {
      if (method === "session/request_permission") {
        const parsed = Option.getOrUndefined(decodePermissionRequest(params));
        if (!parsed) return this.#respondError(id, -32602, "Invalid permission request");
        const outcome = this.#handlers.onRequestPermission
          ? await this.#handlers.onRequestPermission(parsed)
          : { outcome: { outcome: "cancelled" as const } };
        return this.#respond(id, outcome);
      }
      if (method === "elicitation/create" || method === "session/elicitation") {
        const parsed = Option.getOrUndefined(decodeElicitationRequest(params));
        if (!parsed) return this.#respondError(id, -32602, "Invalid elicitation request");
        const answer = this.#handlers.onElicitation
          ? await this.#handlers.onElicitation(parsed)
          : { action: "cancel" as const };
        return this.#respond(id, answer);
      }
      this.#respondError(id, -32601, `Method not supported: ${method}`);
    } catch (error) {
      this.#respondError(id, -32603, error instanceof Error ? error.message : String(error));
    }
  }

  #respond(id: number | string, result: Schema.Json) {
    this.#write({ jsonrpc: "2.0", id, result });
  }

  #respondError(id: number | string, code: number, message: string) {
    this.#write({ jsonrpc: "2.0", id, error: { code, message } });
  }

  #write(payload: Schema.Json) {
    if (this.#closed || this.#exited || this.#child.stdin.destroyed) return;
    this.#child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  #onTerminate(reason: string) {
    if (this.#exited) return;
    this.#exited = true;
    this.#exitResolve?.();
    const error = new Error(reason);
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      pending.reject(error);
    }
    if (!this.#closed) this.#handlers.onExit?.(reason);
  }

  request(method: string, params: Schema.Json): Promise<Schema.Json | undefined> {
    if (this.#closed || this.#exited)
      return Promise.reject(new Error(`Antigravity is not running (${method})`));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Schema.Json) {
    this.#write({ jsonrpc: "2.0", method, params });
  }

  async initialize(version = "0.1.0"): Promise<AcpInitializeResult> {
    const raw = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        session: { notices: {}, compaction: {} },
        elicitation: { form: {} },
      },
      clientInfo: { name: "cake", title: "Cake", version },
    });
    return Option.getOrElse(decodeInitialize(raw), () => ({}));
  }

  async authenticate(methodId: string): Promise<AcpAuthenticateResult> {
    const raw = await this.request("authenticate", { methodId });
    return Option.getOrElse(decodeAuthenticate(raw), () => ({}));
  }

  async newSession(params: {
    readonly cwd: string;
    readonly mcpServers: readonly AcpMcpHttpServer[];
    readonly meta?: Schema.Json;
  }): Promise<AcpSessionSetupResult> {
    const raw = await this.request("session/new", {
      cwd: params.cwd,
      mcpServers: params.mcpServers.map((server) => ({
        type: server.type,
        name: server.name,
        url: server.url,
        headers: server.headers.map(({ name, value }) => ({ name, value })),
      })),
      ...(params.meta !== undefined ? { _meta: params.meta } : null),
    });
    return Option.getOrElse(decodeSessionSetup(raw), () => ({}));
  }

  async resumeSession(params: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly mcpServers: readonly AcpMcpHttpServer[];
    readonly meta?: Schema.Json;
  }): Promise<AcpSessionSetupResult> {
    const raw = await this.request("session/resume", {
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers.map((server) => ({
        type: server.type,
        name: server.name,
        url: server.url,
        headers: server.headers.map(({ name, value }) => ({ name, value })),
      })),
      ...(params.meta !== undefined ? { _meta: params.meta } : null),
    });
    return Option.getOrElse(decodeSessionSetup(raw), () => ({}));
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<readonly AcpConfigOption[] | undefined> {
    const raw = await this.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    });
    return Option.getOrUndefined(decodeSetConfigOption(raw))?.configOptions ?? undefined;
  }

  async prompt(
    sessionId: string,
    prompt: readonly AcpPromptContentBlock[],
  ): Promise<AcpPromptResult> {
    const raw = await this.request("session/prompt", {
      sessionId,
      prompt: prompt.map((block) => ({ ...block })),
    });
    return Option.getOrElse(decodePromptResult(raw), () => ({ stopReason: "end_turn" }));
  }

  cancel(sessionId: string) {
    this.notify("session/cancel", { sessionId });
  }

  async closeSession(sessionId: string) {
    await this.request("session/close", { sessionId }).catch(() => undefined);
  }

  async deleteSession(sessionId: string) {
    await this.request("session/delete", { sessionId }).catch(() => undefined);
  }

  async close() {
    if (this.#closed) return this.#exitPromise;
    this.#closed = true;
    this.observer?.stopping("close");
    this.#tracked.stopping();
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      pending.reject(new Error("The Antigravity connection was closed"));
    }
    if (this.#exited) return;
    try {
      this.#child.stdin.end();
    } catch {
      // Already closed.
    }
    this.#child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (!this.#exited) this.#child.kill("SIGKILL");
    }, killGraceMs);
    try {
      await this.#exitPromise;
    } finally {
      clearTimeout(timer);
    }
  }
}
