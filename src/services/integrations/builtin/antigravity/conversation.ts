import { Option, Schema } from "effect";
import type {
  IntegrationMessage,
  IntegrationOutputContent,
  IntegrationPart,
  IntegrationToolActivity,
} from "../../../../integration-sdk";
import type { AcpSessionNotification, AcpToolCallContent } from "./acp";
import { buildEditDiff, readPreEditFile } from "./edit-diff";
import { isContinuationText, userParts } from "./input";
import { cakeToolPrefix } from "./instructions";
import type { NativeEntry, NativeToolCall } from "./native";

type ToolPart = Extract<IntegrationPart, { kind: "tool" }>;
export type Notice = Omit<Extract<IntegrationPart, { kind: "notice" }>, "kind">;

const Input = Schema.Record(Schema.String, Schema.Json);
const isString = Schema.is(Schema.String);
const isNumber = Schema.is(Schema.Number);
const isUuid = Schema.is(Schema.String.check(Schema.isUUID()));

/** The same text for the same arguments, whatever order their keys are in. */
const canonical = (value: Schema.Json | undefined): string =>
  JSON.stringify(value, (_key, item: Schema.Json) => {
    const fields = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(item));
    return fields && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(fields).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : item;
  }) ?? "";

/** Strips `agy`'s injected `toolSummary` field so Cake tool matching sees the exact call args. */
export function stripToolSummary(value: Schema.Json | undefined): Schema.Json | undefined {
  const fields = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(value));
  if (!fields || Array.isArray(value) || !("toolSummary" in fields)) return value;
  const { toolSummary: _ignored, ...rest } = fields;
  return rest;
}

/** Cake's own names for the tools it shows specially: files open, edits show a diff. */
const knownTools = new Map([
  ["read_file", "read"],
  ["view_file", "read"],
  ["view_file_outline", "read"],
  ["view_code_item", "read"],
  ["list_dir", "read"],
  ["edit_file", "edit"],
  ["replace_file_content", "edit"],
  ["multi_replace_file_content", "edit"],
  ["write_file", "write"],
  ["write_to_file", "write"],
  ["grep_search", "grep"],
  ["find_by_name", "find"],
  ["glob", "find"],
  ["run_command", "bash"],
  ["bash", "bash"],
  ["shell", "bash"],
]);

const mcpRunTitle = /^Run(?:ning)?\s+(mcp_[A-Za-z0-9_-]+)\??$/;
const genericRunTitle = /^Run(?:ning)?\s+([A-Za-z0-9_.-]+)\??$/;
const proxiedMcpTitle = /^MCP Tool\s+([A-Za-z0-9_.-]+)\??$/;

const field = (record: Readonly<Record<string, Schema.Json>>, keys: readonly string[]) => {
  for (const key of keys) {
    const value = record[key];
    if (isString(value) && value.trim()) return value;
  }
  return undefined;
};

const numberField = (record: Readonly<Record<string, Schema.Json>>, keys: readonly string[]) => {
  for (const key of keys) {
    const value = record[key];
    if (isNumber(value)) return value;
  }
  return undefined;
};

/**
 * `agy acp` forwards concurrent child subagent tool calls onto the root session with
 * `toolCallId = "<childUuid>:<callId>"`. Those belong to child conversations, not top-level rows.
 */
function isForwardedChildToolCall(toolCallId: string, sessionId: string): boolean {
  const separator = toolCallId.indexOf(":");
  if (separator <= 0 || separator === toolCallId.length - 1) return false;
  const prefix = toolCallId.slice(0, separator);
  return isUuid(prefix) && prefix.toLowerCase() !== sessionId.trim().toLowerCase();
}

function cakeToolName(
  title: string | null | undefined,
  rawInput: Readonly<Record<string, Schema.Json>>,
): string | undefined {
  const trimmed = title?.trim() ?? "";
  const direct = mcpRunTitle.exec(trimmed)?.[1];
  if (direct?.startsWith(cakeToolPrefix)) return direct.slice(cakeToolPrefix.length);
  const proxied = proxiedMcpTitle.exec(trimmed)?.[1];
  if (proxied && rawInput.ServerName === "cake") return proxied;
  if (trimmed.startsWith(cakeToolPrefix)) return trimmed.slice(cakeToolPrefix.length);
  return undefined;
}

