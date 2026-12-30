import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

export interface FakeCodexState {
  /** What `account/read` answers. */
  readonly account?: unknown;
  readonly version?: string;
  /** What `account/rateLimits/read` answers. Without it, the request fails. */
  readonly usage?: unknown;
  /** Never answers this method. */
  readonly silentOn?: string;
  /** Answers this method with an error. */
  readonly refuses?: string;
  /** Leaves every turn running until it is interrupted. */
  readonly keepsWorking?: boolean;
  /** Exits when this method arrives. */
  readonly crashesOn?: string;
  /** Is signed out from the second start on. */
  readonly signsOut?: boolean;
  /** Is too old to give a thread only the client's tools. */
  readonly alwaysOwnTools?: boolean;
  /** The MCP servers that the user configured for Codex. */
  readonly mcpServers?: readonly string[];
  /** Ignores a closed input and a polite request to stop, as does the helper it starts. */
  readonly stubborn?: boolean;
}

const record = (entry: Record<string, unknown>) =>
  appendFileSync(process.env.FAKE_CODEX_LOG!, `${JSON.stringify(entry)}\n`);
const state: FakeCodexState = JSON.parse(readFileSync(process.env.FAKE_CODEX_STATE!, "utf8"));
const again = readFileSync(process.env.FAKE_CODEX_LOG!, "utf8").includes('"start"');
const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);

record({
  event: "start",
  pid: process.pid,
  args: process.argv.slice(2),
  openaiApiKey: process.env.OPENAI_API_KEY ?? null,
});
if (state.stubborn) {
  process.on("SIGTERM", () => record({ event: "asked to stop" }));
  // test-time: process — Keep the intentionally unresponsive CLI alive until killed by its parent.
  setInterval(() => undefined, 1_000);
  const ignore = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const helper = spawn(process.execPath, ["-e", ignore], { stdio: "ignore" });
  record({ event: "start", pid: helper.pid });
}
process.stderr.write("signed in as ada@example.com\n");

