import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** What a fixture transcript must never leak into Cake's answer. */
export const transcriptText = "A private sentence of the conversation.";

const write = async (path: string, lines: readonly object[]) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
};
export const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

export interface PiReply {
  readonly id: string;
  readonly at: string;
  readonly model?: string;
  readonly costUsd: number;
  readonly output?: number;
}
/** One Pi session. A fork begins with the entries of the session that it was made from. */
export function writePiSession(
  folder: string,
  session: { readonly id: string; readonly cwd: string; readonly startedAt: string },
  replies: readonly PiReply[],
) {
  const { id, cwd, startedAt } = session;
  return write(join(folder, `${startedAt.replaceAll(/[:.]/g, "-")}_${id}.jsonl`), [
    { type: "session", version: 3, id, timestamp: startedAt, cwd },
    ...replies.flatMap((reply, index) => [
      {
        type: "message",
        id: `user-${reply.id}`,
        parentId: index ? replies[index - 1]?.id : null,
        timestamp: reply.at,
        message: { role: "user", content: transcriptText, timestamp: Date.parse(reply.at) },
      },
      {
        type: "message",
        id: reply.id,
        parentId: `user-${reply.id}`,
        timestamp: reply.at,
        message: {
          role: "assistant",
          content: [{ type: "text", text: `${transcriptText} "usage"` }],
          api: "openai-completions",
          provider: "fixture",
          model: reply.model ?? "gpt-fixture",
          responseId: `response-${reply.id}`,
          usage: {
            input: 100,
            cacheWrite: 0,
            cacheRead: 0,
            output: reply.output ?? 100,
            totalTokens: 100 + (reply.output ?? 100),
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: reply.costUsd },
          },
          stopReason: "stop",
          timestamp: Date.parse(reply.at),
        },
      },
    ]),
  ]);
}

export interface ClaudeUse {
  readonly input?: number;
  readonly shortWrite?: number;
  readonly longWrite?: number;
  readonly cacheRead?: number;
  readonly output?: number;
}
const claudeUsage = (use: ClaudeUse) => ({
  input_tokens: use.input ?? 0,
  cache_creation_input_tokens: (use.shortWrite ?? 0) + (use.longWrite ?? 0),
  cache_read_input_tokens: use.cacheRead ?? 0,
  output_tokens: use.output ?? 0,
  cache_creation: {
    ephemeral_5m_input_tokens: use.shortWrite ?? 0,
    ephemeral_1h_input_tokens: use.longWrite ?? 0,
  },
});

/** One line of a Claude Code transcript. A response has a line for each part of it. */
export const claudeLine = (
  session: { readonly id: string; readonly cwd: string },
  response: { readonly id: string; readonly at: string; readonly model?: string },
  use: ClaudeUse,
) => ({
  type: "assistant",
  uuid: `${session.id}-${response.id}-${use.output ?? 0}`,
  sessionId: session.id,
  timestamp: response.at,
  cwd: session.cwd,
  requestId: `request-${response.id}`,
  message: {
    id: response.id,
    type: "message",
    role: "assistant",
    model: response.model ?? "claude-opus-5-6",
    content: [{ type: "text", text: transcriptText }],
    usage: claudeUsage(use),
  },
});

/** Something that Claude Code saves as if the user wrote it. By default, the user did. */
export const claudePrompt = (at: string, more?: object, content: unknown = transcriptText) => ({
  type: "user",
  timestamp: at,
  message: { role: "user", content },
  ...more,
});

/** A request that Claude Code keeps outside the transcript, such as a compaction. */
export const claudeModelCall = (
  request: { readonly id: string; readonly at: string; readonly model?: string },
  use: ClaudeUse,
) => ({
  type: "attachment",
  timestamp: request.at,
  attachment: {
    type: "model_call",
    sent: { model: request.model ?? "claude-opus-5-6", messages: transcriptText },
    came: { requestId: `request-${request.id}`, usage: claudeUsage(use) },
  },
});

export const writeClaudeLines = write;
