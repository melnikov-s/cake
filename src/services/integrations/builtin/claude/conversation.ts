import type { SDKPartialAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import { Option, Schema } from "effect";
import type {
  IntegrationMessage,
  IntegrationNestedTool,
  IntegrationOutputContent,
  IntegrationPart,
  IntegrationToolActivity,
} from "../../../../integration-sdk";
import { isContinuation, userParts } from "./input";
import {
  contentBlocks,
  type Block,
  type CacheUse,
  type NativeEntry,
  type ToolReport,
} from "./native";

type ToolPart = Extract<IntegrationPart, { kind: "tool" }>;
type StreamEvent = SDKPartialAssistantMessage["event"];

const Input = Schema.Record(Schema.String, Schema.Json);
const isString = Schema.is(Schema.String);
const interrupted = "[Request interrupted by user";

/** Reasons that end a turn. Claude goes on after any other, or Claude Code gave none. */
const finalReasons = ["end_turn", "stop_sequence", "refusal"];
const continues = ["tool_use", "pause_turn"];

const errorNotice = (uuid: string) => `${uuid}:error`;

/** The same text for the same arguments, whatever order their keys are in. */
const canonical = (value: Schema.Json | undefined): string =>
  JSON.stringify(value, (_key, item: Schema.Json) => {
    const fields = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(item));
    return fields && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(fields).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : item;
  }) ?? "";

/** Cake's own names for the tools it shows specially: files open, edits show a diff. */
const known = new Map([
  ["Read", "read"],
  ["Edit", "edit"],
  ["MultiEdit", "edit"],
  ["NotebookEdit", "edit"],
  ["Write", "write"],
  ["Grep", "grep"],
  ["Glob", "find"],
]);

export const cakeToolPrefix = "mcp__cake__";
/** The MCP server's name for one of Cake's tools, or `undefined` for every other tool. */
const cakeTool = (name: string) =>
  name.startsWith(cakeToolPrefix) ? name.slice(cakeToolPrefix.length) : undefined;

function describeTool(
  name: string,
  value: Schema.Json | undefined,
): Pick<IntegrationToolActivity, "name" | "command" | "input" | "filePath"> {
  const input = Option.getOrElse(Schema.decodeUnknownOption(Input)(value), () => ({}) as const);
  const field = (key: string) => {
    const found: Schema.Json | undefined = { ...input }[key];
    return isString(found) ? found : undefined;
  };
  // Cake's row for a shell command shows the command itself.
  if (name === "Bash") return { name: "bash", input: field("command") ?? "" };
  if (name === "AskUserQuestion")
    return {
      name: "cake",
      command: "interview.open",
      input: JSON.stringify({ command: "interview.open", input }),
    };
  const cake = cakeTool(name);
  const command = cake === "cake" ? field("command") : undefined;
  const filePath = field("file_path") ?? field("notebook_path");
  return {
    name: known.get(name) ?? cake ?? name.replace(/^mcp__(.+?)__/, "$1 · "),
    input: JSON.stringify(input),
    ...(command ? { command } : null),
    ...(filePath ? { filePath } : null),
  };
}

const removed = (text: string) => text.split("\n").map((line) => `-${line}`);
const added = (text: string) => text.split("\n").map((line) => `+${line}`);

