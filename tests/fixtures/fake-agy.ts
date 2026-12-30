import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  watch,
} from "node:fs";
import { dirname, basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface FakeAgyState {
  readonly version?: string;
  readonly handshakeVersion?: string;
  readonly signedIn?: boolean;
  readonly authUrlOnStdout?: boolean;
  readonly broken?: string;
  readonly hangInitialize?: boolean;
  readonly tierName?: string;
  readonly quotaFailure?: boolean;
  /** The held turn ends its step, and reads what was sent to steer it. */
  readonly readsSteering?: boolean;
  /** Answers a steering prompt as soon as it arrives, long before the model reads it. */
  readonly acknowledgesSteering?: boolean;
  /** The held turn finishes by itself. */
  readonly finishes?: boolean;
  /** What a cancel does to the held turn: nothing, or it reads the steering just before it stops. */
  readonly onCancel?: "hangs" | "reads";
  /**
   * When a steering prompt gets into the transcript: when it arrives, or this many milliseconds
   * after the model read it. Without it, at the moment that the model reads it.
   */
  readonly savesSteering?: "on-arrival" | number;
  /** The reply that begins slowly is complete, but its turn has not ended yet. */
  readonly saidAll?: boolean;
  /** Runs steering that came too late as turns of their own, and answers each at its end. */
  readonly runsLateSteering?: boolean;
  /** Answers steering this many milliseconds after the end of the turn. */
  readonly answersLate?: number;
  /** Keeps no transcript, so that nobody can tell what it read. */
  readonly noTranscript?: boolean;
  /** What `agy usage --json` prints. Without it, the command fails. */
  readonly usage?: unknown;
}

const logFile = process.env.FAKE_AGY_LOG ?? "";
const stateFile = process.env.FAKE_AGY_STATE ?? "";
const geminiHome = process.env.GEMINI_HOME ?? join(process.env.HOME ?? "", ".gemini");
const appDataDir = join(geminiHome, "antigravity-cli");

function readState(): FakeAgyState {
  if (!stateFile || !existsSync(stateFile)) return {};
  return JSON.parse(readFileSync(stateFile, "utf8"));
}

function record(entry: Record<string, unknown>) {
  if (!logFile) return;
  appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
}

const args = process.argv.slice(2);
const state = readState();

if (args.includes("--version")) {
  record({
    event: "version",
    args,
    geminiApiKey: process.env.GEMINI_API_KEY ?? null,
    googleApiKey: process.env.GOOGLE_API_KEY ?? null,
  });
  process.stdout.write(`${state.version ?? "1.6.4"}\n`);
  process.exit(0);
}

if (state.broken) {
  record({ event: "broken", args });
  process.stderr.write(`${state.broken}\n`);
  process.exit(1);
}

record({
  event: "start",
  args,
  geminiApiKey: process.env.GEMINI_API_KEY ?? null,
  googleApiKey: process.env.GOOGLE_API_KEY ?? null,
  disableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
  browser: process.env.BROWSER ?? null,
});

if (args[0] === "usage") {
  if (state.usage === undefined) {
    process.stderr.write("Error: not signed in as ada@example.com\n");
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(state.usage)}\n`);
  process.exit(0);
}

const models = [
  {
    value: "gemini-4-neon",
    name: "Gemini Neon",
    levels: ["low", "medium", "high", "xhigh"],
    def: "high",
  },
  {
    value: "gemini-4-carbon",
    name: "Gemini Carbon",
    levels: ["low", "medium", "high"],
    def: "medium",
  },
  {
    value: "gemini-pro-orchestrator-neon",
    name: "Orchestrator (Neon)",
    levels: [],
    def: undefined,
  },
];

let currentModel = "gemini-4-neon";
let currentThought: string | undefined = "high";
let activeSessionId = "";
let activeCwd = process.cwd();
let activeMcpServers: { name: string; url: string; headers?: { name: string; value: string }[] }[] =
  [];
let nextRpcId = 1000;
let canceled = false;
let changed = Promise.withResolvers<void>();
function wake() {
  changed.resolve();
  changed = Promise.withResolvers<void>();
}
if (stateFile)
  watch(dirname(stateFile), { persistent: false }, (_, file) => {
    if (!file || file === basename(stateFile)) wake();
  });
let inFlight = false;
const readPrompts = new Set<number>();
/** Prompts that steer the running turn, until it ends. */
let steering: { readonly id: number; readonly text: string; answered: boolean }[] = [];
const pendingClientCalls = new Map<number, (result: unknown) => void>();

function send(message: unknown) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function notify(sessionId: string, update: Record<string, unknown>) {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
}

function callClient(method: string, params: Record<string, unknown>): Promise<unknown> {
  const id = nextRpcId++;
  return new Promise((resolve) => {
    pendingClientCalls.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function configOptions() {
  const active = models.find((m) => m.value === currentModel) ?? models[0]!;
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: models.map(({ value, name }) => ({ value, name })),
    },
    ...(active.levels.length
      ? [
          {
            id: "thought_level",
            name: "Thinking Level",
            category: "thought_level",
            type: "select",
            currentValue: currentThought ?? active.def ?? active.levels[0]!,
            options: active.levels.map((level) => ({
              value: level,
              name: level.charAt(0).toUpperCase() + level.slice(1),
            })),
          },
        ]
      : []),
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: "default",
      options: [
        { value: "default", name: "Default" },
        { value: "accept-edits", name: "Accept edits" },
        { value: "auto", name: "Auto" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];
}

const transcriptFile = (sessionId: string) =>
  join(appDataDir, "brain", sessionId, ".system_generated", "logs", "transcript_full.jsonl");

/** What the user said so far, as the model has it. */
function known(sessionId: string): string[] {
  const file = transcriptFile(sessionId);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter(({ type }) => type === "USER_INPUT")
    .flatMap(({ content }) =>
      String(content)
        .split(/<cake_context>[\s\S]*?<\/cake_context>/)
        .map((part) => part.trim())
        .filter(Boolean),
    );
}

function readSteering(sessionId: string) {
  for (const prompt of steering) {
    if (readPrompts.has(prompt.id)) continue;
    readPrompts.add(prompt.id);
    const { savesSteering } = readState();
    const save = () => writeTranscriptStep(sessionId, { type: "USER_INPUT", content: prompt.text });
    if (savesSteering === undefined) save();
    // test-time: process — Model independent persistence of a late steering receipt in the CLI.
    else if (savesSteering !== "on-arrival") setTimeout(save, savesSteering).unref();
    record({ event: "read-steering", knows: known(sessionId) });
  }
}

function endSteering(sessionId: string, stopReason: string) {
  const ended = steering;
  steering = [];
  const { runsLateSteering, answersLate } = readState();
  const answer = () => {
    for (const prompt of ended) {
      if (runsLateSteering && !readPrompts.has(prompt.id)) {
        steering = [prompt];
        readSteering(sessionId);
        steering = [];
        replyWith(sessionId, "On it.");
      }
      if (!prompt.answered) send({ jsonrpc: "2.0", id: prompt.id, result: { stopReason } });
    }
  };
  if (answersLate === undefined) answer();
  // test-time: process — This fixture explicitly simulates a reply arriving after the turn ends.
  else setTimeout(answer, answersLate);
}

function say(sessionId: string, text: string) {
  notify(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
}

function replyWith(sessionId: string, text: string) {
  say(sessionId, text);
  writeTranscriptStep(sessionId, { type: "PLANNER_RESPONSE", model: currentModel, content: text });
}

function writeTranscriptStep(sessionId: string, step: Record<string, unknown>) {
  if (readState().noTranscript) return;
  const file = transcriptFile(sessionId);
  mkdirSync(join(file, ".."), { recursive: true });
  const saved = existsSync(file) ? readFileSync(file, "utf8").split("\n").length - 1 : 0;
  appendFileSync(
    file,
    `${JSON.stringify({ step_index: saved, created_at: new Date().toISOString(), status: "DONE", ...step })}\n`,
  );
}

function ensureDb(sessionId: string) {
  const dir = join(appDataDir, "conversations");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sessionId}.db`);
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)",
  );
  return db;
}