function describeTool(
  rawName: string | undefined,
  kind: string | null | undefined,
  rawValue: Schema.Json | undefined,
  locations: readonly { readonly path: string; readonly line?: number | null }[] | null | undefined,
): Pick<IntegrationToolActivity, "name" | "command" | "input" | "filePath"> {
  const cleaned = stripToolSummary(rawValue);
  const input: Readonly<Record<string, Schema.Json>> = Option.getOrElse(
    Schema.decodeUnknownOption(Input)(cleaned),
    () => ({}),
  );
  const cake = cakeToolName(rawName, input);
  if (cake) {
    const args =
      input.ServerName === "cake" && input.Arguments !== undefined
        ? Option.getOrElse(
            Schema.decodeUnknownOption(Input)(stripToolSummary(input.Arguments)),
            () => input,
          )
        : input;
    const command = cake === "cake" ? field(args, ["command"]) : undefined;
    return {
      name: cake,
      input: JSON.stringify(args),
      ...(command ? { command } : null),
    };
  }
  const commandLine = field(input, ["CommandLine", "command_line", "commandLine", "command"]);
  const normalizedTitle = rawName?.trim() ?? "";
  const toolIdentifier = genericRunTitle.exec(normalizedTitle)?.[1] ?? normalizedTitle;
  const lower = toolIdentifier.toLowerCase();
  if (kind === "execute" || knownTools.get(lower) === "bash")
    return { name: "bash", input: commandLine ?? normalizedTitle };
  const filePath =
    locations?.[0]?.path ??
    field(input, [
      "TargetFile",
      "target_file",
      "AbsolutePath",
      "absolute_path",
      "Path",
      "path",
      "file_path",
      "filePath",
      "File",
      "DirectoryPath",
    ]);
  const mappedName =
    knownTools.get(lower) ??
    (kind === "read"
      ? "read"
      : kind === "edit"
        ? "edit"
        : kind === "search"
          ? "grep"
          : toolIdentifier.replace(/^mcp_([^_]+)_/, "$1 · ") || "tool");
  return {
    name: mappedName,
    input: Object.keys(input).length ? JSON.stringify(input) : normalizedTitle,
    ...(filePath ? { filePath } : null),
  };
}

function acpOutputContent(
  content: readonly AcpToolCallContent[] | null | undefined,
  rawOutput: Schema.Json | undefined,
): readonly IntegrationOutputContent[] {
  const items: IntegrationOutputContent[] = [];
  for (const entry of content ?? []) {
    if (entry.type === "content" && entry.content) {
      if (entry.content.type === "text" && entry.content.text)
        items.push({ type: "text", text: entry.content.text });
      else if (entry.content.type === "image" && entry.content.data)
        items.push({
          type: "image",
          mimeType: entry.content.mimeType ?? "image/png",
          data: entry.content.data,
        });
    }
  }
  if (items.length) return items;
  if (isString(rawOutput) && rawOutput) return [{ type: "text", text: rawOutput }];
  const outputRecord = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(rawOutput));
  if (outputRecord) {
    const text = field(outputRecord, ["combinedOutput", "combined_output", "output", "text"]);
    if (text) return [{ type: "text", text }];
  }
  return [];
}

interface TrackedCall {
  readonly cakeTool?: string;
  readonly rawName?: string;
  readonly kind?: string | null;
  readonly rawInput?: Schema.Json;
  readonly filePath?: string;
  readonly diff?: string;
  readonly startedAt?: number;
}

/**
 * One Antigravity session as Cake's rows. Live ACP updates and saved transcripts produce the
 * same row shapes so history, cards and recovery work seamlessly across restarts.
 */
