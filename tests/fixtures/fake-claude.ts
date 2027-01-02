// A stand-in for the `claude` program. It speaks the Agent SDK's line protocol and writes the
// same transcript files, but has no model, network or credentials. Tests must use this: the real
// program is never run. Message shapes follow recordings of Claude Code 2.1.
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  watch,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";

export interface FakeClaudeState {
  version?: string;
  signedIn?: boolean;
  /** Leave out the tool-call ID that Claude Code passes to an MCP server, and give the
   * arguments in another order. */
  anonymousCalls?: boolean;
  /** Never report the calls to an MCP server as messages. */
  unseenCalls?: boolean;
  /** Save no stop reason with finished text. The SDK's types allow this for streamed blocks. */
  unsaidStops?: boolean;
  /** Fail to start, with this on stderr. */
  broken?: string;
  /** The account it reports, instead of a Max plan. */
  account?: AccountInfo;
  /** The account it reports outside the home directory, as a project's settings can cause. */
  projectAccount?: AccountInfo;
  /** How long it takes to start, in milliseconds. */
  startsAfter?: number;
  holdStart?: boolean;
  /** How long it takes to count its context, in milliseconds. */
  countsAfter?: number;
  /** Give the count only at the signal `count`, as it was when asked for, or refuse to count. Read
   * again for every count. */
  counts?: "late" | "never";
  /** Models that it offers besides its usual ones. */
  offers?: readonly {
    readonly value: string;
    readonly displayName: string;
    readonly supportedEffortLevels?: readonly string[];
  }[];
  /** A model that it no longer offers. */
  withdrawn?: string;
  /** The only effort that is allowed, as an organization can decide. */
  effortLimit?: string;
  /** Refuse to say what is in use, like a version that does not know the request. */
  silentAboutUse?: boolean;
  /** How long what a request writes to the prompt cache lasts, or that it does not say. */
  cacheLasts?: "5m" | "1h" | "unsaid";
  /** How many tokens it says its context has. */
  contextTokens?: number;
  /** The model's window. Read again for every turn, like the four below. */
  window?: number;
  /** Tokens that its own count of the context misses, as an estimate can. */
  uncounted?: number;
  /** The step of a long task at which it waits for the signal `step`. */
  waitsAt?: number;
  /** Hold a hook-stopped turn open for the user's interrupt. */
  waitForInterruptAfterHook?: boolean;
  /** Save no notes about the system prompt, tools and skills, or save them in another format. */
  requestNotes?: "none" | "unknown";
  /** Never answer when it is given settings. */
  ignoresSettings?: boolean;
  /** How long it takes to begin a turn, in milliseconds. A Stop before that cancels the message,
   * and no result follows. */
  beginsAfter?: number;
  /** What it does when it is interrupted, other than to stop at once: read the waiting messages
   * at that very moment, `listed` if it reports them as cancelled all the same. Or give no answer
   * and go on, or refuse. Read again for every interrupt. */
  onInterrupt?: "reads" | "reads-listed" | "hangs" | "refuses";
  /** Never say whether it is idle, like an older version. */
  silentAboutState?: boolean;
  /** Say nothing about when it reads a message, like an older version. */
  silentAboutReading?: boolean;
  /** What `/usage` attaches to its reply. Nothing without it, like a version that doesn't know. */
  usageReport?: Json;
  /** How long `/usage` takes, in milliseconds. */
  usageAfter?: number;
  /** Its plan is out: every message is refused. `resetsAt` is in seconds, as Claude Code says it.
   * Read again for every turn. */
  planLimit?: { type?: string; resetsAt?: number; silent?: boolean };
  /** A skill of the user's has taken the name `/usage`. */
  ownUsageSkill?: boolean;
}
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Fields = Record<string, any>;

const args = process.argv.slice(2);
const read = (path: string | undefined): FakeClaudeState =>
  path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
