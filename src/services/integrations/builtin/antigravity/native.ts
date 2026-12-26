import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { extractTurnId, promptMessages } from "./input";
import { appDataDirectory } from "./program";

const safeSessionId = /^[\w-]+$/;

const ToolCallRecord = Schema.Struct({
  name: Schema.String,
  args: Schema.optional(Schema.Json),
});

const TranscriptLine = Schema.Struct({
  step_index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  source: Schema.optional(Schema.String),
  type: Schema.String,
  status: Schema.optional(Schema.String),
  created_at: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_tokens: Schema.optional(Schema.Number),
  cache_write_tokens: Schema.optional(Schema.Number),
  tool_calls: Schema.optional(Schema.Array(ToolCallRecord)),
});
type TranscriptStep = typeof TranscriptLine.Type;
const decodeTranscriptLine = Schema.decodeUnknownOption(Schema.fromJsonString(TranscriptLine));

const nonToolResultTypes = new Set([
  "PLANNER_RESPONSE",
  "SYSTEM_MESSAGE",
  "USER_INPUT",
  "CHECKPOINT",
  "ERROR_MESSAGE",
]);

export interface NativeToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Schema.Json | undefined;
  readonly status: "running" | "success" | "error" | "interrupted";
  readonly output?: string;
}

export interface NativeEntry {
  readonly id: string;
  readonly role: "user" | "assistant" | "error";
  readonly text?: string;
  readonly thinking?: string;
  readonly model?: string;
  readonly timestamp?: number;
  readonly turnId?: string;
  /** Read together with the message after it, which the same reply answers. */
  readonly together?: boolean;
  readonly toolCalls?: readonly NativeToolCall[];
}

export interface Transcript {
  readonly entries: readonly NativeEntry[];
  readonly path: string;
  /** False when a line is damaged or unreadable. */
  readonly whole: boolean;
  /** Whether Antigravity saved the user's message with this turn ID. */
  readonly hasInput: (turnId: string) => boolean;
}

const absent = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
  throw error;
};

const parseTime = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
};

function cleanToolOutput(content: string | undefined): string | undefined {
  if (content === undefined) return undefined;
  const lines = content.split(/\r?\n/u);
  let index = 0;
  while (index < lines.length && /^(?:Created At|Completed At):\s+/u.test(lines[index] ?? ""))
    index += 1;
  const cleaned = lines.slice(index).join("\n").trim();
  return cleaned || undefined;
}

function stepToolStatus(
  resultStep: TranscriptStep | undefined,
): "running" | "success" | "error" | "interrupted" {
  if (!resultStep) return "interrupted";
  const normalized = resultStep.status?.trim().toUpperCase();
  if (
    normalized === "ERROR" ||
    normalized === "FAILED" ||
    normalized === "CANCELED" ||
    normalized === "CANCELLED"
  )
    return "error";
  if (normalized === "RUNNING" || normalized === "PENDING" || normalized === "IN_PROGRESS")
    return "interrupted";
  return "success";
}

/** Where Antigravity keeps a session's transcript JSONL, if it exists on disk. */
export async function findTranscript(
  env: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<string | undefined> {
  if (!safeSessionId.test(sessionId)) return undefined;
  const logs = join(appDataDirectory(env), "brain", sessionId, ".system_generated", "logs");
  for (const name of ["transcript_full.jsonl", "transcript.jsonl"]) {
    const file = join(logs, name);
    const info = await stat(file).catch(absent);
    if (info?.isFile() && info.size > 0) return file;
  }
  return undefined;
}

/** Whether Antigravity has a conversation database or transcript on disk for this ID. */
export async function hasNativeSession(
  env: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<boolean> {
  if (!safeSessionId.test(sessionId)) return false;
  if (await findTranscript(env, sessionId)) return true;
  const db = join(appDataDirectory(env), "conversations", `${sessionId}.db`);
  const info = await stat(db).catch(absent);
  return info?.isFile() === true;
}

/** Reads a session's transcript JSONL without starting `agy`. */
export async function readTranscript(
  env: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<Transcript | undefined> {
  const path = await findTranscript(env, sessionId);
  if (!path) return undefined;
  const source = await readFile(path, "utf8");
  const steps: TranscriptStep[] = [];
  let whole = true;
  for (const line of source.split("\n")) {
    if (!line.trim()) continue;
    const decoded = Option.getOrUndefined(decodeTranscriptLine(line));
    if (!decoded) {
      whole = false;
      continue;
    }
    steps.push(decoded);
  }
  const entries: NativeEntry[] = [];
  const savedTurns = new Set<string>();
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (!step || step.type === "CHECKPOINT" || step.type === "SYSTEM_MESSAGE") continue;
    const timestamp = parseTime(step.created_at);
    const at = timestamp === undefined ? null : { timestamp };
    if (step.type === "USER_INPUT") {
      const texts = promptMessages(step.content ?? "");
      for (const [position, text] of texts.entries()) {
        const turnId = extractTurnId(text);
        if (turnId) savedTurns.add(turnId);
        const last = position === texts.length - 1;
        entries.push({
          id: `step:${step.step_index}:user${last ? "" : `:${position}`}`,
          role: "user",
          text,
          ...(turnId ? { turnId } : null),
          ...(last ? null : { together: true }),
          ...at,
        });
      }
      continue;
    }
    if (step.type === "ERROR_MESSAGE") {
      const text = (step.error ?? step.content ?? "").trim();
      if (text)
        entries.push({
          id: `step:${step.step_index}:error`,
          role: "error",
          text,
          ...at,
        });
      continue;
    }
    if (step.type === "PLANNER_RESPONSE") {
      const calls = step.tool_calls ?? [];
      const resultSteps: TranscriptStep[] = [];
      if (calls.length) {
        let cursor = index + 1;
        while (cursor < steps.length && resultSteps.length < calls.length) {
          const candidate = steps[cursor];
          if (!candidate) break;
          if (candidate.type === "CHECKPOINT") {
            cursor += 1;
            continue;
          }
          if (nonToolResultTypes.has(candidate.type)) break;
          resultSteps.push(candidate);
          cursor += 1;
        }
        index = cursor - 1;
      }
      const toolCalls: NativeToolCall[] = calls.map((call, callIndex) => {
        const resultStep = resultSteps[callIndex];
        const status = stepToolStatus(resultStep);
        const errorText = resultStep?.error?.trim();
        const contentText = cleanToolOutput(resultStep?.content);
        const output = status === "error" ? errorText || contentText : contentText || errorText;
        return {
          id: `step:${step.step_index}:tool:${callIndex}`,
          name: call.name,
          input: call.args,
          status,
          ...(output ? { output } : null),
        };
      });
      entries.push({
        id: `step:${step.step_index}:assistant`,
        role: "assistant",
        ...(step.content ? { text: step.content } : null),
        ...(step.thinking ? { thinking: step.thinking } : null),
        ...(step.model ? { model: step.model } : null),
        ...(toolCalls.length ? { toolCalls } : null),
        ...at,
      });
    }
  }
  return {
    entries,
    path,
    whole,
    hasInput: (turnId) => savedTurns.has(turnId) || (!whole && source.includes(turnId)),
  };
}