function writeDbErrorStep(sessionId: string, message: string) {
  const db = ensureDb(sessionId);
  try {
    const row = db.prepare("SELECT coalesce(max(idx), -1) AS idx FROM steps").get() as {
      idx: number;
    };
    db.prepare(
      "INSERT INTO steps (idx, step_type, status, step_format, step_payload) VALUES (?, 17, 3, 0, ?)",
    ).run(row.idx + 1, Buffer.from(message, "utf8"));
  } finally {
    db.close();
  }
}

async function callCakeMcp(toolName: string, toolArgs: Record<string, unknown>) {
  const cakeServer = activeMcpServers.find((s) => s.name === "cake");
  if (!cakeServer) return { error: "No cake MCP server" };
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  for (const h of cakeServer.headers ?? []) headers[h.name] = h.value;
  const response = await fetch(cakeServer.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: { ...toolArgs, toolSummary: "Injected by agy" } },
    }),
  });
  return response.text();
}

async function handlePrompt(id: number, params: Record<string, unknown>) {
  const sessionId = String(params.sessionId ?? activeSessionId);
  const blocks = Array.isArray(params.prompt) ? (params.prompt as Record<string, unknown>[]) : [];
  const rawText = blocks
    .filter((b) => b.type === "text")
    .map((b) => String(b.text ?? ""))
    .join("\n\n");
  const typedText = String(blocks.at(-1)?.text ?? "");
  const isSteer = inFlight;
  record({ event: "prompt", sessionId, steer: isSteer, blocks });

  if (isSteer) {
    const answered = readState().acknowledgesSteering === true;
    if (answered) {
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      record({ event: "acknowledged" });
    }
    steering.push({ id, text: rawText, answered });
    wake();
    if (readState().savesSteering === "on-arrival")
      writeTranscriptStep(sessionId, { type: "USER_INPUT", content: rawText });
    return;
  }

  inFlight = true;
  canceled = false;
  const current = readState();
  writeTranscriptStep(sessionId, { type: "USER_INPUT", content: rawText });
  record({ event: "answering", knows: known(sessionId) });

  try {
    if (typedText.includes("WAIT_FOREVER")) {
      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: `call-wait-${id}`,
        title: "Run run_command",
        kind: "execute",
        status: "in_progress",
        rawInput: { CommandLine: "pnpm test" },
      });
      while (true) {
        const { readsSteering, finishes, onCancel } = readState();
        if (readsSteering || finishes || (canceled && onCancel === "reads"))
          readSteering(sessionId);
        if (finishes || (canceled && onCancel !== "hangs")) break;
        await changed.promise;
      }
      const stopReason = canceled ? "cancelled" : "end_turn";
      if (!canceled) replyWith(sessionId, `Read: ${known(sessionId).join(" | ")}`);
      send({ jsonrpc: "2.0", id, result: { stopReason } });
      endSteering(sessionId, stopReason);
      return;
    }

    // One step without tools. Steering that arrives now is read in another step, or not at all.
    if (typedText.includes("REPLY_SLOWLY")) {
      const thinking = "Which answer?";
      notify(sessionId, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: thinking },
      });
      let { saidAll } = readState();
      say(sessionId, saidAll ? "Here is the answer." : "Here is ");
      while (true) {
        const { finishes, saidAll: goesOn } = readState();
        if (!saidAll && (finishes || goesOn)) {
          say(sessionId, "the answer.");
          saidAll = true;
        }
        if (finishes) break;
        await changed.promise;
      }
      writeTranscriptStep(sessionId, {
        type: "PLANNER_RESPONSE",
        model: currentModel,
        thinking,
        content: "Here is the answer.",
      });
      if (readState().readsSteering) {
        readSteering(sessionId);
        replyWith(sessionId, " And I hurry.");
      }
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      endSteering(sessionId, "end_turn");
      return;
    }

    // Like the real program: in a terminal, with the shell that it finds on PATH.
    const [, command] = /RUN_COMMAND (.*)/.exec(typedText) ?? [];
    if (command) {
      const { spawnSync } = await import("node:child_process");
      const mac = process.platform === "darwin";
      const { stdout, status } = spawnSync(
        "script",
        mac
          ? ["-q", "/dev/null", "zsh", "-c", command]
          : ["-qec", 'bash -c "$FAKE_AGY_COMMAND"', "/dev/null"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          env: { ...process.env, FAKE_AGY_COMMAND: command },
        },
      );
      const reply = `Exit code ${status}: ${stdout}`;
      notify(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply },
      });
      writeTranscriptStep(sessionId, {
        type: "PLANNER_RESPONSE",
        model: currentModel,
        content: reply,
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (typedText.includes("CRASH_NOW")) {
      process.exit(1);
    }

    if (typedText.includes("ASK_INTERACTION")) {
      const answer = (await callClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "interaction_choice_1",
          title: "Pick a color",
          kind: "other",
        },
        options: [
          { optionId: "blue", name: "Blue", kind: "allow_once" },
          { optionId: "green", name: "Green", kind: "allow_once" },
        ],
      })) as { outcome?: { outcome?: string; optionId?: string } };
      const chosen = answer?.outcome?.optionId ?? "cancelled";
      const reply = `Picked: ${chosen}`;
      notify(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply },
      });
      writeTranscriptStep(sessionId, {
        type: "PLANNER_RESPONSE",
        model: currentModel,
        content: reply,
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (typedText.includes("CALL_CAKE_HTML")) {
      const callArgs = {
        command: "html.present",
        input: {
          id: "demo-visual",
          title: "Demo visual",
          html: "<!doctype html><html><body><p>Hello</p></body></html>",
          height: 140,
        },
      };
      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "mcp-call-1",
        title: "Run mcp_cake_cake",
        kind: "other",
        status: "in_progress",
        rawInput: { ...callArgs, toolSummary: "Present HTML" },
      });
      const mcpResult = await callCakeMcp("cake", callArgs);
      record({ event: "mcp_result", mcpResult });
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "mcp-call-1",
        status: "completed",
        rawOutput: "Presented",
      });
      const reply = "Shown visual.";
      notify(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply },
      });
      writeTranscriptStep(sessionId, {
        type: "PLANNER_RESPONSE",
        model: currentModel,
        content: reply,
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    if (typedText.includes("Fix the greeting")) {
      const greetingFile = join(activeCwd, "greeting.txt");
      if (!existsSync(greetingFile)) writeFileSync(greetingFile, "Helo\n");

      notify(sessionId, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Checking the greeting file." },
      });
      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "call-read-1",
        title: "Run view_file",
        kind: "read",
        status: "in_progress",
        rawInput: { AbsolutePath: greetingFile },
        locations: [{ path: greetingFile }],
      });
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-read-1",
        status: "completed",
        rawOutput: "Helo\n",
      });

      const editArgs = {
        TargetFile: greetingFile,
        TargetContent: "Helo",
        ReplacementContent: "Hello",
        StartLine: 1,
        EndLine: 1,
      };
      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "call-edit-1",
        title: "Run replace_file_content",
        kind: "edit",
        status: "pending",
        rawInput: editArgs,
        locations: [{ path: greetingFile, line: 1 }],
      });
      const permission = (await callClient("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "call-edit-1",
          title: "Run replace_file_content",
          kind: "edit",
          rawInput: editArgs,
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" },
        ],
      })) as { outcome?: { optionId?: string } };
      const allowed = permission.outcome?.optionId === "allow_once";
      if (allowed) writeFileSync(greetingFile, "Hello\n");
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-edit-1",
        status: allowed ? "completed" : "failed",
        rawOutput: allowed ? "Updated" : "Denied",
      });

      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "call-cmd-1",
        title: "Run run_command",
        kind: "execute",
        status: "in_progress",
        rawInput: { CommandLine: "echo ok" },
      });
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-cmd-1",
        status: "completed",
        rawOutput: { combinedOutput: "ok\n", exitCode: 0 },
      });

      notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "call-cmd-fail",
        title: "Run run_command",
        kind: "execute",
        status: "in_progress",
        rawInput: { CommandLine: "false" },
      });
      notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-cmd-fail",
        status: "completed",
        rawOutput: { combinedOutput: "exit 1", exitCode: 1 },
      });

      const reply = "The greeting now says **Hello**.";
      notify(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "The greeting now says " },
      });
      notify(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "**Hello**." },
      });
      notify(sessionId, {
        sessionUpdate: "usage_update",
        used: 4_000,
        size: 1_000_000,
      });

      writeTranscriptStep(sessionId, {
        type: "PLANNER_RESPONSE",
        model: currentModel,
        thinking: "Checking the greeting file.",
        tool_calls: [
          { name: "view_file", args: { AbsolutePath: greetingFile } },
          { name: "replace_file_content", args: editArgs },
          { name: "run_command", args: { CommandLine: "echo ok" } },
          { name: "run_command", args: { CommandLine: "false" } },
        ],
      });
      writeTranscriptStep(sessionId, { type: "VIEW_FILE", content: "Helo\n" });
      writeTranscriptStep(sessionId, { type: "REPLACE_FILE_CONTENT", content: "Updated" });
      writeTranscriptStep(sessionId, { type: "RUN_COMMAND", content: "ok\n" });
      writeTranscriptStep(sessionId, { type: "RUN_COMMAND", status: "ERROR", error: "exit 1" });
      writeTranscriptStep(sessionId, {
        type: "PLANNER_RESPONSE",
        model: currentModel,
        content: reply,
      });

      send({
        jsonrpc: "2.0",
        id,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 30, cachedReadTokens: 40, totalTokens: 190 },
        },
      });
      return;
    }

    if (current.quotaFailure) {
      writeDbErrorStep(
        sessionId,
        "Error 429, Message: Quota exceeded, Status: RESOURCE_EXHAUSTED, Details: [map[reason:QUOTA_EXHAUSTED]]",
      );
      notify(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Quota exceeded" },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    const reply = `Echo (${currentModel}/${currentThought ?? "none"}): ${typedText}`;
    notify(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: reply },
    });
    notify(sessionId, { sessionUpdate: "usage_update", used: 1_200, size: 1_000_000 });
    writeTranscriptStep(sessionId, {
      type: "PLANNER_RESPONSE",
      model: currentModel,
      content: reply,
    });
    send({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 50, outputTokens: 15, totalTokens: 65 },
      },
    });
  } finally {
    inFlight = false;
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  while (true) {
    const newline = buffer.indexOf("\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const msg = JSON.parse(line) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
    };
    if (msg.method === undefined && typeof msg.id === "number") {
      const resolve = pendingClientCalls.get(msg.id);
      if (resolve) {
        pendingClientCalls.delete(msg.id);
        resolve(msg.result);
      }
      continue;
    }
    const current = readState();
    const method = msg.method ?? "";
    const params = msg.params ?? {};
    const id = msg.id;

    if (method === "initialize" && id !== undefined) {
      record({ event: "initialize", params });
      if (current.hangInitialize) continue;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: 1,
          agentInfo: {
            name: "Antigravity ACP Server",
            version: current.handshakeVersion ?? current.version ?? "1.6.4",
          },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true, embeddedContext: true },
            mcpCapabilities: { http: true },
            sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, fork: {} },
            _meta: { antigravity: { tier: true, systemPrompt: { append: true }, turnUsage: true } },
          },
          authMethods: [
            { id: "oauth-personal", name: "Continue with Google" },
            { id: "gemini-api-key", name: "Gemini API key" },
          ],
        },
      });
    } else if (method === "authenticate" && id !== undefined) {
      record({ event: "authenticate", params });
      if (current.authUrlOnStdout) {
        process.stdout.write(
          "Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?state=x&redirect_uri=http://127.0.0.1:9999/&response_type=code\n",
        );
        continue;
      }
      if (current.signedIn === false) {
        send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: "No browser is available here (this is a remote (SSH) session).",
          },
        });
        continue;
      }
      send({
        jsonrpc: "2.0",
        id,
        result: {
          _meta: {
            antigravity: {
              tier: { name: current.tierName ?? "Google AI Pro", id: "g1-pro-tier" },
            },
          },
        },
      });
    } else if (method === "session/new" && id !== undefined) {
      activeSessionId = randomUUID();
      activeCwd = String(params.cwd ?? process.cwd());
      activeMcpServers = Array.isArray(params.mcpServers)
        ? (params.mcpServers as typeof activeMcpServers)
        : [];
      record({
        event: "session/new",
        sessionId: activeSessionId,
        cwd: activeCwd,
        meta: params._meta ?? null,
        mcpServerNames: activeMcpServers.map((s) => s.name),
      });
      ensureDb(activeSessionId).close();
      send({
        jsonrpc: "2.0",
        id,
        result: {
          sessionId: activeSessionId,
          configOptions: configOptions(),
        },
      });
      notify(activeSessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "plan", description: "Plan before editing" },
          { name: "compact", description: "Summarize conversation" },
          { name: "clear", description: "Start a new session" },
          { name: "logout", description: "Sign out" },
        ],
      });
    } else if (method === "session/resume" && id !== undefined) {
      activeSessionId = String(params.sessionId ?? "");
      activeCwd = String(params.cwd ?? process.cwd());
      activeMcpServers = Array.isArray(params.mcpServers)
        ? (params.mcpServers as typeof activeMcpServers)
        : [];
      record({
        event: "session/resume",
        sessionId: activeSessionId,
        cwd: activeCwd,
        meta: params._meta ?? null,
        mcpServerNames: activeMcpServers.map((s) => s.name),
      });
      send({
        jsonrpc: "2.0",
        id,
        result: {
          sessionId: activeSessionId,
          configOptions: configOptions(),
        },
      });
      notify(activeSessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "plan", description: "Plan before editing" },
          { name: "compact", description: "Summarize conversation" },
        ],
      });
    } else if (method === "session/set_config_option" && id !== undefined) {
      const configId = String(params.configId ?? "");
      const value = String(params.value ?? "");
      record({ event: "set_config_option", configId, value });
      if (configId === "model") {
        currentModel = value;
        const found = models.find((m) => m.value === value);
        currentThought = found?.def;
      } else if (configId === "thought_level") {
        currentThought = value;
      }
      send({ jsonrpc: "2.0", id, result: { configOptions: configOptions() } });
    } else if (method === "session/prompt" && id !== undefined) {
      void handlePrompt(id, params);
    } else if (method === "session/cancel") {
      record({ event: "cancel", params });
      record({ event: "cancel" });
      canceled = true;
      wake();
    } else if (method === "session/delete" && id !== undefined) {
      const target = String(params.sessionId ?? "");
      record({ event: "session/delete", sessionId: target });
      rmSync(join(appDataDir, "conversations", `${target}.db`), { force: true });
      rmSync(join(appDataDir, "brain", target), { recursive: true, force: true });
      send({ jsonrpc: "2.0", id, result: {} });
    } else if (method === "session/close" && id !== undefined) {
      record({ event: "session/close", sessionId: params.sessionId ?? null });
      send({ jsonrpc: "2.0", id, result: {} });
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method: ${method}` } });
    }
  }
});