const state = read(process.env.FAKE_CLAUDE_STATE);
const version = state.version ?? "2.1.347";
const log = (entry: Fields) => {
  if (process.env.FAKE_CLAUDE_LOG)
    appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`);
};
if (args.includes("--version")) {
  log({ event: "version", apiKey: process.env.ANTHROPIC_API_KEY ?? null });
  console.log(`${version} (Claude Code)`);
  process.exit(0);
}
if (state.broken) {
  console.error(state.broken);
  process.exit(1);
}
/** The settings on the command line: a file's path or the settings themselves. */
const settingsArgument = () => {
  const inline = args.find((arg) => arg.startsWith("--settings="))?.slice("--settings=".length);
  const value = inline ?? (args.includes("--settings") ? args[args.indexOf("--settings") + 1] : "");
  return value
    ? (JSON.parse(existsSync(value) ? readFileSync(value, "utf8") : value) as Fields)
    : {};
};
const given = settingsArgument();
if (
  Object.keys(given).length &&
  args.some((arg) => arg.startsWith("--initialize-fields=") && arg.includes("settings"))
) {
  console.error("Error: --initialize-fields=settings cannot be used with --settings.");
  process.exit(1);
}

const option = (name: string) => {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const resumed = option("--resume");
const sessionId = resumed ?? option("--session-id") ?? randomUUID();
const saves = !args.includes("--no-session-persistence");
let model = option("--model") ?? "claude-opus-5-5";
let effort: Json = option("--effort") ?? null;
const cwd = realpathSync(process.cwd());
const projects = join(process.env.CLAUDE_CONFIG_DIR ?? "", "projects");
const directory = join(projects, cwd.replaceAll(/[^A-Za-z0-9]/g, "-"));
const transcript = join(directory, `${sessionId}.jsonl`);
/** The file being continued. A session forked into another directory stays where it was made. */
let file = transcript;
let parent: string | null = null;
/** The context it continues with: the messages since the latest compaction. */
let context: Fields[] = [];
if (resumed) {
  const found = readdirSync(projects)
    .map((name) => join(projects, name, `${resumed}.jsonl`))
    .find((path) => existsSync(path));
  if (!found) {
    console.error(`No conversation found with session ID: ${resumed}`);
    process.exit(1);
  }
  file = found;
  for (const line of readFileSync(found, "utf8").split("\n").filter(Boolean)) {
    const entry = JSON.parse(line);
    if (entry.uuid) parent = entry.uuid;
    if (entry.subtype === "compact_boundary") context = [];
    // Claude Code also saves copies of its requests, which have no ID.
    if (entry.uuid && entry.message) context.push(entry.message);
  }
  log({ event: "context", session: resumed, messages: context });
}

log({
  event: "start",
  args,
  cwd,
  pid: process.pid,
  apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  backgroundMcp: process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS ?? null,
  instructionFiles: !process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS,
  gitInstructions: !process.env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS,
});

/** What the model has in its context from the user, in order. */
const known: string[] = context.flatMap(({ role, content }) =>
  role === "user" ? plain(content) || [] : [],
);

const send = (message: Fields) => process.stdout.write(`${JSON.stringify(message)}\n`);
const save = (entry: Fields) => {
  if (!saves) return;
  mkdirSync(directory, { recursive: true });
  const uuid = entry.uuid ?? randomUUID();
  appendFileSync(
    file,
    `${JSON.stringify({
      parentUuid: parent,
      isSidechain: false,
      userType: "external",
      cwd,
      sessionId,
      version,
      timestamp: new Date().toISOString(),
      ...entry,
      uuid,
    })}\n`,
  );
  parent = uuid;
};

// Control requests, both ways.
const waiting = new Map<string, { resolve(value: Fields): void; reject(error: Error): void }>();
function ask(request: Fields, signal?: AbortSignal): Promise<Fields> {
  const request_id = randomUUID();
  send({ type: "control_request", request_id, request });
  return new Promise((resolve, reject) => {
    waiting.set(request_id, { resolve, reject });
    signal?.addEventListener("abort", () => {
      if (!waiting.delete(request_id)) return;
      send({ type: "control_cancel_request", request_id });
      reject(new Error("interrupted"));
    });
  });
}
let rpc = 0;
let connected: Promise<Fields> | undefined;
async function mcp(method: string, params: Fields, signal?: AbortSignal) {
  const id = (rpc += 1);
  const { mcp_response: response } = await ask(
    {
      subtype: "mcp_message",
      server_name: "cake",
      message: { jsonrpc: "2.0", id, method, params },
    },
    signal,
  );
  if (response.error) throw new Error(response.error.message);
  return response.result as Fields;
}
const connect = () =>
  (connected ??= (async () => {
    await mcp("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-code", version },
    });
    void ask({
      subtype: "mcp_message",
      server_name: "cake",
      message: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    const listed = await mcp("tools/list", {});
    log({ event: "tools", tools: listed.tools });
    return listed;
  })());

/** `from` tells which of Claude Code's settings hides it. The real program doesn't say. */
const everyCommand: {
  name: string;
  from?: "bundled" | "claude.ai";
  [key: string]: Json | undefined;
}[] = [
  { name: "compact", description: "Shorten the conversation", argumentHint: "", builtin: true },
  { name: "clear", description: "Start over", argumentHint: "", builtin: true },
  { name: "model", description: "Set the AI model", argumentHint: "<model>", builtin: true },
  { name: "agents", description: "(removed)", argumentHint: "", builtin: true },
  { name: "usage", description: "Show usage", argumentHint: "", builtin: !state.ownUsageSkill },
  {
    name: "schedule",
    description: "Schedule a cloud agent",
    argumentHint: "",
    builtin: true,
    from: "bundled",
  },
  { name: "docx", description: "Write Word files", argumentHint: "", from: "claude.ai" },
  { name: "review", description: "Review the current changes", argumentHint: "[path]" },
];
const skillsDirectory = join(cwd, ".claude", "skills");
/** The folders of skills, by what a command of theirs begins with. */
const skillFolders = new Map([["", skillsDirectory]]);
for (const arg of args.flatMap((value, index) =>
  value === "--plugin-dir" ? [args[index + 1]!] : (/^--plugin-dir=(.+)/.exec(value)?.[1] ?? []),
)) {
  const manifest = JSON.parse(readFileSync(join(arg, ".claude-plugin", "plugin.json"), "utf8"));
  skillFolders.set(`${manifest.name}:`, join(arg, "skills"));
}
/** The user's own skill: its text as the model gets it, without the header. */
function ownSkill(name: string, input = "") {
  const [, plugin = "", folder = ""] = /^([\w-]+:)?([\w-]+)$/.exec(name) ?? [];
  const parent = skillFolders.get(plugin);
  if (!parent || !folder) return undefined;
  const base = join(parent, folder);
  const path = join(base, "SKILL.md");
  if (!existsSync(path)) return undefined;
  const body = readFileSync(path, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
  return `Base directory for this skill: ${base}\n\n${body}${input ? `\n\nARGUMENTS: ${input}` : ""}`;
}
for (const [plugin, parent] of skillFolders)
  for (const name of existsSync(parent) ? readdirSync(parent) : [])
    everyCommand.push({
      name: `${plugin}${name}`,
      description: `${plugin && `(${plugin.slice(0, -1)}) `}Runs ${name}`,
      argumentHint: "",
    });
const flagSettings: Fields = {};
let commands = everyCommand;
/** Bundled skills go as soon as the setting arrives. Others were already read from disk. */
const listCommands = (reload: boolean) => {
  commands = commands.filter(
    ({ from }) =>
      !(from === "bundled" && flagSettings.disableBundledSkills) &&
      !(from === "claude.ai" && reload && flagSettings.syncClaudeAiSkills === false),
  );
  return commands.map(({ from: _, ...command }) => command);
};
const models = [
  {
    value: "default",
    displayName: "Default (recommended)",
    description: "Opus 5.5",
    resolvedModel: "claude-opus-5-5",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
  },
  {
    value: "opus",
    displayName: "Opus",
    description: "Best",
    resolvedModel: "claude-opus-5-5",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
  },
  { value: "haiku", displayName: "Haiku 4.5", description: "Fast" },
  ...(state.offers ?? []).map((offered) => ({
    description: "",
    supportsEffort: Boolean(offered.supportedEffortLevels),
    ...offered,
  })),
  // A company can offer its own models through the settings its launcher adds.
  ...(given.modelPicker?.options ?? []).map((offered: Fields) => ({
    value: offered.model,
    displayName: offered.label,
    description: "",
  })),
].filter(({ value }) => value !== state.withdrawn);
const home = process.env.HOME && existsSync(process.env.HOME) && realpathSync(process.env.HOME);
const account =
  state.signedIn === false
    ? { tokenSource: "none" }
    : ((cwd === home ? undefined : state.projectAccount) ??
      state.account ?? {
        tokenSource: "claude.ai",
        subscriptionType: "max",
        email: "ada@example.com",
      });

// One turn at a time.
interface Turn {
  readonly uuid: string;
  /** Everything that came with the message. */
  readonly given: string;
  /** Steering messages that a long task reads after its current step. */
  unread?: Fields[];
  readonly text: string;
  readonly controller: AbortController;
  readonly consumed: string[];
  steered?: (text: string) => void;
}
let turn: Turn | undefined;
let idle = Promise.withResolvers<void>();
function turnEnded() {
  idle.resolve();
  idle = Promise.withResolvers<void>();
}
const queued: Fields[] = [];
/** Every message ID it was given. It drops a second message with the same one without a word. */
const seen = new Set<string>();
/** The message whose turn has not begun, so that a Stop can still take it out. */
let beginning: string | undefined;
let cost = 0;
let turns = 0;
/** Whether the running turn reports what models used in this session. */
let modelsUsed = true;
const interruptedText = "[Request interrupted by user]";
const lasts = state.cacheLasts ?? "1h";
const cacheUsage = (written: number) => ({
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 1000,
  cache_creation_input_tokens: written,
  ...(lasts === "unsaid"
    ? {}
    : {
        cache_creation: {
          ephemeral_5m_input_tokens: lasts === "5m" ? written : 0,
          ephemeral_1h_input_tokens: lasts === "1h" ? written : 0,
        },
      }),
});
let usage = cacheUsage(200);

const assistantMessage = (id: string, block: Fields, stop_reason: Json = null) => ({
  id,
  type: "message",
  role: "assistant",
  model,
  content: [block],
  stop_reason,
  usage,
});
function assistant(id: string, block: Fields, extra: Fields = {}, stop: Json = null) {
  const uuid = randomUUID();
  const timestamp = new Date().toISOString();
  if (!extra.parent_tool_use_id)
    save({
      type: "assistant",
      uuid,
      timestamp,
      message: assistantMessage(id, block, stop),
      ...extra.saved,
    });
  const { saved: _, ...sent } = extra;
  send({
    type: "assistant",
    uuid,
    session_id: sessionId,
    parent_tool_use_id: null,
    timestamp,
    message: assistantMessage(id, block),
    ...sent,
  });
  return uuid;
}
const event = (value: Fields) =>
  send({
    type: "stream_event",
    uuid: randomUUID(),
    session_id: sessionId,
    parent_tool_use_id: null,
    event: value,
  });
// test-time: process — Pace SDK wire events and simulate caller-selected provider latency, never readiness.
const pause = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const messageId = () => `msg_${randomUUID().replaceAll("-", "").slice(0, 24)}`;

/** Streams blocks of one message, then sends each finished block, as Claude Code does. */
const say = (...blocks: Fields[]) => sayIn(messageId(), "end_turn", ...blocks);
async function sayIn(id: string, stop: string, ...blocks: Fields[]) {
  const own = ownTurn;
  event({ type: "message_start", message: { id, type: "message", role: "assistant", model } });
  for (const [index, block] of blocks.entries()) {
    const thinking = block.type === "thinking";
    const field = thinking ? "thinking" : "text";
    event({
      type: "content_block_start",
      index,
      content_block: { type: block.type, [field]: "" },
    });
    for (const word of String(block[field]).match(/\S+\s*/g) ?? []) {
      event({
        type: "content_block_delta",
        index,
        delta: { type: thinking ? "thinking_delta" : "text_delta", [field]: word },
      });
      // test-time: process — Pace each streamed word independently of the host renderer.
      await pause();
      own?.signal.throwIfAborted();
    }
    assistant(id, block, {}, state.unsaidStops ? null : stop);
    event({ type: "content_block_stop", index });
  }
  event({ type: "message_stop" });
}
const text = (value: string) => ({ type: "text", text: value });
const thinking = (value: string) => ({ type: "thinking", thinking: value, signature: "s" });

function result(id: string, content: Json, extra: Fields = {}, failed = false) {
  const uuid = randomUUID();
  const block = {
    type: "tool_result",
    tool_use_id: id,
    content,
    ...(failed ? { is_error: true } : {}),
  };
  const message = { role: "user", content: [block] };
  if (!extra.parent_tool_use_id)
    save({
      type: "user",
      uuid,
      message,
      ...(extra.tool_use_result ? { toolUseResult: extra.tool_use_result } : {}),
    });
  send({
    type: "user",
    uuid,
    session_id: sessionId,
    parent_tool_use_id: null,
    timestamp: new Date().toISOString(),
    message,
    ...extra,
  });
}
/** The host's hooks, as the initialize request names them. */
let preToolUse: { matcher?: string; hookCallbackIds: string[] }[] = [];
let postToolBatch: typeof preToolUse = [];

// How full the context is, as measured on Claude Code 2.1.358. It compacts 33,000 tokens below
// the window. If it may not, it refuses a request 23,000 tokens below it, without sending it.
let limits: FakeClaudeState = state;
const contextWindow = () => limits.window ?? 200_000;
let autoCompacts = true;
/** What a long task has put into the context. */
let used: number | undefined;
class HookStopped extends Error {}
class TooLong extends Error {}
function beforeRequest() {
  if (used === undefined) return;
  if (autoCompacts && used >= contextWindow() - 33_000) {
    compact("auto", used);
    used = 5_000;
  }
  if (used < contextWindow() - 23_000) return;
  const reason = "Prompt is too long";
  assistant(messageId(), text(reason), {
    error: "invalid_request",
    saved: { isApiErrorMessage: true, error: "invalid_request" },
  });
  throw new TooLong(reason);
}
/** What a subscription without usage left answers. */
function refuseForPlan({ type = "five_hour", resetsAt, silent }: Fields) {
  if (!silent)
    send({
      type: "rate_limit_event",
      uuid: randomUUID(),
      session_id: sessionId,
      rate_limit_info: { status: "rejected", rateLimitType: type, resetsAt },
    });
  const reason = "You’ve hit your limit";
  assistant(messageId(), text(reason), {
    error: "rate_limit",
    saved: { isApiErrorMessage: true, error: "rate_limit" },
  });
  throw new ApiError(reason);
}
/** All tools of a step have finished. A hook can end the turn before the next request. */
async function afterStep(call: Fields) {
  for (const callback_id of postToolBatch.flatMap(({ hookCallbackIds }) => hookCallbackIds)) {
    const answer = await ask({
      subtype: "hook_callback",
      callback_id,
      input: { hook_event_name: "PostToolBatch", tool_calls: [call] },
    });
    const context = answer.hookSpecificOutput?.additionalContext;
    if (context) {
      log({ event: "hook-context", context });
      save({
        type: "attachment",
        attachment: {
          type: "hook_additional_context",
          content: [context],
          hookName: "PostToolBatch",
          hookEvent: "PostToolBatch",
          toolUseID: call.tool_use_id,
        },
      });
    }
    if (answer.continue !== false) continue;
    if (limits.waitForInterruptAfterHook && turn) {
      const { signal } = turn.controller;
      log({ event: "hook-stopped" });
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
    }
    throw new HookStopped(String(answer.stopReason));
  }
  for (const message of turn?.unread?.splice(0) ?? []) fold(message);
  beforeRequest();
}
const lifecycle = (command_uuid: string, state: string) => {
  if (!limits.silentAboutReading)
    send({
      type: "command_lifecycle",
      command_uuid,
      state,
      uuid: randomUUID(),
      session_id: sessionId,
    });
};
const queueOperation = (operation: string, fields: Fields = {}) =>
  record({ type: "queue-operation", operation, timestamp: new Date().toISOString(), ...fields });
/** The running turn reads a steering message. */
function fold(message: Fields) {
  turn?.consumed.push(message.uuid);
  known.push(plain(message.message.content));
  save({
    type: "attachment",
    attachment: {
      type: "queued_command",
      prompt: message.message.content,
      source_uuid: message.uuid,
      commandMode: "prompt",
    },
  });
  queueOperation("remove", {
    reason: "absorbed_mid_turn",
    content: plain(message.message.content),
  });
  lifecycle(message.uuid, "started");
}
function compact(trigger: "auto" | "manual", preTokens: number) {
  log({ event: "compacted", trigger, session: sessionId });
  const before = parent;
  parent = null;
  save({
    type: "system",
    subtype: "compact_boundary",
    logicalParentUuid: before,
    compactMetadata: { trigger, preTokens },
  });
  send({
    type: "system",
    subtype: "compact_boundary",
    uuid: parent,
    session_id: sessionId,
    compact_metadata: { trigger, pre_tokens: preTokens },
  });
  const uuid = randomUUID();
  const message = {
    role: "user",
    content: "This session is being continued. Summary: greeting.",
  };
  save({ type: "user", uuid, message, isCompactSummary: true, isVisibleInTranscriptOnly: true });
  send({
    type: "user",
    uuid,
    message,
    isSynthetic: true,
    session_id: sessionId,
    parent_tool_use_id: null,
  });
}
/**
 * "Work in 4 steps of 50000 tokens": one tool call per step, whose result fills the context. It
 * goes on after the last step that the message says is done, as a model would. "Work aloud" says
 * something before each call, in the same message.
 */
async function longTask(current: Turn, steps: number, tokens: number, aloud: boolean) {
  current.unread = [];
  used ??= 5_000;
  const done = [...current.given.matchAll(/Step (\d+) is done/g)].map(([, step]) => Number(step));
  for (let step = Math.max(0, ...done) + 1; step <= steps; step += 1) {
    if (limits.waitsAt === step) {
      log({ event: "waiting", step });
      await Promise.race([
        signal("step"),
        new Promise((_, reject) =>
          current.controller.signal.addEventListener("abort", () =>
            reject(new Error("interrupted")),
          ),
        ),
      ]);
    }
    log({ event: "step", step, session: sessionId });
    used += tokens;
    const id = messageId();
    if (aloud) await sayIn(id, "tool_use", text(`Now I do step ${step}.`));
    await tool(
      "Bash",
      { command: `step ${step}` },
      `Step ${step} is done`,
      undefined,
      undefined,
      id,
    );
  }
  await say(text("All steps are done."));
}
/** Why a hook refuses this call, if one does. */
async function refusal(name: string, input: Fields, id: string) {
  for (const { matcher, hookCallbackIds } of preToolUse) {
    if (matcher && !new RegExp(`^(?:${matcher})$`).test(name)) continue;
    for (const callback_id of hookCallbackIds) {
      const { hookSpecificOutput: decision } = await ask({
        subtype: "hook_callback",
        callback_id,
        tool_use_id: id,
        input: { hook_event_name: "PreToolUse", tool_name: name, tool_input: input },
      });
      if (decision?.permissionDecision === "deny") return String(decision.permissionDecisionReason);
    }
  }
  return undefined;
}
/** A tool that Claude Code runs itself. */
async function tool(
  name: string,
  input: Fields,
  output: Json,
  report?: Fields,
  started?: (call: string) => void,
  message = messageId(),
) {
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  assistant(message, { type: "tool_use", id, name, input }, {}, "tool_use");
  const refused = await refusal(name, input, id);
  if (refused) {
    result(id, refused, {}, true);
    return id;
  }
  await pause();
  started?.(id);
  result(id, output, report ? { tool_use_result: report } : {});
  await afterStep({ tool_name: name, tool_input: input, tool_use_id: id, tool_response: output });
  return id;
}
/** The model runs a skill itself. Its text follows the result as a message that nobody wrote. */
async function useSkill(name: string) {
  const skill = ownSkill(name);
  const id = await tool("Skill", { skill: name }, skill ? `Launching skill: ${name}` : "Unknown");
  if (skill) {
    const uuid = randomUUID();
    const message = { role: "user", content: [text(skill)] };
    known.push(skill);
    save({ type: "user", uuid, isMeta: true, sourceToolUseID: id, message });
    send({
      type: "user",
      uuid,
      session_id: sessionId,
      parent_tool_use_id: null,
      isSynthetic: true,
      message,
    });
  }
  await say(text(`Used ${name}.`));
}
/** The same value with the keys of every object the other way round. */
const reordered = (value: Json): Json =>
  Array.isArray(value)
    ? value.map(reordered)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .toReversed()
            .map(([key, item]) => [key, reordered(item)]),
        )
      : value;
const cake = (command: string, input: Fields, turn: Turn) =>
  callHost("cake", { command, input }, turn);
async function callHost(name: string, call: Fields, { controller }: Turn): Promise<Fields> {
  await connect();
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  if (!state.unseenCalls)
    assistant(
      messageId(),
      { type: "tool_use", id, name: `mcp__cake__${name}`, input: call },
      {},
      "tool_use",
    );
  try {
    const answer = await mcp(
      "tools/call",
      {
        name,
        arguments: state.anonymousCalls ? reordered(call) : call,
        ...(state.anonymousCalls ? {} : { _meta: { "claudecode/toolUseId": id } }),
      },
      controller.signal,
    );
    const content = answer.content.map((block: Fields) =>
      block.type === "image"
        ? {
            type: "image",
            source: { type: "base64", media_type: block.mimeType, data: block.data },
          }
        : block,
    );
    result(id, content, {}, answer.isError === true);
    if (answer.isError) throw new Error(answer.content[0].text);
    return answer;
  } catch (error) {
    if (controller.signal.aborted) result(id, `${interruptedText} for tool use]`, {}, true);
    throw error;
  }
}

const visual = `<style>main{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:20px;
  font:14px/1.5 system-ui}section{padding:14px;border:1px solid #d9d3c7;border-radius:10px}
  b{display:block;font-size:24px}</style><main><section>Passed<b>128</b></section>
  <section>Failed<b>2</b></section><section>Skipped<b>5</b></section></main>`;
const counter = `<!doctype html><html><head><style>
  main{display:flex;align-items:center;gap:16px;padding:24px;font-family:var(--font-sans);color:var(--foreground)}
  button{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid var(--border)}
</style></head><body><main><button id="add">Add one</button><output id="count">Loading</output></main><script>
  const add=document.querySelector("#add"),count=document.querySelector("#count"),state=globalThis.cakeArtifact;
  state.subscribe(()=>{const now=state.getSnapshot();if(now.hydrated)count.textContent="Count "+now.value.count});
  add.onclick=()=>{const now=state.getSnapshot();return state.replace({count:now.value.count+1},now.version)};
</script></body></html>`;

const scripts: Record<string, (turn: Turn) => Promise<void>> = {
  async "Fix the greeting"() {
    await say(thinking("The greeting has a typo."), text("I’ll fix the typo first."));
    await tool("Read", { file_path: join(cwd, "greeting.txt") }, "1\tHelo");
    await tool(
      "Edit",
      { file_path: join(cwd, "greeting.txt"), old_string: "Helo", new_string: "Hello" },
      "The file has been updated.",
      {
        filePath: join(cwd, "greeting.txt"),
        structuredPatch: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-Helo", "+Hello"] },
        ],
      },
    );
    await tool("Bash", { command: "cat greeting.txt" }, "Hello");
    await say(text("The greeting now says **Hello**."));
  },
  async "Ask me where to deploy"(current) {
    const option = (label: string, description: string) => ({ value: label, label, description });
    const request = {
      protocol: "cake.request/v1",
      id: "deployment",
      title: "Deployment",
      responseSchema: { type: "object" },
      view: {
        type: "form",
        fields: [
          {
            id: "region",
            label: "Which region should this deploy to?",
            type: "select",
            options: [
              option("US East", "Closest to the database"),
              option("EU West", "Closest to most users"),
            ],
          },
          {
            id: "checks",
            label: "What should run afterwards?",
            type: "select",
            multiple: true,
            options: [
              option("Smoke tests", "About two minutes"),
              option("Load test", "About ten minutes"),
            ],
          },
        ],
      },
      fallback: { markdown: "Which region, and what should run afterwards?" },
    };
    const answer = await cake("interview.open", { request }, current);
    const { cancelled, value } = JSON.parse(answer.content[0].text);
    await say(
      text(
        cancelled
          ? "You skipped the questions."
          : `Answers: ${[value.region, ...value.checks].join(", ")}`,
      ),
    );
  },
  /** Claude Code's own question tool, which Cake no longer offers. Older conversations have it. */
  async "Ask with your own tool"() {
    const question = { question: "Which region?", header: "Region", options: [] };
    await tool("AskUserQuestion", { questions: [question] }, '{"Which region?":"EU West"}');
    await say(text("EU West it is."));
  },
  async "Show the test results"(current) {
    await cake(
      "html.present",
      { id: "test-results", title: "Test results", html: visual, height: 140 },
      current,
    );
    await say(text("Two tests failed."));
  },
  async "Build a counter"(current) {
    const candidate = await cake(
      "widgets.present",
      {
        widget: {
          id: "tap-counter",
          title: "Tap counter",
          language: "html",
          brief: "A counter that keeps its value.",
          source: counter,
          initialState: { count: 3 },
          fallback: { markdown: "A counter." },
        },
      },
      current,
    );
    if (!candidate.content.some((block: Fields) => block.type === "image"))
      throw new Error("Claude was not given a screenshot to check");
    const report = candidate.content.find((block: Fields) => block.type === "text");
    await cake("widgets.present", { accept: JSON.parse(report.text).candidate }, current);
    await say(text("The counter is ready."));
  },
  async "Send a subagent"() {
    const id = `toolu_${randomUUID().slice(0, 12)}`;
    const inner = `toolu_${randomUUID().slice(0, 12)}`;
    const input = { description: "Look around", prompt: "List the files" };
    assistant(messageId(), { type: "tool_use", id, name: "Agent", input }, {}, "tool_use");
    const nested = { parent_tool_use_id: id };
    const step = { type: "tool_use", id: inner, name: "Bash", input: { command: "ls" } };
    assistant(messageId(), step, nested);
    result(inner, "greeting.txt", nested);
    mkdirSync(join(file.replace(/\.jsonl$/, ""), "subagents"), { recursive: true });
    const lines = [
      { type: "assistant", message: assistantMessage("msg_inner", step) },
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: inner, content: "greeting.txt" }],
        },
      },
    ].map((line) => JSON.stringify({ ...line, uuid: randomUUID(), isSidechain: true }));
    appendFileSync(
      join(file.replace(/\.jsonl$/, ""), "subagents", "agent-a1.jsonl"),
      `${lines.join("\n")}\n`,
    );
    result(id, [text("One file")], { tool_use_result: { agentId: "a1" } });
    await say(text("There is one file."));
  },
  async "Keep working"(current) {
    await say(text("Working on it."));
    const id = `toolu_${randomUUID().slice(0, 12)}`;
    const input = { command: "sleep 60" };
    assistant(messageId(), { type: "tool_use", id, name: "Bash", input }, {}, "tool_use");
    const steered = await new Promise<string>((resolve, reject) => {
      current.steered = resolve;
      current.controller.signal.addEventListener("abort", () => {
        result(id, "[Request interrupted by user for tool use]", {}, true);
        reject(new Error("interrupted"));
      });
    });
    result(id, "done");
    await say(text(`Changed course: ${steered}`));
  },
  /** A long command. Claude reads a steering message when it has ended, at the signal `command`. */
  async "Run the long command"(current) {
    current.unread = [];
    const id = `toolu_${randomUUID().slice(0, 12)}`;
    const input = { command: "pnpm test" };
    assistant(messageId(), { type: "tool_use", id, name: "Bash", input }, {}, "tool_use");
    await Promise.race([
      signal("command"),
      new Promise((_, reject) => {
        current.controller.signal.addEventListener("abort", () => {
          result(id, "[Request interrupted by user for tool use]", {}, true);
          reject(new Error("interrupted"));
        });
      }),
    ]);
    result(id, "128 passed");
    await afterStep({
      tool_name: "Bash",
      tool_input: {},
      tool_use_id: id,
      tool_response: "128 passed",
    });
    // It streams slowly, so what Cake explains at length is only named.
    await say(text(`Read: ${known.map((said) => said.slice(0, 100)).join(" | ")}`));
  },
  /** A long file: its text is saved, but the call that writes it never finishes. */
  async "Write a long file"({ controller }) {
    const id = messageId();
    const block = text("I’ll write the new module now.");
    event({ type: "message_start", message: { id, type: "message", role: "assistant", model } });
    event({ type: "content_block_start", index: 0, content_block: text("") });
    event({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: block.text },
    });
    assistant(id, block);
    event({ type: "content_block_stop", index: 0 });
    const call = { type: "tool_use", id: `toolu_${randomUUID().slice(0, 12)}`, name: "Write" };
    event({ type: "content_block_start", index: 1, content_block: { ...call, input: {} } });
    event({
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: '{"file_path":"module.ts","content":"' },
    });
    await new Promise((_, reject) =>
      controller.signal.addEventListener("abort", () => reject(new Error("interrupted"))),
    );
  },
  /** The turn ends while an agent and a development server go on. */
  async "Start a background agent"() {
    backgroundTasks("local_agent", "local_bash");
    await say(text("Started."));
  },
  async "End the background agent"() {
    backgroundTasks("local_bash");
    await say(text("Ended."));
  },
  async "End the background command"() {
    backgroundTasks();
    await say(text("Ended."));
  },
  /** The turn ends while a test run goes on. */
  async "Leave a command"() {
    backgroundTasks("local_bash");
    await say(text("Left."));
  },
  /** Its only sign of life after the turn is the step it takes at the signal `step`. */
  async "Leave an agent that takes a step"() {
    backgroundTasks("local_agent");
    void signal("step").then(() =>
      send({
        type: "system",
        subtype: "task_progress",
        uuid: randomUUID(),
        session_id: sessionId,
        task_id: "local_agent",
        description: "Reading",
        usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 },
      }),
    );
    await say(text("Left."));
  },
  async "Leave an agent"() {
    void backgroundTask("agent", "local_agent");
    await say(text("Left."));
  },
  async "Leave the tests running"() {
    void backgroundTask("tests", "local_bash");
    await say(text("I’ll report when the tests finish."));
  },
  /** They end after Claude's last request has gone out and before it answers, so that it can't
   * know. The turn that reads their report begins at the signal `tests-begin`. */
  async "Leave the tests running, and say so too late"() {
    const reported = Promise.withResolvers<void>();
    void backgroundTask("tests", "local_bash", undefined, true, reported.resolve);
    await reported.promise;
    await say(text("I’ll report when the tests finish."));
  },
  /** They end while a tool runs, and Claude reads that with the tool's result. */
  async "Leave the tests running, and hear from them in this turn"() {
    backgroundTasks("local_bash");
    const id = `toolu_${randomUUID().slice(0, 12)}`;
    const input = { command: "pnpm lint" };
    assistant(messageId(), { type: "tool_use", id, name: "Bash", input }, {}, "tool_use");
    reportTask("local_bash", "completed");
    result(id, "No problems");
    await say(text("The tests passed."));
  },
  /** Both end at the signal `both`, while Claude is idle. Each report gets a turn of its own. */
  async "Leave two test runs"() {
    backgroundTasks("unit", "browser");
    void (async () => {
      const how = await signal("both");
      reportTask("unit", "completed", "browser");
      reportTask("browser", how === "limit" ? "stopped" : how);
      for (const name of ["unit", "browser"]) {
        await signal(`${name}-begin`);
        await takeOwnTurn(name);
      }
      rest();
    })();
    await say(text("Two test runs are going."));
  },
  /** Exits as soon as another message arrives, before it saves that one. */
  async "Crash when steered"(current) {
    // It listens from the start, because a message can arrive while it is still speaking.
    const steered = new Promise<string>((resolve) => {
      current.steered = resolve;
    });
    await say(text("Working on it."));
    await steered;
    process.exit(1);
  },
  async Crash() {
    const id = messageId();
    event({ type: "message_start", message: { id, type: "message", role: "assistant", model } });
    event({ type: "content_block_start", index: 0, content_block: text("") });
    event({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Half a sent" },
    });
    // test-time: process — Allow the OS pipe to carry the partial reply before killing this CLI mid-turn.
    await pause(80);
    process.exit(1);
  },
  async "Lose the sign-in"() {
    assistant(messageId(), text("Not logged in · Please run /login"), {
      error: "authentication_failed",
      saved: { isApiErrorMessage: true },
    });
    throw new Error("Not logged in · Please run /login");
  },
  async "Only read the cache"() {
    usage = cacheUsage(0);
    await say(text("Read."));
    usage = cacheUsage(200);
  },
  /** No model answers in the turn itself, so its result reports no use of one. */
  async "/compact"() {
    compact("manual", 1200);
    used = 400;
    modelsUsed = false;
  },
  /** Compacts by itself, and works on until the signal `step`. */
  async "Compact and go on"() {
    void compactLater();
    await signal("step");
    used = 700;
    await say(text("Done."));
  },
};

/** The host is still waiting for a count from before when it hears of the compaction. */
async function compactLater() {
  await signal("compact");
  compact("auto", 1200);
  used = 400;
}

function backgroundTasks(...types: string[]) {
  send({
    type: "system",
    subtype: "background_tasks_changed",
    uuid: randomUUID(),
    session_id: sessionId,
    tasks: types.map((task_type) => ({ task_id: task_type, task_type, description: task_type })),
  });
}

/** Waits until the test writes the signal `name`, and returns what it says. */
async function signal(name: string) {
  const path = join(process.env.CLAUDE_CONFIG_DIR ?? "", `signal-${name}`);
  return new Promise<string>((resolve, reject) => {
    const check = () => {
      if (!existsSync(path)) return;
      const value = readFileSync(path, "utf8");
      if (!value) return;
      watcher.close();
      resolve(value);
    };
    const watcher = watch(process.env.CLAUDE_CONFIG_DIR ?? ".", { persistent: false }, check);
    watcher.on("error", reject);
    check();
  });
}

/** Only hosts that ask for it are told. */
function sayState(next: "idle" | "running", again = false) {
  if (programState === next && !again) return;
  programState = next;
  if (process.env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS && !state.silentAboutState)
    send({
      type: "system",
      subtype: "session_state_changed",
      state: next,
      uuid: randomUUID(),
      session_id: sessionId,
    });
}
let programState: "idle" | "running" = "idle";
/** Claude Code keeps running while an agent does, but not for a command. */
let agentRuns = false;
/** Drops the report that a turn of Claude's own is about to read. */
let dropReport: (() => void) | undefined;
/** Nothing is left to do for now. Claude Code never says so before a turn that reads a report. */
const rest = (again = false) => {
  if (!turn && !ownTurn && !queued.length && !agentRuns && !dropReport) sayState("idle", again);
};

/**
 * A task that works on after the turn that started it. The signal `name` ends it, and says how:
 * `completed`, `failed`, `stopped`, `gone` if it leaves without a report, or `limit` if Claude
 * Code stops it at its time limit. Claude
 * then takes a turn by itself to read the report, unless the task was just stopped. That turn
 * begins at the signal `<name>-begin` if it is `late`, and the model answers in it at the signal
 * `<name>-answer`. The order of the events is that of Claude Code 2.1.358.
 */
async function backgroundTask(
  name: string,
  type: string,
  answer?: (own: Turn) => Promise<void>,
  late = false,
  reported?: () => void,
) {
  agentRuns = type === "local_agent";
  backgroundTasks(type);
  const stopped = Promise.withResolvers<string>();
  stopTask = () => stopped.resolve("stopped");
  const ended = await Promise.race([signal(name), stopped.promise]);
  agentRuns = false;
  if (ended === "gone") return backgroundTasks();
  reportTask(type, ended === "limit" ? "stopped" : ended);
  log({ event: "task-reported", name });
  reported?.();
  if (ended === "stopped") {
    // test-time: process — Model separate stop and idle messages from Claude Code.
    await pause(60);
    return rest(true);
  }
  const dropped = new Promise<"dropped">((resolve) => {
    dropReport = () => resolve("dropped");
  });
  // The two are separate messages, and nothing says how soon the second one follows.
  const begins = (async () => {
    // test-time: process — Model the CLI gap between the task report and the turn that consumes it.
    await (late ? signal(`${name}-begin`) : pause(100));
    while (turn || ownTurn) await idle.promise;
  })();
  const next = await Promise.race([begins, dropped]);
  dropReport = undefined;
  if (next === "dropped") return rest(true);
  await takeOwnTurn(name, answer);
  rest();
}
/** The model answers at the signal `<name>-answer`. */
async function takeOwnTurn(
  name: string,
  answer = async (_: Turn) => say(text(`Read the report of the ${name}.`)),
) {
  const controller = new AbortController();
  ownTurn = controller;
  const aborted = new Promise((_, reject) =>
    controller.signal.addEventListener("abort", () => reject(new Error("interrupted"))),
  );
  sayState("running");
  startTurn();
  let broken = {};
  try {
    const current = { uuid: "", given: "", text: "", consumed: [], controller };
    await Promise.race([signal(`${name}-answer`), aborted]);
    const { planLimit } = read(process.env.FAKE_CLAUDE_STATE);
    if (planLimit) refuseForPlan(planLimit);
    await Promise.race([answer(current), aborted]);
  } catch (error) {
    broken =
      error instanceof ApiError
        ? { is_error: true, result: error.message, terminal_reason: "api_error" }
        : {
            subtype: "error_during_execution",
            is_error: true,
            errors: ["Request was aborted."],
            terminal_reason: "aborted_tools",
          };
  }
  ownTurn = undefined;
  turnEnded();
  endTurn({ origin: { kind: "task-notification" }, ...broken });
}
/** A task leaves the list right after its report. */
function reportTask(type: string, status: string, ...left: string[]) {
  send({
    type: "system",
    subtype: "task_notification",
    uuid: randomUUID(),
    session_id: sessionId,
    task_id: type,
    status,
    output_file: "",
    summary: `Task ${status}`,
  });
  backgroundTasks(...left);
}
/**
 * The turn ends while exactly these commands go on. Each new one gets the file for its output,
 * which the test writes. `file` is another one that it names instead. One with a `task` is an agent.
 */
async function leaveJobs(
  jobs: readonly {
    id: string;
    description?: string;
    command?: string;
    task?: string;
    file?: string;
  }[],
) {
  const directory = join(realpathSync(process.env.CLAUDE_CONFIG_DIR ?? ""), "jobs", sessionId);
  mkdirSync(join(directory, "tasks"), { recursive: true });
  send({
    type: "system",
    subtype: "background_tasks_changed",
    uuid: randomUUID(),
    session_id: sessionId,
    tasks: jobs.map(({ id, description, command = id, task }) => ({
      task_id: id,
      task_type: task ? "local_agent" : "local_bash",
      description: description ?? command,
    })),
  });
  for (const { id, description, command = id, task, file } of jobs) {
    const start = (call: string) =>
      send({
        type: "system",
        subtype: "task_started",
        uuid: randomUUID(),
        session_id: sessionId,
        task_id: id,
        tool_use_id: call,
        task_type: task ? "local_agent" : "local_bash",
        description: description ?? command,
        is_backgrounded: true,
        ...(task ? { prompt: task } : null),
      });
    const own = join(directory, "tasks", `${id}.output`);
    if (existsSync(own)) continue;
    appendFileSync(own, "");
    const shared = { ...(description ? { description } : null), run_in_background: true };
    if (task) {
      const report = { isAsync: true, status: "async_launched", agentId: id, prompt: task };
      await tool("Agent", { ...shared, prompt: task }, "Launched.", report, start);
      continue;
    }
    const report = {
      stdout: "",
      stderr: "",
      backgroundTaskId: id,
      backgroundOutputPath: file ?? own,
    };
    const running = `Command running in background with ID: ${id}.`;
    await tool("Bash", { ...shared, command }, running, report, start);
  }
  await say(text("Left them running."));
}
/** Really runs the command, in the shell that Claude Code 2.1.358 would take. */
async function runInShell({ command, background }: Fields) {
  const { spawn } = await import("node:child_process");
  const shell = flagSettings.env?.CLAUDE_CODE_SHELL ?? "/bin/sh";
  const child = spawn(shell, ["-c", command], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  const ended = new Promise<string>((resolve) =>
    child.once("close", (code) => resolve(code ? `Exit code ${code}\n${output}` : output)),
  );
  if (!background) {
    await tool("Bash", { command, timeout: 600_000 }, await ended);
    return say(text(await ended));
  }
  const input = { command, run_in_background: true };
  backgroundTasks("local_bash");
  await tool("Bash", input, "Command running in background with ID: shell.");
  void (async () => {
    const report = await ended;
    while (turn) await idle.promise;
    reportTask("local_bash", report.startsWith("Exit code") ? "failed" : "completed");
    await takeOwnTurn("shell", () => say(text(report)));
    rest();
  })();
  await say(text("Started."));
}
class ApiError extends Error {}
/** What still happens between a turn's result and the moment that Claude Code is idle. */
let beforeRest: (() => Promise<unknown>) | undefined;
/** Ends the background task, as the `stop_task` request does. */
let stopTask: (() => void) | undefined;
/** A turn that Claude takes by itself. An interrupt aborts it. */
let ownTurn: AbortController | undefined;

/** Repairs a merge batch until the plan's limit ends the turn, with edits that it never commits. */
async function repairBatch(current: Turn) {
  writeFileSync(join(cwd, "repair.txt"), "not committed\n");
  await cake("worktrees.runMergeCommand", { sessions: [], command: "echo compared" }, current);
  await signal("limit");
  refuseForPlan({});
}

/** A delegated worktree task: change a file, commit it, and tell Cake it is ready. */
async function finishTask(current: Turn) {
  const { execFileSync } = await import("node:child_process");
  const git = (...command: string[]) => execFileSync("git", command, { cwd, encoding: "utf8" });
  const steered = Promise.withResolvers<string>();
  if (current.text.includes("LEAVE THE STEERED TESTS")) current.steered = steered.resolve;
  const [, agent] = /LEAVE THE AGENT (\w+)/.exec(current.text) ?? [];
  if (agent) {
    await signal(`${agent}-start`);
    void backgroundTask(agent, "local_agent");
  }
  await tool("Write", { file_path: join(cwd, "feature.txt"), content: "done\n" }, "Written");
  const commit = () => {
    appendFileSync(join(cwd, "feature.txt"), "done\n");
    git("add", "feature.txt");
    git("commit", "-m", "Claude's change");
  };
  commit();
  await tool("Bash", { command: "git commit" }, git("log", "-1", "--format=%s"));
  // Where a merge queue runs the final checks, agents don't claim that they did.
  const claim = current.text.includes("CHECKED BY CAKE") ? null : { validationPassed: true };
  const ready = { readyToMerge: true, taskCompleted: true, ...claim };
  const declare = (by: Turn) => cake("worktrees.reportReadiness", ready, by);
  const [, pace, tests] =
    /LEAVE THE (SLOW|STEERED|LATE|QUICK|SETTLING|CHAINED|FIXED) TESTS (\w+)/.exec(current.text) ??
    [];
  if (tests) {
    const readReport = async (own: Turn) => {
      try {
        await declare(own);
        own.controller.signal.throwIfAborted();
        await say(text(`The ${tests} tests pass, and the change is ready.`));
      } catch (error) {
        own.controller.signal.throwIfAborted();
        await say(text(`Refused: ${(error as Error).message}`));
      }
      // The turn goes on until the test has looked, or stopped it.
      const end = await signal(`${tests}-end`);
      if (end === "crash") process.exit(1);
      if (end === "fail") throw new ApiError("API Error: 500 Internal server error");
      if (end === "interrupt") throw new Error("interrupted");
    };
    // Claude's first turn of its own leaves another command. The second one moves a command to the
    // background too, reads its report between two steps, and only then declares readiness. If the
    // work is `FIXED`, the first one declares it too, and the second one commits a fix after that.
    const runMore = async (first: Turn) => {
      if (pace === "FIXED") await declare(first);
      void backgroundTask(`${tests}Again`, "local_bash", async (own) => {
        if (pace === "FIXED") commit();
        backgroundTasks("local_bash");
        await tool("Bash", { command: "pnpm lint" }, "Moved to the background");
        reportTask("local_bash", "completed");
        await readReport(own);
      });
      await say(text(`The ${tests} tests passed; more of them are running.`));
    };
    const more = pace === "CHAINED" || pace === "FIXED";
    const late = pace !== "SLOW" && pace !== "STEERED" && !more;
    // Another message joins the turn before it ends.
    if (pace === "STEERED") await steered.promise;
    const reported = Promise.withResolvers<void>();
    void backgroundTask(tests, "local_bash", more ? runMore : readReport, late, reported.resolve);
    await say(text(`The ${tests} tests are running; I’ll continue when they finish.`));
    // They end after Claude's last words but within its turn, so only another turn can tell it.
    if (pace === "QUICK") await reported.promise;
    // Or once the turn has its result, and before Claude Code is idle.
    if (pace === "SETTLING") beforeRest = () => reported.promise;
    return;
  }
  await declare(current);
  const [, server] = /LEAVE THE SERVER (\w+)/.exec(current.text) ?? [];
  if (!server) return say(text("The change is committed and checked."));
  const readEnd = () => say(text(`The change is ready. The ${server} server has ended.`));
  void backgroundTask(server, "local_bash", readEnd, true);
  await say(text(`The change is checked, and the ${server} server is running.`));
}

function plain(content: Json) {
  return typeof content === "string"
    ? content
    : ((content as Fields[])
        .filter((block) => block.type === "text")
        .map((block) => block.text as string)
        .at(-1) ?? "");
}

/** Lines about the conversation that are not part of it. The real program writes many. */
const record = (entry: Fields) => {
  if (!saves) return;
  mkdirSync(directory, { recursive: true });
  appendFileSync(file, `${JSON.stringify({ sessionId, ...entry })}\n`);
};
const skills = {
  "release-notes": "Write release notes from the changes merged since the last tag.",
  triage: "Sort new issues by area.\nUse it when the user mentions the inbox.",
};
const tools = {
  Bash: `Executes a bash command and returns its output. ${"Prefer absolute paths. ".repeat(30)}`,
  Edit: `Replaces text in a file. ${"Read the file first. ".repeat(10)}`,
  mcp__cake__cake: "Cake controls: {command,input}.",
};
const agentsFile = "Use pnpm in this project.";
let customPrompt: readonly string[] = [];
/** What the real program notes before its first request. */
function noteRequest() {
  if (state.requestNotes === "none") return;
  const note = (type: string, fields: Fields) =>
    save({
      type: "attachment",
      attachment: state.requestNotes === "unknown" ? { type, v2: fields } : { type, ...fields },
    });
  note("deferred_tools_delta", {
    addedNames: ["CronCreate", "WebSearch"],
    addedLines: ["CronCreate", "WebSearch: Searches the web."],
    removedNames: [],
  });
  note("agent_listing_delta", {
    addedTypes: ["Explore"],
    addedLines: ["- Explore: Searches the project."],
    removedTypes: [],
  });
  note("skill_listing", {
    content: Object.entries(skills)
      .map(([name, description]) => `- ${name}: ${description}`)
      .join("\n"),
    skillCount: 2,
    isInitial: true,
    names: Object.keys(skills),
  });
  note("instructions", {
    files: [
      { path: "/home/ada/.claude/CLAUDE.md", type: "User", content: "Be brief." },
      { path: join(cwd, "AGENTS.md"), type: "Project", content: agentsFile },
    ],
  });
  note("prompt_snapshot", { systemPrompt: customPrompt });
  note("prompt_snapshot", {
    systemPrompt: customPrompt,
    tools: Object.entries(tools).map(([name, description]) => ({ name, description })),
    cliPrefix: "You are Claude Code.",
  });
}
/** The sizes that the real program reports, and the details that it leaves out. */
function contextUsage(total: number) {
  const part = (percent: number) => Math.round((total * percent) / 100);
  const used = {
    system_prompt: ["System prompt", part(22)],
    system_tools: ["System tools", part(45)],
    mcp_tools: ["MCP tools", part(3)],
    memory_files: ["Memory files", part(6)],
    skills: ["Skills", part(14)],
  } as const;
  const rest = total - Object.values(used).reduce((sum, [, tokens]) => sum + tokens, 0);
  return {
    categories: [
      ...Object.entries(used).map(([id, [name, tokens]]) => ({ id, name, tokens, kind: "used" })),
      { id: "messages", name: "Messages", tokens: rest, kind: "used" },
      {
        id: "system_tools_deferred",
        name: "System tools (deferred)",
        tokens: 4048,
        kind: "deferred",
      },
      { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33000, kind: "buffer" },
      { id: "free_space", name: "Free space", tokens: 200000 - total, kind: "free" },
    ],
    mcpTools: [
      { name: "mcp__cake__cake", serverName: "cake", tokens: part(3), isLoaded: true },
      { name: "mcp__slow__crawl", serverName: "slow", tokens: 0, isLoaded: false },
    ],
    memoryFiles: [{ path: "/home/ada/.claude/CLAUDE.md", type: "User", tokens: part(6) }],
    skills: {
      totalSkills: 2,
      includedSkills: 2,
      tokens: part(14),
      skillFrontmatter: [
        { name: "triage", source: "built-in", tokens: part(4) },
        {
          name: "release-notes",
          source: "userSettings",
          path: "/home/ada/.claude/skills/release-notes/SKILL.md",
          tokens: part(10),
        },
      ],
    },
  };
}
let noted = resumed !== undefined;
function read_(message: Fields) {
  const [, name = "", input] =
    /^\/([\w:-]+)(?: ([\s\S]+))?$/.exec(plain(message.message.content)) ?? [];
  const skill = name && ownSkill(name, input);
  if (skill) {
    // Neither of these is streamed. Only the transcript tells what the command became.
    known.push(skill);
    const tags = `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>${input ? `\n<command-args>${input}</command-args>` : ""}`;
    save({ type: "user", uuid: message.uuid, message: { role: "user", content: tags } });
    save({ type: "user", isMeta: true, message: { role: "user", content: [text(skill)] } });
  } else {
    known.push(plain(message.message.content));
    save({ type: "user", uuid: message.uuid, message: message.message });
  }
  save({ type: "attachment", attachment: { type: "environment" } });
  if (!noted) noteRequest();
  noted = true;
  // A copy of what was sent to the model. It looks like a message, but has no place of its own.
  record({ type: "api-request-blob", hash: "0", message: message.message });
  record({ type: "last-prompt", lastPrompt: plain(message.message.content), leafUuid: parent });
}
async function run(message: Fields) {
  sayState("running");
  queueOperation("dequeue");
  // Claude Code answers this itself: no model, no cost and nothing saved.
  if (plain(message.message.content) === "/usage" && !state.ownUsageSkill) {
    await pause(state.usageAfter);
    send({
      type: "assistant",
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        id: randomUUID(),
        type: "message",
        role: "assistant",
        model: "<synthetic>",
        content: [{ type: "text", text: "Current session: 15% used" }],
      },
      ...(state.usageReport === undefined ? null : { usage_report: state.usageReport }),
    });
    endTurn({ num_turns: 0, duration_api_ms: 0, total_cost_usd: 0, modelUsage: {} });
    rest();
    return;
  }
  // Only the transcript gets it. The model reads it with the next message.
  if (message.shouldQuery === false) {
    lifecycle(message.uuid, "started");
    read_(message);
    endTurn({
      result: "",
      num_turns: 0,
      terminal_reason: undefined,
      modelUsage: {},
      user_message_uuids: [message.uuid],
    });
    lifecycle(message.uuid, "completed");
    const next = queued.shift();
    if (next) void run(next);
    else rest();
    return;
  }
  const current: Turn = {
    uuid: message.uuid,
    text: plain(message.message.content),
    given: JSON.stringify(message.message.content),
    controller: new AbortController(),
    consumed: [message.uuid],
  };
  turn = current;
  limits = read(process.env.FAKE_CLAUDE_STATE);
  if (limits.beginsAfter) {
    beginning = message.uuid;
    await pause(limits.beginsAfter);
    beginning = undefined;
    if (current.controller.signal.aborted) {
      turn = undefined;
      turnEnded();
      const next = queued.shift();
      if (next) void run(next);
      else rest();
      return;
    }
  }
  lifecycle(message.uuid, "started");
  startTurn();
  const script = scripts[current.text];
  const [, aloud, steps, stepTokens] =
    /^Work( aloud)? in (\d+) steps of (\d+) tokens$/.exec(current.text) ?? [];
  const [, characters, times] = /^Read (\d+) characters (\d+) times$/.exec(current.text) ?? [];
  // Another agent's request comes after a header that says who sent it.
  const [, called] =
    /^(?:<cake-session-message>.*<\/cake-session-message>\n\n)?Call (\{.*)$/s.exec(current.text) ??
    [];
  const [, held] = /^Fill up to (\d+) tokens$/.exec(current.text) ?? [];
  const images = Array.isArray(message.message.content)
    ? message.message.content.filter((block: Fields) => block.type === "image").length
    : 0;
  // The real program saves a message when it starts to answer, so a crash can lose it.
  if (current.text !== "Crash") read_(message);
  log({ event: "answering", knows: [...known] });
  let failure: Error | undefined;
  try {
    if (held) used = Number(held);
    if (limits.planLimit) refuseForPlan(limits.planLimit);
    beforeRequest();
    if (script) await script(current);
    else if (steps) await longTask(current, Number(steps), Number(stepTokens), Boolean(aloud));
    else if (characters) {
      for (let time = 0; time < Number(times); time += 1)
        await tool("Bash", { command: "cat log.txt" }, "x".repeat(Number(characters)));
      await say(text("Read it."));
    } else if (current.text.includes("FINISH THE TASK")) await finishTask(current);
    else if (current.text.includes("Cake gave you a merge batch whose check failed"))
      await repairBatch(current);
    else if (current.text.includes("The user opened "))
      await say(text("Both dates work. Which one do you want?"));
    else if (called) {
      const { command, input } = JSON.parse(called);
      const answer = await cake(command, input ?? {}, current);
      await say(text(answer.content.map((block: Fields) => block.text ?? "").join("")));
    } else if (/^(Build this|The files already hold)/.test(current.text)) {
      const { brief, revisionInstructions } = JSON.parse(
        current.text.split("\n\n").slice(1).join("\n\n"),
      );
      const words = revisionInstructions ?? brief;
      if (words.includes("Take long"))
        await Promise.race([
          signal("build"),
          new Promise((_, reject) =>
            current.controller.signal.addEventListener("abort", () => reject(new Error("Stopped"))),
          ),
        ]);
      const body = `<h1>${words}</h1>`;
      await callHost(
        "write",
        {
          path: "widget/widget.html",
          content: current.text.includes('"fallback"')
            ? `<!doctype html><html><body>${body}</body></html>`
            : body,
        },
        current,
      );
      await say(text("Written."));
    } else if (current.text.startsWith("The screenshot shows"))
      await say(text(images ? "ACCEPT_CURRENT" : "No picture"));
    else if (current.text.startsWith("Use the skill "))
      await useSkill(current.text.slice("Use the skill ".length));
    else if (current.text.startsWith("Leave jobs "))
      await leaveJobs(JSON.parse(current.text.slice("Leave jobs ".length)));
    else if (current.text.startsWith("Run in the shell "))
      await runInShell(JSON.parse(current.text.slice("Run in the shell ".length)));
    else await say(text(images ? `Saw ${images} image` : `Echo: ${current.text}`));
  } catch (error) {
    failure = error as Error;
  }
  const stopped = current.controller.signal.aborted;
  if (stopped) save({ type: "user", message: { role: "user", content: [text(interruptedText)] } });
  queued.unshift(...(current.unread?.splice(0) ?? []));
  turn = undefined;
  turnEnded();
  endTurn({
    ...(failure instanceof HookStopped
      ? { result: "", terminal_reason: "hook_stopped" }
      : failure && stopped
        ? {
            subtype: "error_during_execution",
            is_error: true,
            errors: ["Request was aborted."],
            terminal_reason: "aborted_tools",
          }
        : {
            is_error: failure !== undefined,
            result: failure?.message ?? "done",
            terminal_reason:
              failure instanceof TooLong ? "blocking_limit" : failure ? "api_error" : "completed",
          }),
    user_message_uuid: current.consumed.at(-1),
    user_message_uuids: current.consumed,
  });
  for (const uuid of current.consumed) lifecycle(uuid, stopped ? "cancelled" : "completed");
  await beforeRest?.();
  beforeRest = undefined;
  const next = queued.shift();
  if (next) void run(next);
  else rest();
}

/** What Claude Code sends before anything else in a turn, also in one that it takes by itself. */
function startTurn() {
  modelsUsed = true;
  turns += 1;
  cost += 0.01;
  send({
    type: "system",
    subtype: "init",
    uuid: randomUUID(),
    session_id: sessionId,
    model,
    claude_code_version: version,
    capabilities: [
      "interrupt_receipt_v1",
      "interrupt_cancel_queued_v1",
      ...(limits.silentAboutReading ? [] : ["msg_lifecycle_v1"]),
    ],
    cwd,
    tools: [],
    mcp_servers: [],
    slash_commands: [],
    permissionMode: "bypassPermissions",
    apiKeySource: "none",
    output_style: "default",
    skills: [],
    plugins: [],
  });
}
function endTurn(extra: Fields) {
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "done",
    terminal_reason: "completed",
    uuid: randomUUID(),
    session_id: sessionId,
    duration_ms: 10,
    duration_api_ms: 5,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: cost,
    usage,
    modelUsage: !modelsUsed
      ? {}
      : {
          [model]: {
            inputTokens: 100 * turns,
            outputTokens: 20 * turns,
            cacheReadInputTokens: 50 * turns,
            cacheCreationInputTokens: 10 * turns,
            webSearchRequests: 0,
            costUSD: cost,
            contextWindow: 200000,
            maxOutputTokens: 32000,
          },
        },
    permission_denials: [],
    queued_turn_count: queued.length,
    ...extra,
  });
}

function control(request_id: string, request: Fields): Fields | undefined {
  log({ event: "control", request });
  switch (request.subtype) {
    case "initialize":
      preToolUse = request.hooks?.PreToolUse ?? [];
      postToolBatch = request.hooks?.PostToolBatch ?? [];
      customPrompt = request.systemPrompt ?? [];
      return {
        commands: listCommands(false),
        agents: [],
        output_style: "default",
        available_output_styles: ["default"],
        models,
        account,
        claude_code_version: version,
        ...(request.settings ? { settings_applied: true } : {}),
      };
    case "interrupt": {
      const { onInterrupt } = read(process.env.FAKE_CLAUDE_STATE);
      const listed: string[] = [];
      if (onInterrupt?.startsWith("reads"))
        for (const message of turn?.unread?.splice(0) ?? []) {
          fold(message);
          if (onInterrupt === "reads-listed") listed.push(message.uuid);
        }
      if (!request.cancel_queued)
        return { still_queued: [...(turn?.unread ?? []), ...queued].map(({ uuid }) => uuid) };
      const dropped = [...(turn?.unread?.splice(0) ?? []), ...queued.splice(0)].map(
        ({ uuid }) => uuid,
      );
      for (const _ of dropped) queueOperation("remove", { reason: "cleared_on_cancel" });
      dropReport?.();
      if (beginning) dropped.unshift(beginning);
      for (const uuid of dropped) lifecycle(uuid, "cancelled");
      return { still_queued: [], cancelled: [...listed, ...dropped] };
    }
    case "stop_task":
      stopTask?.();
      return {};
    case "cancel_async_message": {
      const from = [turn?.unread ?? [], queued].find((list) =>
        list.some(({ uuid }) => uuid === request.message_uuid),
      );
      const at = from?.findIndex(({ uuid }) => uuid === request.message_uuid) ?? -1;
      if (!from || at < 0) return { cancelled: false };
      from.splice(at, 1);
      queueOperation("remove");
      lifecycle(request.message_uuid, "cancelled");
      return { cancelled: true };
    }
    case "set_model":
      model = request.model ?? "claude-opus-5-5";
      return {};
    case "apply_flag_settings":
      if ("effortLevel" in request.settings) effort = request.settings.effortLevel;
      Object.assign(flagSettings, request.settings);
      autoCompacts = request.settings.autoCompactEnabled ?? autoCompacts;
      return {};
    case "reload_skills": {
      const listed = listCommands(true);
      send({
        type: "system",
        subtype: "commands_changed",
        commands: listed,
        uuid: randomUUID(),
        session_id: sessionId,
      });
      return { skills: listed.filter(({ builtin }) => !builtin) };
    }
    case "get_settings":
      return {
        // All of the user's settings come along. Nothing of this may reach Cake's window or files.
        effective: { env: { ANTHROPIC_CUSTOM_HEADERS: "x-secret: header-secret" } },
        sources: [],
        applied: {
          model: models.find(({ value }) => value === model)?.resolvedModel ?? model,
          effort: model === "haiku" ? null : (state.effortLimit ?? effort ?? "medium"),
        },
      };
    case "mcp_status":
      return { mcpServers: [{ name: "cake", status: "connected" }] };
    case "get_context_usage": {
      // Before its first reply, Claude Code estimates what it resumed.
      const totalTokens =
        used === undefined
          ? (state.contextTokens ?? (turns ? 1000 * turns : 10 * context.length))
          : Math.max(0, used - (limits.uncounted ?? 0));
      return {
        categories: [],
        maxTokens: 160000,
        rawMaxTokens: contextWindow(),
        percentage: turns / 2,
        gridRows: [],
        model,
        effort,
        memoryFiles: [],
        mcpTools: [],
        agents: [],
        isAutoCompactEnabled: autoCompacts,
        apiUsage: null,
        ...(request.detail === "full" ? contextUsage(totalTokens) : null),
        totalTokens,
      };
    }
    default:
      return {};
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (!line.trim()) return;
  const message: Fields = JSON.parse(line);
  switch (message.type) {
    case "control_request": {
      const { request_id } = message;
      if (message.request.subtype === "interrupt") {
        const { onInterrupt } = read(process.env.FAKE_CLAUDE_STATE);
        if (onInterrupt === "hangs" || onInterrupt === "refuses") {
          log({ event: "control", request: message.request });
          if (onInterrupt === "refuses")
            send({
              type: "control_response",
              response: { subtype: "error", request_id, error: "Not now" },
            });
          return;
        }
      }
      const response = control(request_id, message.request);
      const delays: Record<string, number | undefined> = {
        initialize: state.startsAfter,
        get_context_usage: state.countsAfter,
      };
      const wait = delays[message.request.subtype] ?? 0;
      const counts =
        message.request.subtype === "get_context_usage"
          ? read(process.env.FAKE_CLAUDE_STATE).counts
          : undefined;
      const refused =
        counts === "never" || (state.silentAboutUse && message.request.subtype === "get_settings");
      const answer = {
        type: "control_response",
        response: refused
          ? { subtype: "error", request_id, error: "Unknown request" }
          : { subtype: "success", request_id, response },
      };
      if (message.request.subtype === "apply_flag_settings" && state.ignoresSettings) return;
      if (message.request.subtype === "initialize" && state.holdStart) {
        log({ event: "initializing" });
        void signal("initialize").then(() => {
          send(answer);
          log({ event: "initialized" });
        });
      } else if (counts === "late")
        void signal("count").then(() => {
          send(answer);
          log({ event: "count-sent" });
        });
      // test-time: process — The CLI intentionally withholds a count response to exercise caller cancellation.
      else if (wait) setTimeout(() => send(answer), wait);
      else send(answer);
      // At once, so that nothing which arrives after an interrupt can still affect the turn.
      if (message.request.subtype === "interrupt") {
        turn?.controller.abort();
        ownTurn?.abort();
      }
      return;
    }
    case "control_response": {
      const { request_id, subtype, response, error } = message.response;
      const pending = waiting.get(request_id);
      waiting.delete(request_id);
      if (subtype === "success") pending?.resolve(response ?? {});
      else pending?.reject(new Error(error));
      return;
    }
    case "user": {
      log({ event: "user", message });
      if (seen.has(message.uuid)) return;
      seen.add(message.uuid);
      queueOperation("enqueue");
      lifecycle(message.uuid, "queued");
      if (!turn) return void run(message);
      if (message.priority === "next" && turn.unread) return void turn.unread.push(message);
      if (message.priority !== "next" || !turn.steered) return void queued.push(message);
      const steering = turn;
      if (steering.text === "Crash when steered") return void steering.steered?.("");
      fold(message);
      steering.steered?.(plain(message.message.content));
    }
  }
});
input.on("close", () => {
  log({ event: "end", pid: process.pid });
  process.exit(0);
});