export class Conversation {
  readonly #parts = new Map<string, IntegrationPart>();
  readonly #calls = new Map<string, TrackedCall>();
  readonly #times = new Map<string, number>();
  readonly #inputs = new Map<string, readonly string[]>();
  readonly #waiting = new Set<string>();
  #turn: string[] = [];
  #answer: string | undefined;
  #replySequence = 0;
  #activeTextId: string | undefined;
  #activeThinkingId: string | undefined;
  #updates = 0;
  #outputs = 0;
  model: string | undefined;

  get parts(): readonly IntegrationPart[] {
    return [...this.#parts.values()];
  }

  get messages(): readonly IntegrationMessage[] {
    return this.parts.flatMap((part): IntegrationMessage[] => {
      if (part.kind !== "text" || !part.entryId) return [];
      const turnId = part.role === "user" ? part.turnId : part.responseToTurnIds?.[0];
      const timestamp = this.#times.get(part.entryId);
      return [
        {
          id: part.entryId,
          role: part.role,
          text: part.text,
          ...(turnId ? { turnId } : null),
          ...(timestamp === undefined ? null : { timestamp }),
        },
      ];
    });
  }

  hasInput(turnId: string) {
    return this.#inputs.has(turnId);
  }

  /** Whether Antigravity said or did anything after this message. */
  wentOnAfter(turnId: string) {
    const row = this.#inputs.get(turnId)?.at(-1);
    const { parts } = this;
    const at = parts.findIndex(({ id }) => id === row);
    return (
      at >= 0 &&
      parts
        .slice(at + 1)
        .some(
          (part) =>
            part.kind === "tool" ||
            part.kind === "reasoning" ||
            (part.kind === "text" && part.role === "assistant"),
        )
    );
  }

  /** Counts everything that Antigravity reported about its work. */
  get updates() {
    return this.#updates;
  }

  /** Counts what its model said, thought or called. */
  get outputs() {
    return this.#outputs;
  }

  /**
   * Whether this step of the model began before the message arrived, and was the last one. The
   * model can't have read the message then. Text of two steps can share a row, so the row has to
   * be exactly this step.
   */
  beganBefore(turnId: string, step: Pick<NativeEntry, "text" | "thinking" | "toolCalls">) {
    const first = this.#inputs.get(turnId)?.[0];
    const { parts } = this;
    const message = parts.findIndex(({ id }) => id === first);
    const own = parts.findLastIndex((part) => part.kind === "text" && part.role === "assistant");
    const reply = parts[own];
    const same = (text: string, saved = "") => text.trim() !== "" && text.trim() === saved.trim();
    if (message < 0 || reply?.kind !== "text" || step.toolCalls || !same(reply.text, step.text))
      return false;
    const later = parts
      .slice(Math.min(own, message))
      .some((part) => part !== reply && (part.kind === "tool" || part.kind === "reasoning"));
    if (later) return false;
    if (own < message) return true;
    const thinking = parts
      .slice(0, message)
      .findLast((part) => part.kind !== "text" || part.role !== "user");
    return thinking?.kind === "reasoning" && same(thinking.text, step.thinking);
  }

  answerTo(turnId: string): string | undefined {
    const answer = this.parts.findLast(
      (part) => part.kind === "text" && part.responseToTurnIds?.includes(turnId),
    );
    return answer?.kind === "text" ? answer.text : undefined;
  }

  resume(turnIds: readonly string[]) {
    this.#turn.push(...turnIds);
  }

  notice(notice: Notice) {
    this.#parts.delete(notice.id);
    this.#put({ kind: "notice", ...notice });
  }

  clearNotice(id: string) {
    this.#parts.delete(id);
  }

  withdraw(turnId: string) {
    for (const id of this.#inputs.get(turnId) ?? []) this.#parts.delete(id);
    this.#inputs.delete(turnId);
    this.#turn = this.#turn.filter((id) => id !== turnId);
  }

  #put<Part extends IntegrationPart>(part: Part): Part {
    this.#parts.set(part.id, part);
    return part;
  }

  /** Loads a saved offline conversation from `native.ts` entries. */
  static from(entries: readonly NativeEntry[], completedTurnId?: string, first?: Notice) {
    const conversation = new Conversation();
    if (first) conversation.notice(first);
    let together = false;
    for (const entry of entries) {
      if (entry.role === "user" && !isContinuationText(entry.text ?? "")) {
        if (!together) conversation.endTurn();
        together = entry.together === true;
      }
      conversation.addNative(entry);
    }
    const finished =
      conversation.#answer !== undefined &&
      (completedTurnId === undefined || conversation.#turn.includes(completedTurnId));
    conversation.endTurn(conversation.#turn, finished);
    conversation.interrupt();
    return conversation;
  }

  /** Shows what the user sent, live. */
  addUser(
    turnId: string,
    rawText: string,
    images: readonly { readonly data: string; readonly mimeType: string }[] = [],
    options: { readonly timestamp?: number; readonly markdown?: boolean } = {},
  ): readonly IntegrationPart[] {
    const timestamp = options.timestamp ?? Date.now();
    this.#times.set(turnId, timestamp);
    this.#turn.push(turnId);
    const parts = userParts(turnId, rawText, images, {
      timestamp,
      markdown: options.markdown === true,
      turnId,
    }).map((part) => this.#put(part));
    this.#inputs.set(
      turnId,
      parts.map(({ id }) => id),
    );
    return parts;
  }

  /** Projects one offline transcript entry into Cake rows. */
  addNative(entry: NativeEntry): readonly IntegrationPart[] {
    if (entry.timestamp !== undefined) this.#times.set(entry.id, entry.timestamp);
    if (entry.role === "user") {
      const text = entry.text ?? "";
      if (isContinuationText(text)) {
        this.#answer = undefined;
        return [];
      }
      const turnId = entry.turnId ?? entry.id;
      if (this.#inputs.has(turnId)) return [];
      this.#turn.push(turnId);
      const parts = userParts(entry.id, text, [], {
        ...(entry.timestamp === undefined ? null : { timestamp: entry.timestamp }),
        turnId,
      }).map((part) => this.#put(part));
      this.#inputs.set(
        turnId,
        parts.map(({ id }) => id),
      );
      return parts;
    }
    if (entry.role === "error") {
      this.#answer = undefined;
      return [
        this.#put({
          kind: "notice",
          id: entry.id,
          tone: "error",
          title: "Antigravity couldn’t reply",
          detail: entry.text ?? "",
        }),
      ];
    }
    if (entry.model) this.model = entry.model;
    const updated: IntegrationPart[] = [];
    if (entry.thinking?.trim()) {
      updated.push(
        this.#put({
          kind: "reasoning",
          id: `${entry.id}:thinking`,
          text: entry.thinking,
          status: "complete",
        }),
      );
    }
    if (entry.text?.trim()) {
      const id = `${entry.id}:text`;
      if (!entry.toolCalls?.length) this.#answer = id;
      updated.push(
        this.#put({
          kind: "text",
          id,
          entryId: entry.id,
          role: "assistant",
          text: entry.text,
          status: "complete",
        }),
      );
    }
    for (const call of entry.toolCalls ?? [])
      updated.push(this.#addNativeTool(call, entry.timestamp));
    return updated;
  }

  #addNativeTool(call: NativeToolCall, timestamp?: number): ToolPart {
    this.#answer = undefined;
    const described = describeTool(call.name, undefined, call.input, undefined);
    const diff =
      described.name === "edit"
        ? buildEditDiff({ filePath: described.filePath, rawInput: call.input })
        : undefined;
    return this.#put({
      kind: "tool",
      id: call.id,
      ...described,
      state: call.status,
      ...(call.output !== undefined ? { output: call.output } : null),
      ...(diff ? { diff } : null),
      startedAt: timestamp ?? null,
    });
  }

  /** Applies one live ACP `session/update` notification, returning changed parts if any. */
  applyUpdate(notification: AcpSessionNotification): readonly IntegrationPart[] {
    const { update, sessionId } = notification;
    const { sessionUpdate, toolCallId = "" } = update;
    if (
      sessionUpdate !== "user_message_chunk" &&
      sessionUpdate !== "notice" &&
      !isForwardedChildToolCall(toolCallId, sessionId)
    ) {
      this.#updates += 1;
      if (/^(?:agent_message_chunk|agent_thought_chunk|tool_call)$/.test(sessionUpdate))
        this.#outputs += 1;
    }
    if (update.sessionUpdate === "agent_thought_chunk") {
      const chunk = update.content && "text" in update.content ? update.content.text : undefined;
      if (!chunk) return [];
      this.#closeStreamingText();
      if (!this.#activeThinkingId) this.#activeThinkingId = `agy-thought-${++this.#replySequence}`;
      const existing = this.#parts.get(this.#activeThinkingId);
      const text = existing?.kind === "reasoning" ? `${existing.text}${chunk}` : chunk;
      return [
        this.#put({
          kind: "reasoning",
          id: this.#activeThinkingId,
          text,
          status: "streaming",
        }),
      ];
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const chunk = update.content && "text" in update.content ? update.content.text : undefined;
      if (!chunk) return [];
      this.#closeStreamingThinking();
      if (!this.#activeTextId) {
        this.#activeTextId = `agy-text-${++this.#replySequence}`;
        this.#times.set(this.#activeTextId, Date.now());
      }
      const existing = this.#parts.get(this.#activeTextId);
      const text = existing?.kind === "text" ? `${existing.text}${chunk}` : chunk;
      this.#answer = this.#activeTextId;
      return [
        this.#put({
          kind: "text",
          id: this.#activeTextId,
          entryId: this.#activeTextId,
          role: "assistant",
          text,
          status: "streaming",
        }),
      ];
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const id = update.toolCallId;
      if (!id || isForwardedChildToolCall(id, sessionId)) return [];
      // Antigravity's checklist updates arrive as `Run update_steps` tool calls; keep timeline focused.
      if (update.title === "Run update_steps" && (!update.kind || update.kind === "other"))
        return [];
      this.#closeStreamingBlocks();
      this.#answer = undefined;
      return [this.#applyToolUpdate(id, update)];
    }
    if (update.sessionUpdate === "notice" && update.title) {
      const tone =
        update.severity === "error" ? "error" : update.severity === "warning" ? "warning" : "info";
      return [
        this.#put({
          kind: "notice",
          id: `agy-notice-${++this.#replySequence}`,
          tone,
          title: update.title,
          ...(update.description ? { detail: update.description } : null),
        }),
      ];
    }
    return [];
  }

  #applyToolUpdate(id: string, update: AcpSessionNotification["update"]): ToolPart {
    const previous = this.#calls.get(id);
    const existingRow = this.#parts.get(id);
    const rawName = update.title ?? previous?.rawName;
    const kind = update.kind ?? previous?.kind;
    const rawInput = update.rawInput !== undefined ? update.rawInput : previous?.rawInput;
    const described = describeTool(rawName, kind, rawInput, update.locations);
    const inputRecord = Option.getOrElse(
      Schema.decodeUnknownOption(Input)(stripToolSummary(rawInput)),
      () => ({}) as const,
    );
    const cakeTool = cakeToolName(rawName, inputRecord) ?? previous?.cakeTool;
    const contentBlocks = Array.isArray(update.content) ? update.content : undefined;
    const diffEntry = contentBlocks?.find((entry) => entry.type === "diff");
    const filePath = described.filePath ?? diffEntry?.path ?? previous?.filePath;
    const isPending =
      !update.status || update.status === "pending" || update.status === "in_progress";
    const diff =
      previous?.diff ??
      (described.name === "edit" || kind === "edit" || diffEntry
        ? buildEditDiff({
            filePath,
            rawInput,
            fallbackOldText: diffEntry?.oldText,
            fallbackNewText: diffEntry?.newText,
            announcedLine: update.locations?.[0]?.line ?? undefined,
            ...(isPending ? { readPreEdit: readPreEditFile } : null),
          })
        : undefined);
    const startedAt = previous?.startedAt ?? Date.now();
    this.#calls.set(id, {
      ...(cakeTool ? { cakeTool } : null),
      ...(rawName ? { rawName } : null),
      ...(kind !== undefined ? { kind } : null),
      ...(rawInput !== undefined ? { rawInput } : null),
      ...(filePath ? { filePath } : null),
      ...(diff ? { diff } : null),
      startedAt,
    });

    const outputRecord = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(update.rawOutput));
    const exitCode = outputRecord
      ? numberField(outputRecord, ["exitCode", "exit_code"])
      : undefined;
    // agy reports run_command as completed even when the shell exits non-zero.
    const failed =
      update.status === "failed" ||
      ((described.name === "bash" || kind === "execute") &&
        update.status === "completed" &&
        exitCode !== undefined &&
        exitCode !== 0);
    const state: ToolPart["state"] = failed
      ? "error"
      : update.status === "completed"
        ? "success"
        : "running";
    if (state === "running") this.#waiting.add(id);
    else this.#waiting.delete(id);

    const outputContent = acpOutputContent(contentBlocks, update.rawOutput);
    const [first] = outputContent;
    const finished = state === "success" || state === "error";
    return this.#put({
      kind: "tool",
      id,
      ...described,
      ...(filePath ? { filePath } : null),
      state,
      startedAt,
      ...(diff && !failed ? { diff } : null),
      ...(outputContent.length > 1 || first?.type === "image"
        ? { outputContent }
        : first?.type === "text"
          ? { output: first.text }
          : existingRow?.kind === "tool" && existingRow.output !== undefined
            ? { output: existingRow.output }
            : null),
      ...(finished ? { durationMs: Math.max(0, Date.now() - startedAt) } : null),
    });
  }

  #closeStreamingThinking() {
    if (!this.#activeThinkingId) return;
    const part = this.#parts.get(this.#activeThinkingId);
    if (part?.kind === "reasoning" && part.status === "streaming")
      this.#put({ ...part, status: "complete" });
    this.#activeThinkingId = undefined;
  }

  #closeStreamingText() {
    if (!this.#activeTextId) return;
    const part = this.#parts.get(this.#activeTextId);
    if (part?.kind === "text" && part.status === "streaming")
      this.#put({ ...part, status: "complete" });
    this.#activeTextId = undefined;
  }

  #closeStreamingBlocks() {
    this.#closeStreamingThinking();
    this.#closeStreamingText();
  }

  hasCall(id: string) {
    return this.#calls.has(id) || this.#parts.has(id);
  }

  /** Finds the row of an in-flight call to one of Cake's MCP tools. */
  findCall(tool: string, input: Schema.Json, guess: boolean): string | undefined {
    const waiting = [...this.#waiting].filter((id) => this.#calls.get(id)?.cakeTool === tool);
    const wanted = canonical(stripToolSummary(input));
    const found =
      waiting.find((id) => {
        const call = this.#calls.get(id);
        const raw = stripToolSummary(call?.rawInput);
        const record = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(raw));
        const unwrapped =
          record?.ServerName === "cake" && record.Arguments !== undefined
            ? stripToolSummary(record.Arguments)
            : raw;
        return canonical(unwrapped) === wanted;
      }) ?? (guess && waiting.length === 1 ? waiting[0] : undefined);
    if (found) this.#waiting.delete(found);
    return found;
  }

  endTurn(ended: readonly string[] = this.#turn, finished = true): string | undefined {
    this.#closeStreamingBlocks();
    const answer = this.#answer ? this.#parts.get(this.#answer) : undefined;
    const turnIds = this.#turn.filter((id) => ended.includes(id));
    this.#turn = this.#turn.filter((id) => !ended.includes(id));
    this.#answer = undefined;
    if (!finished || answer?.kind !== "text" || !turnIds.length) return undefined;
    this.#put({ ...answer, responseToTurnIds: turnIds });
    return answer.text;
  }

  interrupt(): readonly IntegrationPart[] {
    this.#activeTextId = undefined;
    this.#activeThinkingId = undefined;
    this.#waiting.clear();
    return this.parts.flatMap((part): IntegrationPart[] => {
      if (part.kind === "tool" && part.state === "running")
        return [this.#put({ ...part, state: "interrupted" })];
      if ((part.kind === "text" || part.kind === "reasoning") && part.status === "streaming")
        return [this.#put({ ...part, status: "complete" })];
      return [];
    });
  }
}