/** Claude Code reports line numbers after an edit. Its input alone still shows what changed. */
function editDiff(name: string, value: Schema.Json | undefined, report: ToolReport | undefined) {
  if (report?.structuredPatch?.length)
    return report.structuredPatch
      .flatMap(({ oldStart, oldLines, newStart, newLines, lines }) => [
        `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
        ...lines,
      ])
      .join("\n");
  const input = Option.getOrUndefined(Schema.decodeUnknownOption(Input)(value));
  if (name !== "Edit" || !isString(input?.old_string) || !isString(input.new_string))
    return undefined;
  return ["@@ @@", ...removed(input.old_string), ...added(input.new_string)].join("\n");
}

function outputContent(value: Schema.Json | undefined): readonly IntegrationOutputContent[] {
  const content = Option.getOrElse(contentBlocks(value), () => "");
  if (isString(content)) return content ? [{ type: "text", text: content }] : [];
  return content.flatMap((block): IntegrationOutputContent[] =>
    block.type === "text" && block.text
      ? [{ type: "text", text: block.text }]
      : block.type === "image" && block.source?.data
        ? [
            {
              type: "image",
              mimeType: block.source.media_type ?? "image/png",
              data: block.source.data,
            },
          ]
        : [],
  );
}

/** The prompt cache after the latest request. */
export interface PromptCache {
  /** The reply that used it. Its blocks arrive one by one with the same counts. */
  readonly messageId: string;
  readonly usedAt: number;
  readonly lifetimeMs: number;
}

/**
 * Anthropic says how long what it wrote will last. That depends on the user's plan, its limits
 * and their settings, so it is never assumed. A request that only read says nothing, and renews
 * what is there.
 */
function cacheLifetime(
  { cache_creation: written }: CacheUse,
  writeTokens: number,
  before: PromptCache | undefined,
) {
  if (writeTokens === 0) return before?.lifetimeMs;
  if (written?.ephemeral_5m_input_tokens) return 5 * 60_000;
  return written?.ephemeral_1h_input_tokens ? 60 * 60_000 : undefined;
}

export type Notice = Omit<Extract<IntegrationPart, { kind: "notice" }>, "kind">;

interface Call {
  readonly name: string;
  readonly input: Schema.Json | undefined;
  readonly startedAt?: number;
  /** The call whose subagent made this one. */
  readonly parent?: string;
}

/**
 * One Claude session as Cake's rows. The live stream and the saved transcript go through the
 * same methods, so a row keeps its ID across a restart, and a card finds its row again. Text
 * is numbered within its message because Claude Code gives a finished block, but not a
 * streaming one, an ID.
 */
export class Conversation {
  /** In display order. Replacing a row keeps its place. */
  readonly #parts = new Map<string, IntegrationPart>();
  readonly #calls = new Map<string, Call>();
  readonly #times = new Map<string, number>();
  /** Finished blocks so far in each message, by kind. */
  readonly #finished = new Map<string, number>();
  #streaming:
    | { readonly message: string; readonly blocks: Map<number, StreamingBlock> }
    | undefined;
  /** The rows of every message the user sent. */
  readonly #inputs = new Map<string, readonly string[]>();
  /** Calls without a result yet. */
  readonly #waiting = new Set<string>();
  /** The inputs that the running turn has read. */
  #turn: string[] = [];
  /** The last text of the running turn, while nothing has followed it. */
  #answer: string | undefined;
  /** Claude Code said that the turn ended with that text. */
  #answered = false;
  /** The exact model that wrote the latest reply. */
  model: string | undefined;
  /** `undefined` when nothing is known to be cached. */
  cache: PromptCache | undefined;

  get parts(): readonly IntegrationPart[] {
    return [...this.#parts.values()];
  }

  /** Every original message, including those on older pages. */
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

  /** Whether Claude Code has read this input. */
  hasInput(uuid: string) {
    return this.#inputs.has(uuid);
  }

  /** The final reply to an input, if its turn finished. */
  answerTo(turnId: string): string | undefined {
    const answer = this.parts.findLast(
      (part) => part.kind === "text" && part.responseToTurnIds?.includes(turnId),
    );
    return answer?.kind === "text" ? answer.text : undefined;
  }

  /** Restores Cake's name for an input whose UUID was derived from it. */
  rename(uuid: string, turnId: string) {
    if (uuid === turnId) return;
    for (const part of this.parts) {
      if (part.kind !== "text") continue;
      if (part.turnId === uuid) this.#put({ ...part, turnId });
      if (part.responseToTurnIds?.includes(uuid))
        this.#put({
          ...part,
          responseToTurnIds: part.responseToTurnIds.map((id) => (id === uuid ? turnId : id)),
        });
    }
  }

  /** Cake asked Claude to go on with these inputs. */
  resume(turnIds: readonly string[]) {
    this.#turn.push(...turnIds);
  }

  /** Says something after everything so far. The same notice moves instead of repeating. */
  notice(notice: Notice) {
    this.#parts.delete(notice.id);
    this.#put({ kind: "notice", ...notice });
  }
  clearNotice(id: string) {
    this.#parts.delete(id);
  }
  /** Takes back the notice for an error that Claude Code reported in place of a reply. */
  removeError(uuid: string): readonly string[] {
    const id = errorNotice(uuid);
    return this.#parts.delete(id) ? [id] : [];
  }

  /** Moves a message to where Claude read it, which is after what it did in the meantime. */
  read(uuid: string) {
    for (const id of this.#inputs.get(uuid) ?? []) {
      const part = this.#parts.get(id);
      if (!part) continue;
      this.#parts.delete(id);
      this.#parts.set(id, part);
    }
  }

  /** Takes back a message that Claude Code never received. What followed it stays. */
  withdraw(uuid: string, turnId: string) {
    for (const id of this.#inputs.get(uuid) ?? []) this.#parts.delete(id);
    this.#inputs.delete(uuid);
    this.#turn = this.#turn.filter((id) => id !== turnId);
  }

  /**
   * Loads a saved conversation in which nothing is running. The last turn may have been cut off,
   * so its text is the answer only if Claude Code gave a final reason to stop, or Cake saw the
   * turn `completed` by this message.
   */
  static from(entries: readonly NativeEntry[], completed?: string, first?: Notice) {
    const conversation = new Conversation();
    if (first) conversation.notice(first);
    let together = false;
    for (const entry of entries) {
      if (conversation.#startsTurn(entry)) {
        if (!together) conversation.endTurn();
        together = entry.together === true;
      }
      conversation.add(entry);
    }
    const finished =
      conversation.#answered || (completed !== undefined && conversation.#turn.includes(completed));
    conversation.endTurn(conversation.#turn, finished);
    conversation.interrupt();
    return conversation;
  }

  #startsTurn({ role, content, steered, synthetic }: NativeEntry) {
    if (role !== "user" || synthetic || steered || isContinuation(content)) return false;
    return isString(content) || !content.some((block) => block.type === "tool_result");
  }

  #put<Part extends IntegrationPart>(part: Part): Part {
    this.#parts.set(part.id, part);
    return part;
  }

  /** Shows what the user sent. `turnId` is Cake's name for it. */
  addUser(
    entry: Pick<NativeEntry, "uuid" | "content" | "timestamp">,
    turnId: string = entry.uuid,
    markdown = false,
  ): readonly IntegrationPart[] {
    const { uuid, content, timestamp } = entry;
    if (timestamp !== undefined) this.#times.set(uuid, timestamp);
    this.#turn.push(turnId);
    const parts = userParts(uuid, content, {
      markdown,
      ...(timestamp === undefined ? null : { timestamp }),
    }).map((part) =>
      this.#put(part.kind === "text" && part.role === "user" ? { ...part, turnId } : part),
    );
    this.#inputs.set(
      uuid,
      parts.map(({ id }) => id),
    );
    return parts;
  }

  /** Adds one finished message. Returns the rows that changed. */
  add(entry: NativeEntry): readonly IntegrationPart[] {
    if (entry.parentToolUseId) return this.#addNested(entry, entry.parentToolUseId);
    switch (entry.role) {
      case "compaction":
        // The next request starts with the summary, which was never cached.
        this.cache = undefined;
        return [
          this.#put({
            kind: "compaction",
            id: entry.uuid,
            summary: isString(entry.content)
              ? entry.content
              : entry.content.map((block) => block.text ?? "").join("\n"),
            tokensBefore: entry.tokensBefore ?? 0,
          }),
        ];
      case "pruned":
        // The next request starts with messages that were cached only among the tool activity.
        this.cache = undefined;
        return [
          this.#put({
            kind: "notice",
            id: entry.uuid,
            tone: "info",
            title: "Tool activity removed from Claude’s context",
            detail: isString(entry.content) ? entry.content : "",
          }),
        ];
      case "assistant":
        return this.#addAssistant(entry);
      case "user":
        return this.#addFromUser(entry);
    }
  }

  #addFromUser(entry: NativeEntry): readonly IntegrationPart[] {
    const { uuid, content } = entry;
    const results = isString(content) ? [] : content.filter(({ type }) => type === "tool_result");
    if (results.length) return results.flatMap((block) => this.#finish(block, entry) ?? []);
    const text = isString(content) ? content : content.map((block) => block.text ?? "").join("\n");
    if (text.startsWith(interrupted)) {
      this.#answer = undefined;
      return this.interrupt();
    }
    // Cake asked Claude to go on, so the text before was not the end.
    if (isContinuation(content)) {
      this.#answer = undefined;
      return [];
    }
    const output = /^<local-command-std(?:out|err)>([\s\S]*?)<\/local-command-std(?:out|err)>/.exec(
      text,
    )?.[1];
    if (output !== undefined) return this.addOutput(uuid, output);
    if (entry.synthetic) {
      const summary = /<task-notification>[\s\S]*?<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1];
      return summary
        ? [this.#put({ kind: "context", id: uuid, title: "Background task", text: summary })]
        : [];
    }
    // A copy gives the message a new ID, but it is still the turn that Cake sent.
    return this.#inputs.has(uuid) ? [] : this.addUser(entry, entry.copyOf);
  }

  /** What a slash command such as `/context` printed. */
  addOutput(uuid: string, output: string): readonly IntegrationPart[] {
    // oxlint-disable-next-line no-control-regex -- terminal colors
    const text = output.replaceAll(/\u001b\[[\d;]*m/g, "").trim();
    if (!text) return [];
    this.#answer = uuid;
    this.#answered = true;
    return [
      this.#put({
        kind: "text",
        id: uuid,
        entryId: uuid,
        role: "assistant",
        text,
        status: "complete",
      }),
    ];
  }

  #addAssistant(entry: NativeEntry): readonly IntegrationPart[] {
    const { uuid, content, messageId = uuid, model, timestamp } = entry;
    const blocks: readonly Block[] = isString(content)
      ? [{ type: "text", text: content }]
      : content;
    if (timestamp !== undefined) this.#times.set(uuid, timestamp);
    if (entry.apiError) {
      this.#answer = undefined;
      const detail = blocks.map((block) => block.text ?? "").join("\n");
      return [
        this.#put({
          kind: "notice",
          id: errorNotice(uuid),
          tone: "error",
          title: "Claude couldn’t reply",
          detail,
        }),
      ];
    }
    // A placeholder that Claude Code writes when a turn needs no reply.
    if (model === "<synthetic>" && blocks.every(({ text }) => text === "No response requested."))
      return [];
    if (model && model !== "<synthetic>") this.model = model;
    if (entry.cacheUse && timestamp !== undefined)
      this.#useCache(entry.cacheUse, messageId, timestamp);
    return blocks.flatMap((block): IntegrationPart[] => {
      if (block.type === "tool_use" && block.id && block.name) {
        this.#answer = undefined;
        this.#waiting.add(block.id);
        this.#calls.set(block.id, {
          name: block.name,
          input: block.input,
          ...(timestamp === undefined ? null : { startedAt: timestamp }),
        });
        return [this.#put(this.#row(block.id, block.name, block.input, timestamp))];
      }
      const text = block.type === "text" ? block.text : block.thinking;
      if ((block.type !== "text" && block.type !== "thinking") || !text?.trim()) return [];
      const id = this.#name(messageId, block.type);
      if (block.type === "thinking")
        return [this.#put({ kind: "reasoning", id, text, status: "complete" })];
      const { stopReason } = entry;
      if (!continues.some((reason) => reason === stopReason)) this.#answer = id;
      this.#answered = finalReasons.some((reason) => reason === stopReason);
      return [
        this.#put({
          kind: "text",
          id,
          entryId: uuid,
          role: "assistant",
          text,
          status: "complete",
        }),
      ];
    });
  }

  #useCache(use: CacheUse, messageId: string, usedAt: number) {
    if (this.cache?.messageId === messageId) return;
    const readTokens = use.cache_read_input_tokens ?? 0;
    const writeTokens = use.cache_creation_input_tokens ?? 0;
    const lifetimeMs =
      readTokens + writeTokens > 0 ? cacheLifetime(use, writeTokens, this.cache) : undefined;
    this.cache =
      lifetimeMs === undefined
        ? undefined
        : {
            messageId,
            usedAt,
            lifetimeMs,
          };
  }

  #name(messageId: string, kind: "text" | "thinking") {
    const key = `${messageId}:${kind}`;
    const index = this.#finished.get(key) ?? 0;
    this.#finished.set(key, index + 1);
    return `${key}:${index}`;
  }

  #row(id: string, name: string, input: Schema.Json | undefined, startedAt?: number): ToolPart {
    return {
      kind: "tool",
      id,
      ...describeTool(name, input),
      state: "running",
      startedAt: startedAt ?? null,
    };
  }

  #result(id: string, block: Block, { report, timestamp }: NativeEntry) {
    const call = this.#calls.get(id);
    if (!call) return undefined;
    this.#waiting.delete(id);
    const content = outputContent(block.content);
    const [first] = content;
    const failed = block.is_error === true;
    const stopped = failed && first?.type === "text" && first.text.startsWith(interrupted);
    const diff = failed ? undefined : editDiff(call.name, call.input, report);
    return {
      state: stopped ? "interrupted" : failed ? "error" : "success",
      ...(content.length > 1 || first?.type === "image"
        ? { outputContent: content }
        : { output: first?.type === "text" ? first.text : "" }),
      ...(diff ? { diff } : null),
      ...(timestamp !== undefined && call.startedAt !== undefined
        ? { durationMs: Math.max(0, timestamp - call.startedAt) }
        : null),
    } as const;
  }

  #finish(block: Block, entry: NativeEntry): IntegrationPart | undefined {
    const id = block.tool_use_id;
    const row = id ? this.#parts.get(id) : undefined;
    const result = id ? this.#result(id, block, entry) : undefined;
    return row?.kind === "tool" && result ? this.#put({ ...row, ...result }) : undefined;
  }

  /** A subagent's tool calls appear inside the call that started it. */
  #addNested(entry: NativeEntry, parentId: string): readonly IntegrationPart[] {
    // A subagent can start its own; all of them belong to the row on screen.
    const top = this.#calls.get(parentId)?.parent ?? parentId;
    const parent = this.#parts.get(top);
    if (parent?.kind !== "tool" || isString(entry.content)) return [];
    const calls = new Map((parent.nestedCalls?.calls ?? []).map((call) => [call.id, call]));
    for (const block of entry.content) {
      if (block.type === "tool_use" && block.id && block.name) {
        this.#waiting.add(block.id);
        this.#calls.set(block.id, {
          name: block.name,
          input: block.input,
          parent: top,
          ...(entry.timestamp === undefined ? null : { startedAt: entry.timestamp }),
        });
        calls.set(block.id, {
          id: block.id,
          ...describeTool(block.name, block.input),
          state: "running",
          outputAvailability: "live",
        } satisfies IntegrationNestedTool);
      } else if (block.type === "tool_result" && block.tool_use_id) {
        const call = calls.get(block.tool_use_id);
        const result = this.#result(block.tool_use_id, block, entry);
        if (call && result) calls.set(call.id, { ...call, ...result });
      }
    }
    if (!calls.size) return [];
    return [this.#put({ ...parent, nestedCalls: { calls: [...calls.values()] } })];
  }

  /** Text, thinking and tool arguments as they arrive. */
  stream(event: StreamEvent): IntegrationPart | undefined {
    if (event.type === "message_start") {
      this.#streaming = { message: event.message.id, blocks: new Map() };
      return undefined;
    }
    const streaming = this.#streaming;
    if (!streaming || !("index" in event)) return undefined;
    if (event.type === "content_block_start") {
      const { content_block: block } = event;
      const kind = block.type;
      if (kind !== "text" && kind !== "thinking" && kind !== "tool_use") return undefined;
      const before = [...streaming.blocks.values()].filter(
        (other) => other.kind === kind && other.text.trim(),
      ).length;
      streaming.blocks.set(event.index, {
        kind,
        id: kind === "tool_use" ? block.id : `${streaming.message}:${kind}:${before}`,
        name: kind === "tool_use" ? block.name : "",
        text: kind === "text" ? block.text : "",
      });
      return undefined;
    }
    const block = streaming.blocks.get(event.index);
    if (!block || event.type !== "content_block_delta") return undefined;
    const { delta } = event;
    if (delta.type === "text_delta") block.text += delta.text;
    else if (delta.type === "thinking_delta") block.text += delta.thinking;
    else if (delta.type === "input_json_delta") block.text += delta.partial_json;
    else return undefined;
    const { id, kind, text } = block;
    if (!text.trim()) return undefined;
    if (kind === "tool_use")
      return this.#put({
        ...this.#row(id, block.name, undefined),
        input: text,
        inputStreaming: true,
      });
    return this.#put(
      kind === "text"
        ? { kind, id, role: "assistant", text, status: "streaming" }
        : { kind: "reasoning", id, text, status: "streaming" },
    );
  }

  /** Drops messages that Claude Code replaced, such as a reply it had to start again. */
  remove(entryIds: ReadonlySet<string>): readonly string[] {
    const gone = this.parts.filter(
      (part) => part.kind === "text" && part.entryId && entryIds.has(part.entryId),
    );
    for (const { id } of gone) this.#parts.delete(id);
    return gone.map(({ id }) => id);
  }

  /** Whether a call has a row, so that Cake can put a card on it. */
  hasCall(id: string) {
    return this.#calls.has(id) || this.#parts.has(id);
  }

  /**
   * Finds the row of a call to one of Cake's tools, for a `claude` that does not name it: the
   * oldest unanswered one with these arguments. `guess` accepts different arguments if only one
   * call is waiting. Each row is found once.
   */
  findCall(tool: string, input: Schema.Json, guess: boolean): string | undefined {
    const waiting = [...this.#waiting].filter(
      (id) => this.#calls.get(id)?.name === `${cakeToolPrefix}${tool}`,
    );
    const wanted = canonical(input);
    const found =
      waiting.find((id) => canonical(this.#calls.get(id)?.input) === wanted) ??
      (guess && waiting.length === 1 ? waiting[0] : undefined);
    if (found) this.#waiting.delete(found);
    return found;
  }

  /**
   * The final text answers every input its turn read. Earlier text was only progress, and so is
   * all of it when the turn was not `finished`.
   */
  endTurn(ended: readonly string[] = this.#turn, finished = true): string | undefined {
    const answer = this.#answer ? this.#parts.get(this.#answer) : undefined;
    const turnIds = this.#turn.filter((id) => ended.includes(id));
    this.#turn = this.#turn.filter((id) => !ended.includes(id));
    this.#answer = undefined;
    this.#answered = false;
    if (!finished || answer?.kind !== "text" || !turnIds.length) return undefined;
    this.#put({ ...answer, responseToTurnIds: turnIds });
    return answer.text;
  }

  /** Nothing is running any more, so nothing may look as if it were. */
  interrupt(): readonly IntegrationPart[] {
    this.#streaming = undefined;
    this.#waiting.clear();
    return this.parts.flatMap((part): IntegrationPart[] => {
      if (part.kind === "tool" && part.state === "running") {
        const { nestedCalls, inputStreaming: _, ...row } = part;
        return [
          this.#put({
            ...row,
            state: "interrupted",
            ...(nestedCalls
              ? {
                  nestedCalls: {
                    calls: nestedCalls.calls.map((call) =>
                      call.state === "running" ? { ...call, state: "interrupted" as const } : call,
                    ),
                  },
                }
              : null),
          }),
        ];
      }
      if ((part.kind === "text" || part.kind === "reasoning") && part.status === "streaming")
        return [this.#put({ ...part, status: "complete" })];
      return [];
    });
  }
}

interface StreamingBlock {
  readonly kind: "text" | "thinking" | "tool_use";
  readonly id: string;
  readonly name: string;
  text: string;
}