const file = process.env.FAKE_CODEX_LOG! + ".thread";
interface Turn {
  id: string;
  status: string;
  items: object[];
}
const turns: Turn[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
// Codex reports a turn that it was working on when it ended as interrupted.
for (const turn of turns) if (turn.status === "inProgress") turn.status = "interrupted";
const threadId = "thread-1";
const save = () => writeFileSync(file, JSON.stringify(turns));
const notice = (method: string, params: object) =>
  send({ method, params: { threadId, turnId: turns.at(-1)?.id, ...params } });
function item(type: string, fields: object = {}, id = type) {
  const entry = { type, id: turns.length + "-" + id, ...fields };
  turns.at(-1)?.items.push(entry);
  notice("item/completed", { item: entry });
}
function finish(text?: string, status = text ? "completed" : "interrupted") {
  const turn = turns.at(-1)!;
  if (text) {
    const id = turns.length + "-agentMessage";
    notice("item/started", { item: { id, type: "agentMessage", text: "" } });
    notice("item/agentMessage/delta", { itemId: id, delta: "Partial reply" });
    item("agentMessage", { text, phase: "final_answer" });
  }
  turn.status = status;
  save();
  notice("turn/completed", { turn: { ...turn, items: [] } });
}
function image() {
  item("imageGeneration", {
    status: "completed",
    savedPath: "/images/boat.png",
    result: "iVBORw0KGgo=",
    revisedPrompt: "Red boat",
  });
  finish("Ready.");
}
const call = {
  tool: "cake",
  arguments: {
    command: "worktrees.reportReadiness",
    input: { readyToMerge: true, validationPassed: true, taskCompleted: true },
  },
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) {
    if (id === "cake-call") {
      record({ event: "answer", result });
      item(
        "dynamicToolCall",
        { ...call, ...result, status: result.success ? "completed" : "failed" },
        "cake",
      );
      image();
    }
    return;
  }
  record({ event: "request", method, params });
  if (method === state.crashesOn) process.exit(1);
  if (id === undefined || method === state.silentOn) return;
  if (method === state.refuses) return send({ id, error: { code: -32000, message: "refused" } });
  // Codex sends notices and its own requests between its answers.
  if (!state.version) send({ id, method: "attestation/generate", params: {} });
  send({ method: "account/updated", params: { authMode: "chatgpt" } });
  if (method === "initialize")
    send({ id, result: { userAgent: "cake/" + (state.version ?? "0.180.0") } });
  else if (method === "account/read")
    send({ id, result: state.signsOut && again ? { account: null } : state.account });
  else if (method === "account/rateLimits/read" && state.usage !== undefined)
    send({ id, result: state.usage });
  else if (method === "model/list")
    send({
      id,
      result: {
        data: [
          {
            model: "gpt-test",
            displayName: "GPT Test",
            isDefault: true,
            inputModalities: ["text", "image"],
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
            defaultReasoningEffort: "low",
          },
        ],
      },
    });
  else if (method === "config/read")
    send({
      id,
      result: {
        config: {
          mcp_servers: Object.fromEntries(
            (state.mcpServers ?? []).map((name) => [
              name,
              { command: name, env: { KEY: "secret" } },
            ]),
          ),
        },
      },
    });
  else if (method === "thread/start" || method === "thread/resume")
    send({
      id,
      result: {
        thread: { id: threadId, ephemeral: params.ephemeral === true },
        modelProvider: "openai",
        sandbox: { type: params.sandbox === "read-only" ? "readOnly" : "dangerFullAccess" },
        model: "gpt-test",
        reasoningEffort: "high",
        ...(state.alwaysOwnTools
          ? null
          : { isolatedDynamicTools: params.isolatedDynamicTools === true }),
      },
    });
  else if (method === "thread/turns/list") {
    const index = Number(params.cursor ?? 0);
    send({
      id,
      result: {
        data: turns.slice(index, index + 1),
        nextCursor: index + 1 < turns.length ? String(index + 1) : null,
      },
    });
  } else if (method === "thread/images/read") {
    send({ id, result: { result: "iVBORw0KGgo=" } });
  } else if (method === "turn/interrupt") {
    send({ id, result: {} });
    finish();
  } else if (method === "turn/steer") {
    send({ id, result: { turnId: turns.at(-1)?.id } });
    item("userMessage", { content: params.input, clientId: params.clientUserMessageId }, "steer");
    if (state.keepsWorking) return save();
    finish("Steered.");
  } else if (method === "turn/start" || method === "thread/compact/start") {
    const turn: Turn = { id: "turn-" + (turns.length + 1), status: "inProgress", items: [] };
    turns.push(turn);
    send({ id, result: method === "turn/start" ? { turn } : {} });
    notice("turn/started", { turn });
    if (method === "thread/compact/start") {
      item("contextCompaction");
      finish("Compacted.");
      return;
    }
    const text = params.input[0].text;
    if (text.endsWith("CRASH")) process.exit(1);
    item("userMessage", { content: params.input, clientId: params.clientUserMessageId });
    save();
    if (text.endsWith("WAIT") || state.keepsWorking) return;
    if (text.endsWith("SILENT")) return finish(undefined, "completed");
    if (text.endsWith("BREAK")) return finish(undefined, "failed");
    if (text.endsWith("FILE_ID")) {
      item("imageGeneration", { status: "completed", fileId: "file-image", result: "" });
      finish("Stored.");
      return;
    }
    if (text.endsWith("FAIL_IMAGE")) {
      item("imageGeneration", { status: "failed", result: "" });
      finish("No image.");
      return;
    }
    if (text.endsWith("REFUSE_IMAGE")) {
      item("imageGeneration", { status: "failed", result: "" });
      // Codex tells clients the reason only in what it sends back to the model.
      notice("rawResponseItem/completed", {
        item: {
          type: "function_call_output",
          output: `image generation failed: http 400 Bad Request: {"code":"moderation_blocked","user":"ada@example.com"}`,
        },
      });
      image();
      return;
    }
    if (text.endsWith("RUN_COMMAND")) {
      item("commandExecution", { command: "pwd", aggregatedOutput: "/project", exitCode: 0 });
      image();
      return;
    }
    if (text.endsWith("LIMIT")) {
      item("imageGeneration", {
        status: "failed",
        failure: { type: "usageLimitExceeded", limitId: "images", resetsAt: 1800000000 },
      });
      finish("No image.");
      return;
    }
    if (text.endsWith("TOOLS")) {
      item("futureUnrecognizedType", { unrelated: true });
      item("reasoning", { summary: ["Checking"], content: ["private"] });
      item("commandExecution", { command: "pwd", aggregatedOutput: "/project", exitCode: 0 });
      item("fileChange", { changes: [{ path: "greeting.txt", diff: "+Hello" }] });
      notice("thread/tokenUsage/updated", {
        tokenUsage: {
          last: { totalTokens: 450 },
          total: { totalTokens: 500, inputTokens: 420, cachedInputTokens: 20, outputTokens: 80 },
          modelContextWindow: 1000,
        },
      });
      const callId = turns.length + "-cake";
      notice("item/started", {
        item: { type: "dynamicToolCall", id: callId, ...call, status: "inProgress" },
      });
      send({
        id: "cake-call",
        method: "item/tool/call",
        params: { threadId, turnId: turn.id, callId, ...call },
      });
      return;
    }
    image();
  } else send({ id, error: { code: -32000, message: "refused for ada@example.com" } });
});
