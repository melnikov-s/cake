import { randomUUID } from "node:crypto";
import type {
  AccountInfo,
  Query,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Option, type Schema } from "effect";
import type {
  InputReceipt,
  IntegrationCommand,
  IntegrationInput,
  IntegrationPart,
  IntegrationQueue,
  IntegrationSession,
  IntegrationSnapshot,
  IntegrationUsage,
  ModelSelection,
  OpenSessionRequest,
  ToolPruneOutcome,
} from "../../../../integration-sdk";
import { toolPruneCommand } from "../../../../contracts/project-sessions/session-compaction";
import {
  claudeSelection,
  contextIn,
  inUse,
  provider,
  refuseCommand,
  slashCommands,
  within,
  type ClaudeCode,
  type InUse,
} from "./claude";
import type { Conversation } from "./conversation";
import { deleted, prunedEntry, type SavedConversation } from "./history";
import { claudeMessage, continuation, fromAnotherSession, nativeId } from "./input";
import { claudeInstructions, fingerprint } from "./instructions";
import {
  cacheUse,
  contentBlocks,
  findTranscript,
  readTranscript,
  toolReport,
  type NativeEntry,
} from "./native";
import {
  accountLabel,
  agentsFileSettings,
  billedToPlan,
  ClaudeUnavailable,
  signedOut,
  userChoices,
} from "./program";
import { olderPage, pageOf, usageOf } from "./snapshot";
import { sessionNotes, type Notes } from "./store";
import { writePruned } from "./prune";
import { answerClaude, cakeServer } from "./tools";

/** Cake manages worktrees, and has no plan approval. */
const unavailableTools = ["EnterWorktree", "ExitWorktree", "EnterPlanMode", "ExitPlanMode"];
const stopTimeout = 5_000;
/** Background tasks in which a model works, unlike a shell command or a monitor. */
const agentTasks = new Set(["local_agent", "remote_agent", "local_workflow"]);
/** Streaming text is redrawn at most this often. */
const frame = 50;
const suggestAfter = 500;
const statusKey = "claude";
const resumeText =
  "Cake restarted while you were working on the previous message. Continue from where you stopped. Don’t repeat work that is already done.";

/**
 * Claude Code keeps the system prompt a conversation started with, so that a resumed one stays
 * cached. When Cake's instructions change, or the session began outside Cake, the next message
 * carries them.
 */
const changedInstructions = (text: string) =>
  `These are Cake's current instructions for this session. They replace any earlier ones from Cake.\n\n${text}`;

/** Messages for a running Claude Code, sent as they are pushed. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  readonly #messages: SDKUserMessage[] = [];
  #ended = false;
  #wake: (() => void) | undefined;

  push(message: SDKUserMessage) {
    this.#messages.push(message);
    this.#wake?.();
  }
  end() {
    this.#ended = true;
    this.#wake?.();
  }
  async *[Symbol.asyncIterator]() {
    while (true) {
      const message = this.#messages.shift();
      if (message) yield message;
      else if (this.#ended) return;
      else
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
    }
  }
}

interface Live {
  readonly query: Query;
  readonly inbox: Inbox;
}
/** Claude Code, and Cake's instructions as they are now. */
interface Ready {
  readonly live: Live;
  readonly instructions: string;
}
/** What one message in Claude Code stands for. */
interface Active {
  readonly turnIds: readonly string[];
  /** Kept until the turn ends, in case Claude Code never saves it. */
  readonly input?: IntegrationInput;
  /** Fingerprint of the changed Cake instructions that travel with it. */
  readonly instructions?: string;
}
class Stopped extends Error {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const notDelivered = (count: number) =>
  count === 1
    ? "A message from another session wasn’t delivered, and won’t be sent later."
    : `${count} messages from other sessions weren’t delivered, and won’t be sent later.`;

/** What another session is told about its message. */
const neverRead = (reason: string) =>
  `Claude never read this message, and Cake won’t send it again. ${reason}`;

/** Each of these is shown once, where it last applied. */
const accountNotice = "claude-account";
const unsentNotice = "claude-unsent";

const asksToPrune = ({ text, displayText = text }: IntegrationInput) =>
  displayText.trim() === toolPruneCommand;

type Outcome = "complete" | "failed" | "aborted";

const milliseconds = (timestamp: string | undefined) => {
  const parsed = timestamp ? Date.parse(timestamp) : Number.NaN;
  return Number.isNaN(parsed) ? Date.now() : parsed;
};

/**
 * One Cake session on the user's Claude Code. Cake holds the queue and sends one message at a
 * time, because Claude Code merges waiting messages and cannot give one back for editing. The
 * program starts with the first message, so looking at a session costs nothing.
 */
export class ClaudeSession implements IntegrationSession {
  readonly #claude: ClaudeCode;
  readonly #request: OpenSessionRequest;
  readonly #saved: SavedConversation;
  readonly #conversation: Conversation;
  readonly #dataDir: string | undefined;
  /** Claude Code's session. Pruning continues in another one. */
  #nativeRef: string;
  #store: ReturnType<typeof sessionNotes>;
  #notes: Notes;
  #selection: ModelSelection | undefined;
  /** `undefined` until Claude Code was asked with the current selection. */
  #inUse: InUse | undefined;
  #commands: readonly IntegrationCommand[] = [];
  #status: string | undefined;

  #live: Live | undefined;
  #starting: Promise<Live> | undefined;
  /** What Claude Code is answering, by its ID for each message. */
  readonly #active = new Map<string, Active>();
  readonly #pending: IntegrationInput[] = [];
  readonly #canceled = new Set<string>();
  #paused = false;
  /** The queued message that the user sent now. It alone may leave a paused queue. */
  #released: string | undefined;
  /** A message is on its way to Claude Code, or on its way back. Others wait. */
  #sending = false;
  /** The queued prune that is running. It can no longer be changed, moved or removed. */
  #pruning: string | undefined;
  /** Claude is working by itself, for example after a background command finished. */
  #autonomous = false;
  /** An agent that Claude started in the background is running, with or without a turn. */
  #backgroundAgents = false;
  #stops = 0;
  #stopping = false;
  /** Ends the Cake tool calls and questions of the turn that is stopped. */
  #calls = new AbortController();
  #idle: (() => void)[] = [];
  #compactedFrom: number | undefined;
  #signedOut = false;
  #explained = false;
  #closed = false;

  readonly #changed = new Map<string, IntegrationPart>();
  #redraw: NodeJS.Timeout | undefined;
  readonly #suggesting: NodeJS.Timeout;

  constructor(
    claude: ClaudeCode,
    request: OpenSessionRequest,
    saved: SavedConversation,
    dataDir: string | undefined,
  ) {
    this.#claude = claude;
    this.#request = request;
    this.#saved = saved;
    this.#conversation = saved.conversation;
    this.#dataDir = dataDir;
    this.#nativeRef = request.nativeRef;
    this.#store = sessionNotes(dataDir, request.nativeRef);
    this.#notes = saved.notes;
    this.#selection = request.model;
    this.#suggesting = setTimeout(() => this.#suggest(), suggestAfter);
  }

  /**
   * Finds the slash commands of a session the user is only looking at. One that is about to
   * start gets them from its own program. If Claude Code is missing, that is said when the user
   * sends something, not while they read.
   */
  #suggest() {
    if (this.#live || this.#starting) return;
    const selection = this.#selection;
    const current = () =>
      !this.#closed && !this.#live && !this.#starting && this.#selection === selection;
    void this.#claude.report(this.#request.workingDirectory, { selection }).then(
      (report) => {
        if (!current()) return;
        this.#inUse = report.inUse;
        this.#commands = slashCommands(report);
        // Said before the first message, while it can still be changed.
        this.#checkAccount(report.account);
        this.#publish();
      },
      () => {
        if (!current()) return;
        this.#inUse = {};
        this.#publish();
      },
    );
  }

  /** Reads what Claude Code uses now. The user's settings, limits and commands can change it. */
  async #readInUse(live: Live) {
    const used = await inUse(live.query);
    if (this.#live !== live || this.#closed) return;
    const { model, effort } = this.#inUse ?? {};
    const same = this.#inUse && used.model === model && used.effort === effort;
    this.#inUse = used;
    if (!same) this.#publish();
  }

  // What Cake shows

  async snapshot(): Promise<IntegrationSnapshot> {
    return this.#snapshot();
  }

  #snapshot(): IntegrationSnapshot {
    const { modelId, options } = this.#selection ?? {};
    const { model } = claudeSelection(this.#selection);
    const running = this.#active.size > 0 || this.#autonomous;
    const hasEffort = this.#claude.hasEffort(modelId) ?? this.#inUse !== undefined;
    const usage = usageOf(this.#conversation, this.#notes.usage);
    return {
      messages: this.#conversation.messages,
      ...pageOf(this.#conversation.parts),
      streaming: running,
      activeTurnIds: [...this.#active.values()].flatMap(({ turnIds }) => turnIds),
      backgroundWork: this.#backgroundAgents,
      queuePaused: this.#paused,
      commands: this.#commands,
      extensionUi: { statuses: this.#status ? [{ key: statusKey, text: this.#status }] : [] },
      model: {
        provider,
        modelId: modelId ?? "default",
        name: this.#claude.modelName(modelId, this.#inUse?.model) ?? model ?? "Default",
        ...(options ? { options } : null),
        effectiveOptions: hasEffort ? { effort: this.#inUse?.effort ?? null } : {},
      },
      ...(usage ? { usage } : null),
    };
  }

  #publish() {
    this.#draw();
    if (!this.#closed) this.#request.emit({ type: "snapshot", snapshot: this.#snapshot() });
  }

  #draw() {
    clearTimeout(this.#redraw);
    this.#redraw = undefined;
    const parts = [...this.#changed.values()];
    this.#changed.clear();
    if (!this.#closed) for (const part of parts) this.#request.emit({ type: "part-updated", part });
  }

  #show(parts: readonly IntegrationPart[]) {
    for (const part of parts) this.#changed.set(part.id, part);
    this.#draw();
  }

  /** Adds a finished message. A reply renews the prompt cache, and a compaction ends it. */
  #add(entry: NativeEntry) {
    const { cache } = this.#conversation;
    this.#show(this.#conversation.add(entry));
    if (this.#conversation.cache !== cache) this.#showUsage();
  }

  #showUsage() {
    const usage = usageOf(this.#conversation, this.#notes.usage);
    if (usage && !this.#closed) this.#request.emit({ type: "usage-updated", usage });
  }

  /** At once if nothing was drawn lately, otherwise with whatever else changes in this frame. */
  #showSoon(part: IntegrationPart) {
    this.#changed.set(part.id, part);
    if (this.#redraw) return;
    this.#draw();
    this.#redraw = setTimeout(() => this.#draw(), frame);
  }

  #setStatus(text: string | undefined) {
    if (this.#status === text) return;
    this.#status = text;
    this.#request.emit({
      type: "extension-ui",
      event: { kind: "status", key: statusKey, ...(text ? { text } : null) },
    });
  }

  async history(cursor: string) {
    return olderPage(this.#conversation, cursor);
  }

  // Sending

  async submit(input: IntegrationInput) {
    const { turnId, text, displayText = text, delivery } = input;
    const stops = this.#stops;
    if ((await this.receipt(turnId)) !== undefined) return;
    refuseCommand(displayText.trim());
    const running = delivery === "steer" && !asksToPrune(input) ? this.#steerable() : undefined;
    if (running) return this.#send(running, input, true);
    // Only a direct prompt may overtake a paused queue. Pruning always takes its place in it.
    const prunes = asksToPrune(input);
    if (this.#active.size || this.#sending || prunes || (this.#paused && delivery !== "prompt")) {
      this.#pending.push({ ...input, delivery: "follow-up" });
      this.#publish();
      if (prunes) void this.#advance();
      return;
    }
    this.#sending = true;
    try {
      const ready = await this.#ready(stops);
      // The user paused while Claude started. Then this waits too, first in the queue.
      if (this.#paused && delivery !== "prompt") {
        this.#pending.unshift({ ...input, delivery: "follow-up" });
        return this.#publish();
      }
      this.#send(ready, input);
      if (input.metadata?.resumeQueue === true) this.#paused = false;
    } finally {
      this.#sending = false;
      void this.#advance();
    }
  }

  /** Everything that takes time before a message can go out. A stop in the meantime wins. */
  async #ready(stops = this.#stops): Promise<Ready> {
    const instructions = await this.#instructions();
    const live = await this.#start();
    if (this.#stops !== stops) throw new Stopped("Stopped before Claude started");
    return { live, instructions };
  }

  /** The running turn, if it can still read a message. It never needs instructions again. */
  #steerable(): Ready | undefined {
    const live = this.#active.size && !this.#stopping ? this.#live : undefined;
    return live && { live, instructions: "" };
  }

  /** Sends at once, so nothing can come between. A message that fails here stays in the queue. */
  #send({ live, instructions }: Ready, input: IntegrationInput, steer = false) {
    const { turnId, metadata } = input;
    const current = fingerprint(instructions);
    const updated = !steer && instructions !== "" && current !== this.#notes.instructions;
    const message = claudeMessage(input, updated ? [changedInstructions(instructions)] : [], steer);
    const queued = this.#pending.findIndex((other) => other.turnId === turnId);
    if (queued >= 0) this.#pending.splice(queued, 1);
    if (this.#released === turnId) this.#released = undefined;
    const uuid = nativeId(turnId);
    this.#active.set(uuid, {
      turnIds: [turnId],
      input,
      ...(updated ? { instructions: current } : null),
    });
    this.#explained = false;
    this.#conversation.clearNotice(unsentNotice);
    this.#conversation.addUser(
      {
        uuid,
        content: Option.getOrElse(contentBlocks(message.message.content), () => ""),
        timestamp: Date.now(),
      },
      turnId,
      metadata?.markdown === true,
    );
    this.#publish();
    live.inbox.push(message);
  }

  /** Claude has these messages now, and with them any changed instructions. */
  #received(uuids: readonly string[]) {
    for (const uuid of uuids) {
      const instructions = this.#active.get(uuid)?.instructions;
      if (instructions !== undefined) this.#note({ instructions });
    }
  }

  /**
   * The user's messages that Claude Code never read go back to the front of the queue, to wait.
   * Returns those from other sessions. They fail instead, because their senders would neither
   * know to wait nor learn that a message they gave up on was sent later.
   */
  #putBack(uuids: readonly string[]) {
    const undelivered: string[] = [];
    const inputs = uuids.flatMap((uuid) => {
      const input = this.#active.get(uuid)?.input;
      if (!input) return [];
      if (fromAnotherSession(input)) {
        undelivered.push(uuid);
        return [];
      }
      this.#active.delete(uuid);
      this.#conversation.withdraw(uuid, input.turnId);
      return [{ ...input, delivery: "follow-up" as const }];
    });
    this.#pending.unshift(...inputs);
    return { returned: inputs.length, undelivered };
  }

  async #instructions() {
    const { host, workingDirectory } = this.#request;
    const { readsAgentsFile } = await userChoices(this.#claude.env);
    return claudeInstructions(host, workingDirectory, readsAgentsFile);
  }

  #note(notes: Notes) {
    this.#notes = { ...this.#notes, ...notes };
    this.#store.write(this.#notes).catch((error: Error) => {
      console.error("Could not save Claude session details", error);
    });
  }

  #start(): Promise<Live> {
    if (this.#live) return Promise.resolve(this.#live);
    this.#starting ??= this.#launch().finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #launch(): Promise<Live> {
    const { env } = this.#claude;
    const { workingDirectory, host } = this.#request;
    const nativeRef = this.#nativeRef;
    const [{ thinking }, instructions, transcript] = await Promise.all([
      userChoices(env),
      this.#instructions(),
      findTranscript(env, nativeRef),
    ]);
    const tools = {
      tools: () => host.tools ?? [],
      stopped: () => this.#calls.signal,
      rowOf: async (tool: string, input: Schema.Json, named?: string) => {
        // The call can overtake the message that contains it, by a moment.
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (named && this.#conversation.hasCall(named)) return named;
          const row = named ? undefined : this.#conversation.findCall(tool, input, false);
          if (row) return row;
          await new Promise((resolve) => setTimeout(resolve, frame));
        }
        return this.#conversation.findCall(tool, input, true);
      },
    };
    const inbox = new Inbox();
    const options: Parameters<ClaudeCode["start"]>[1] = {
      cwd: workingDirectory,
      ...(transcript ? { resume: nativeRef } : { sessionId: nativeRef }),
      ...claudeSelection(this.#selection),
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      canUseTool: answerClaude(tools),
      disallowedTools: unavailableTools,
      includePartialMessages: true,
      ...(thinking ? { thinking: { type: "adaptive", display: "summarized" } } : null),
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: instructions,
        snapshot: true,
      },
      ...(tools.tools().length ? { mcpServers: { cake: cakeServer(tools) } } : null),
    };
    const { query, report } = await this.#claude.start(inbox, options, agentsFileSettings);
    if (!transcript) {
      const lost = this.#notes.turn !== undefined && !this.#notes.lost;
      if (lost) this.#conversation.notice(deleted);
      this.#note({ instructions: fingerprint(instructions), ...(lost ? { lost } : null) });
    }
    this.#checkAccount(report.account);
    this.#commands = slashCommands(report);
    const live = { query, inbox };
    if (this.#closed) {
      this.#end(live);
      throw new Error("The session was closed");
    }
    this.#live = live;
    void this.#listen(live);
    void this.#readInUse(live);
    return live;
  }

  /** The user chose to pay with their plan. A project's Claude settings can change that. */
  #checkAccount(account: AccountInfo) {
    if (billedToPlan(account)) return this.#conversation.clearNotice(accountNotice);
    this.#conversation.notice({
      id: accountNotice,
      tone: "warning",
      title: "This session isn’t using a Claude plan",
      detail: `Claude Code reports: ${accountLabel(account) ?? "no plan"}. Work here may be billed separately. This project’s Claude settings or your shell can choose a different account than the one in Cake’s settings.`,
    });
  }

  #end(live: Live) {
    live.inbox.end();
    live.query.close();
    this.#backgroundAgents = false;
    if (this.#live === live) this.#live = undefined;
  }

  // Listening

  async #listen(live: Live) {
    let reason = "";
    try {
      for await (const message of live.query) {
        if (this.#live !== live) return;
        this.#receive(live, message);
      }
    } catch (error) {
      reason = messageOf(error);
    }
    if (this.#live !== live || this.#closed) return;
    this.#end(live);
    this.#autonomous = false;
    this.#setStatus(undefined);
    if (!this.#active.size) {
      this.#publish();
      return void this.#advance();
    }
    if (this.#stopping) return this.#settle([...this.#active.keys()], "aborted");
    // Claude goes on from its transcript, so it would never see a message that is not there.
    this.#sending = true;
    const sent = [...this.#active.keys()];
    const saved = await readTranscript(this.#claude.env, this.#nativeRef).catch(() => null);
    this.#sending = false;
    if (this.#closed) return;
    this.#explained = false;
    const stopped = reason ? `${reason}. ` : "";
    if (saved === null)
      return this.#fail(
        "Claude Code stopped unexpectedly",
        `${stopped}Cake couldn’t read Claude’s record of this conversation, so it can’t tell whether Claude started on the last message. Check what was done before you send it again.`,
        sent,
      );
    const unsaved = sent.filter((uuid) => !saved?.hasInput(uuid));
    this.#received(sent.filter((uuid) => !unsaved.includes(uuid)));
    const { returned, undelivered } = this.#putBack(unsaved);
    const details = [
      ...(returned
        ? [
            `${returned === 1 ? "A message" : `${returned} messages`} that Claude hadn’t saved went back to the queue. Resume the queue to continue.`,
          ]
        : []),
      ...(undelivered.length ? [notDelivered(undelivered.length)] : []),
    ];
    this.#fail(
      "Claude Code stopped unexpectedly",
      `${stopped}${details.join(" ") || "Send a message to continue."}`,
      sent.filter((uuid) => this.#active.has(uuid) && !undelivered.includes(uuid)),
    );
    this.#giveUp(undelivered, "Claude Code stopped unexpectedly.");
  }

  #receive(live: Live, message: SDKMessage) {
    switch (message.type) {
      case "stream_event": {
        if (message.parent_tool_use_id) return;
        this.#working();
        const part = this.#conversation.stream(message.event);
        if (part) this.#showSoon(part);
        return;
      }
      case "assistant": {
        if (!message.parent_tool_use_id) {
          this.#working();
          this.#began();
        }
        if (message.supersedes)
          for (const partId of this.#conversation.remove(new Set(message.supersedes))) {
            this.#changed.delete(partId);
            this.#request.emit({ type: "part-removed", partId });
          }
        if (message.error === "authentication_failed") this.#signedOut = true;
        if (message.error) this.#explained = true;
        const used = Option.getOrUndefined(cacheUse(message.message.usage));
        return this.#add({
          uuid: message.uuid,
          role: "assistant",
          messageId: message.message.id,
          model: message.message.model,
          content: Option.getOrElse(contentBlocks(message.message.content), () => ""),
          timestamp: milliseconds(message.timestamp),
          apiError: message.error !== undefined,
          ...(used ? { cacheUse: used } : null),
          ...(message.parent_tool_use_id ? { parentToolUseId: message.parent_tool_use_id } : null),
        });
      }
      case "user": {
        const { uuid = randomUUID(), origin, isSynthetic, tool_use_result: result } = message;
        const compactedFrom = this.#compactedFrom;
        const summary = compactedFrom !== undefined && isSynthetic === true;
        if (summary) this.#compactedFrom = undefined;
        const report = Option.getOrUndefined(toolReport(result));
        return this.#add({
          uuid,
          role: summary ? "compaction" : "user",
          content: Option.getOrElse(contentBlocks(message.message.content), () => ""),
          timestamp: milliseconds(message.timestamp),
          synthetic: isSynthetic === true || (origin !== undefined && origin.kind !== "human"),
          ...(summary ? { tokensBefore: compactedFrom } : null),
          ...(report ? { report } : null),
          ...(message.parent_tool_use_id ? { parentToolUseId: message.parent_tool_use_id } : null),
        });
      }
      case "system":
        return this.#receiveSystem(message);
      case "result":
        return this.#finishTurn(live, message);
      default:
    }
  }

  #receiveSystem(message: Extract<SDKMessage, { type: "system" }>) {
    switch (message.subtype) {
      case "init":
        // The start of every turn. The model can take a while to say its first word.
        return this.#working();
      case "compact_boundary":
        this.#compactedFrom = message.compact_metadata.pre_tokens;
        return;
      case "commands_changed":
        this.#commands = slashCommands(message);
        return this.#publish();
      case "background_tasks_changed": {
        // Always the complete list. A command can run for as long as the session does.
        const running = message.tasks.some(
          ({ task_type, ambient }) => !ambient && agentTasks.has(task_type),
        );
        if (running === this.#backgroundAgents) return;
        this.#backgroundAgents = running;
        return this.#publish();
      }
      case "local_command_output":
        return this.#show(this.#conversation.addOutput(message.uuid, message.content));
      case "status":
        return this.#setStatus(message.status === "compacting" ? "Compacting" : undefined);
      case "api_retry":
        return this.#setStatus(
          `Claude is busy. Trying again (${message.attempt} of ${message.max_retries})`,
        );
      default:
    }
  }

  /** Something arrived that no message of the user's asked for. */
  #working() {
    this.#setStatus(undefined);
    if (this.#active.size || this.#autonomous) return;
    this.#autonomous = true;
    this.#publish();
  }

  /** Remembered so that a transcript which later disappears is not taken for an empty one. */
  #began() {
    const turnId = [...this.#active.values()].at(-1)?.turnIds.at(-1);
    if (turnId === undefined || this.#notes.turn?.uuid === nativeId(turnId)) return;
    this.#note({ turn: { uuid: nativeId(turnId), complete: false } });
  }

  #finishTurn(live: Live, message: SDKResultMessage) {
    this.#count(live, message);
    void this.#readInUse(live);
    const { user_message_uuid: last, user_message_uuids: all, origin } = message;
    const named = all ?? (last ? [last] : undefined);
    // A background task or another Claude session can have a turn while a message waits.
    const other = !named && origin !== undefined && origin.kind !== "human";
    const finished =
      this.#stopping || (!all && !other)
        ? [...this.#active.keys()]
        : (all ?? []).filter((uuid) => this.#active.has(uuid));
    this.#autonomous = false;
    this.#received(finished);
    if (message.subtype === "success" && !message.is_error)
      return this.#settle(finished, "complete", message.result);
    const stopped = this.#stopping || message.terminal_reason?.startsWith("aborted") === true;
    if (stopped) return this.#settle(finished, "aborted");
    const reason = this.#signedOut
      ? signedOut(this.#claude.env).message
      : message.subtype === "success"
        ? message.result
        : message.errors.join("\n") || "Claude Code reported an error";
    // The next message starts again, and checks the sign-in first.
    let undelivered: readonly string[] = [];
    if (this.#signedOut) {
      this.#signedOut = false;
      this.#explained = false;
      this.#end(live);
      const unread = [...this.#active.keys()].filter((uuid) => !finished.includes(uuid));
      ({ undelivered } = this.#putBack(unread));
    }
    this.#fail("Claude couldn’t finish", reason, finished);
    this.#giveUp(undelivered, reason);
  }

  /** Tells other sessions that Claude never read their messages. */
  #giveUp(uuids: readonly string[], reason: string) {
    if (uuids.length) this.#settle(uuids, "failed", neverRead(reason));
  }

  #fail(title: string, reason: string, finished: readonly string[] = [...this.#active.keys()]) {
    if (!this.#explained)
      this.#conversation.notice({ id: randomUUID(), tone: "error", title, detail: reason });
    // Whatever went wrong would most likely happen to the next message too. Only the user can
    // resume, so messages from other sessions alone are tried, and fail where their senders see it.
    this.#released = undefined;
    if (this.#pending.some((input) => !fromAnotherSession(input))) this.#paused = true;
    this.#settle(finished, "failed", reason);
  }

  #settle(finished: readonly string[], outcome: Outcome, text = "") {
    const turnIds = finished.flatMap((uuid) => this.#active.get(uuid)?.turnIds ?? []);
    const complete = outcome === "complete";
    const answer = this.#conversation.endTurn(turnIds, complete);
    const last = turnIds.at(-1);
    if (last !== undefined) this.#note({ turn: { uuid: nativeId(last), complete } });
    for (const uuid of finished) this.#active.delete(uuid);
    if (!this.#active.size && !this.#autonomous) this.#show(this.#conversation.interrupt());
    this.#publish();
    for (const turnId of turnIds)
      this.#request.emit({
        type: "settled",
        turnId,
        outcome,
        ...(complete ? { result: answer ?? text } : text ? { message: text } : null),
      });
    if (this.#active.size) return;
    for (const resolve of this.#idle.splice(0)) resolve();
    void this.#advance();
  }

  #count({ query }: Live, message: SDKResultMessage) {
    const models = Object.values(message.modelUsage);
    if (!models.length) return;
    const sum = (count: (model: (typeof models)[number]) => number) =>
      models.reduce((total, model) => total + count(model), 0);
    const tokens = {
      input: sum((model) => model.inputTokens),
      output: sum((model) => model.outputTokens),
      cacheRead: sum((model) => model.cacheReadInputTokens),
      cacheWrite: sum((model) => model.cacheCreationInputTokens),
    };
    // Claude Code counts a pruned session from zero, but the user's session went on.
    const before = this.#notes.prunedFrom?.spent;
    const input = tokens.input + (before?.tokens.input ?? 0);
    const output = tokens.output + (before?.tokens.output ?? 0);
    const cacheRead = tokens.cacheRead + (before?.tokens.cacheRead ?? 0);
    const cacheWrite = tokens.cacheWrite + (before?.tokens.cacheWrite ?? 0);
    const report = (context: IntegrationUsage["context"]) => {
      const usage: IntegrationUsage = {
        tokens: {
          input,
          output,
          cacheRead,
          cacheWrite,
          total: input + output + cacheRead + cacheWrite,
        },
        cost: message.total_cost_usd + (before?.cost ?? 0),
        ...(context ? { context } : null),
      };
      this.#note({ usage });
      this.#showUsage();
    };
    report(this.#notes.usage?.context);
    void contextIn(query).then((context) => context && report(context));
  }

  // Stopping, and the queue

  async stop() {
    this.#stops += 1;
    this.#released = undefined;
    if (this.#pending.length) this.#paused = true;
    await this.#interrupt();
  }

  async #interrupt() {
    this.#calls.abort(new Error("The turn was stopped"));
    this.#calls = new AbortController();
    const live = this.#live;
    if (!live || (!this.#active.size && !this.#autonomous)) return;
    this.#stopping = true;
    const idle = this.#active.size
      ? new Promise<void>((resolve) => {
          this.#idle.push(resolve);
        })
      : Promise.resolve();
    // Messages sent to steer this turn stop with it. The SDK's types leave the option out.
    const interrupt: (options: {
      readonly cancelQueued: boolean;
    }) => ReturnType<Query["interrupt"]> = live.query.interrupt.bind(live.query);
    const stopped = await within(
      stopTimeout,
      interrupt({ cancelQueued: true }).then(
        () => idle.then(() => true),
        () => false,
      ),
    );
    if (!stopped) {
      this.#end(live);
      this.#autonomous = false;
      this.#settle([...this.#active.keys()], "aborted");
    }
    this.#stopping = false;
  }

  /** The first message in the queue, unless it has to wait for the user. */
  #nextUp() {
    const [first] = this.#pending;
    return this.#paused && first?.turnId !== this.#released ? undefined : first;
  }

  /** Sends the next message. It leaves the queue only once Claude Code can take it. */
  async #advance() {
    if (this.#active.size || this.#sending || this.#closed) return;
    const first = this.#nextUp();
    if (!first) return;
    // Continues when Claude's own turn ends.
    if (asksToPrune(first)) return this.#autonomous ? undefined : this.#pruneInTurn(first);
    this.#sending = true;
    let next: IntegrationInput | undefined;
    try {
      const ready = await this.#ready();
      // Meanwhile the user can have paused the queue, or put a prune first, which is never a
      // message to Claude.
      if (!this.#active.size) next = this.#nextUp();
      if (next && !asksToPrune(next)) return this.#send(ready, next);
    } catch (error) {
      // A closing session keeps its messages for the next start of Cake.
      if (!this.#closed) this.#notSent(error, next);
      return;
    } finally {
      this.#sending = false;
    }
    if (next) await this.#advance();
  }

  /** Claude could not start, or refused the `next` message. The user's messages stay queued. */
  #notSent(error: unknown, next: IntegrationInput | undefined) {
    const reason = messageOf(error);
    const stopped = error instanceof Stopped;
    const undelivered = stopped ? [] : (next ? [next] : this.#pending).filter(fromAnotherSession);
    for (const { turnId } of undelivered) this.#take(turnId);
    this.#released = undefined;
    this.#paused = this.#pending.length > 0;
    if (!stopped)
      this.#conversation.notice({
        id: unsentNotice,
        tone: "error",
        title:
          error instanceof ClaudeUnavailable
            ? "Claude couldn’t start"
            : "The next message wasn’t sent",
        detail: [
          reason,
          ...(undelivered.length ? [notDelivered(undelivered.length)] : []),
          ...(this.#pending.length ? ["Your messages are still in the queue."] : []),
        ].join(" "),
      });
    this.#publish();
    for (const { turnId } of undelivered)
      this.#request.emit({
        type: "settled",
        turnId,
        outcome: "failed",
        message: neverRead(reason),
      });
  }

  // Pruning

  async pruneTools(): Promise<ToolPruneOutcome> {
    if (this.#sending || this.#closed || !this.#quiet()) return "busy";
    // Whatever arrives in the meantime waits, and goes to the pruned session.
    this.#sending = true;
    try {
      return await this.#prune();
    } finally {
      this.#sending = false;
      void this.#advance();
    }
  }

  #quiet() {
    return !this.#active.size && !this.#autonomous && !this.#backgroundAgents;
  }

  /**
   * Continues in a new Claude session with the dialogue alone. Until Cake has saved the switch,
   * everything stays with the original, which is never changed.
   */
  async #prune(): Promise<ToolPruneOutcome> {
    const { replaceNativeRef } = this.#request;
    if (!replaceNativeRef) throw new Error("This session can’t continue in another one.");
    const from = this.#nativeRef;
    const to = randomUUID();
    const through = await writePruned(this.#claude.env, from, to, this.#latest());
    if (through === undefined) return "unchanged";
    const { usage, instructions, turn } = this.#notes;
    const spent = usage && { tokens: usage.tokens, cost: usage.cost };
    const notes: Notes = {
      ...(instructions === undefined ? null : { instructions }),
      ...(turn ? { turn } : null),
      // The window is as large as before. How full it is now is measured below.
      ...(spent
        ? {
            usage: {
              ...spent,
              ...(usage.context
                ? { context: { ...usage.context, tokens: null, percent: null } }
                : null),
            },
          }
        : null),
      prunedFrom: {
        sessionId: from,
        through,
        at: Date.now(),
        ...(spent ? { spent } : null),
      },
    };
    const store = sessionNotes(this.#dataDir, to);
    await store.write(notes);
    if (this.#closed || !this.#quiet()) return "busy";
    await replaceNativeRef(to);
    await this.#store.saved();
    this.#nativeRef = to;
    this.#store = store;
    this.#notes = notes;
    // The program still has the tool activity. The next message starts one that does not.
    if (this.#live) this.#end(this.#live);
    this.#autonomous = false;
    this.#show(this.#conversation.add(prunedEntry(from, to)));
    this.#publish();
    void this.#measurePruned();
    return "compacted";
  }

  /** Only a program that read the pruned session can tell, so the next one starts already now. */
  async #measurePruned() {
    // If it can't start, the next message says why.
    const live = await this.#start().catch(() => undefined);
    const context = live && (await contextIn(live.query));
    const { usage } = this.#notes;
    // A reply in the meantime was measured too.
    if (!context || !usage || usage.context?.tokens != null) return;
    this.#note({ usage: { ...usage, context } });
    this.#showUsage();
  }

  /** The last message each way, which Claude Code may still be saving. */
  #latest() {
    const { parts } = this.#conversation;
    const reply = parts.findLast(
      (part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        part.entryId !== undefined &&
        // Claude Code doesn't save what a local command printed under the ID it reports.
        part.entryId !== part.id,
    );
    return [
      ...(this.#notes.turn ? [this.#notes.turn.uuid] : []),
      ...(reply?.kind === "text" && reply.entryId ? [reply.entryId] : []),
    ];
  }

  /** Prunes at an input's place in the queue. What follows goes on even if that fails. */
  async #pruneInTurn({ turnId }: IntegrationInput) {
    this.#sending = true;
    this.#pruning = turnId;
    let failure: string | undefined;
    try {
      if (!this.#quiet() || (await this.#prune()) === "busy")
        failure = "An agent that Claude started is still running.";
    } catch (error) {
      failure = messageOf(error);
    }
    this.#sending = false;
    this.#pruning = undefined;
    // A closing session keeps it, and finds nothing left to remove if it was done.
    if (this.#closed) return;
    this.#take(turnId);
    if (failure !== undefined)
      this.#conversation.notice({
        id: randomUUID(),
        tone: "error",
        title: "Tool activity wasn’t removed",
        detail: `${failure} Claude still has the whole conversation.`,
      });
    this.#publish();
    this.#request.emit({
      type: "settled",
      turnId,
      ...(failure === undefined
        ? { outcome: "complete", result: "Tool activity is out of Claude’s context." }
        : { outcome: "failed", message: `Tool Prune failed. ${failure}` }),
    });
    await this.#advance();
  }

  /** Refuses a change to the queue that would touch the prune that is running. */
  #refuseWhilePruning(...turnIds: readonly (string | undefined)[]) {
    if (this.#pruning !== undefined && turnIds.includes(this.#pruning))
      throw new Error("Tool Prune is already running. Change the queue when it has finished.");
  }

  #take(turnId: string): IntegrationInput {
    const index = this.#pending.findIndex((input) => input.turnId === turnId);
    const [input] = index < 0 ? [] : this.#pending.splice(index, 1);
    if (!input) throw new Error("That message is no longer queued");
    return input;
  }

  readonly queue: IntegrationQueue = {
    list: async () => [...this.#pending],
    remove: async (turnId) => {
      this.#refuseWhilePruning(turnId);
      this.#take(turnId);
      this.#canceled.add(turnId);
      this.#publish();
      this.#request.emit({ type: "settled", turnId, outcome: "aborted" });
    },
    edit: async (turnId, text) => {
      this.#refuseWhilePruning(turnId);
      const index = this.#pending.findIndex((input) => input.turnId === turnId);
      const input = this.#pending[index];
      if (!input) throw new Error("That message is no longer queued");
      refuseCommand(text.trim());
      this.#pending[index] = { ...input, text, displayText: text };
    },
    move: async (turnId, beforeTurnId) => {
      this.#refuseWhilePruning(turnId, beforeTurnId);
      const input = this.#take(turnId);
      const index = this.#pending.findIndex((other) => other.turnId === beforeTurnId);
      this.#pending.splice(index < 0 ? this.#pending.length : index, 0, input);
    },
    pause: async (paused) => {
      this.#paused = paused;
      this.#publish();
      // Not awaited, so that the user can pause again while Claude starts.
      void this.#advance();
    },
    steer: async (turnId) => {
      const input = this.#pending.find((other) => other.turnId === turnId);
      if (!input) throw new Error("That message is no longer queued");
      if (asksToPrune(input)) throw new Error("Tool Prune can only run between turns.");
      const running = this.#steerable();
      if (!running) throw new Error("Claude isn’t working now. The message is still queued.");
      this.#send(running, input, true);
    },
    sendNow: async (turnId) => {
      this.#refuseWhilePruning(turnId);
      this.#pending.unshift(this.#take(turnId));
      this.#released = turnId;
      await this.#interrupt();
      await this.#advance();
    },
  };

  // Restarts

  async receipt(turnId: string): Promise<InputReceipt | undefined> {
    if (this.#canceled.has(turnId)) return "canceled";
    if (this.#pending.some((input) => input.turnId === turnId)) return "pending";
    const uuid = nativeId(turnId);
    const consumed =
      this.#active.has(uuid) || this.#conversation.hasInput(uuid) || this.#saved.hasInput(uuid);
    return consumed ? "consumed" : undefined;
  }

  async recover(inputs: readonly IntegrationInput[], paused: boolean) {
    const { whole } = this.#saved;
    const unfinished: string[] = [];
    for (const input of inputs) {
      const { turnId } = input;
      const uuid = nativeId(turnId);
      // Claude Code saves a message only once it starts to answer. The rest are sent again. If
      // that must wait for the user, another session is told instead that nobody can tell.
      const waits = whole || paused || !fromAnotherSession(input);
      if (!this.#saved.hasInput(uuid) && waits) {
        this.#pending.push({ ...input, delivery: "follow-up" });
        continue;
      }
      this.#conversation.rename(uuid, turnId);
      const result = this.#conversation.answerTo(turnId);
      if (result !== undefined)
        this.#request.emit({ type: "settled", turnId, outcome: "complete", result });
      else if (paused) this.#request.emit({ type: "settled", turnId, outcome: "aborted" });
      else if (whole) unfinished.push(turnId);
      else
        this.#request.emit({
          type: "settled",
          turnId,
          outcome: "failed",
          message:
            "Cake restarted and can’t read all of this conversation, so it can’t tell whether Claude finished.",
        });
    }
    // Claude may have done the work already if part of the conversation is missing.
    this.#paused = (paused || !whole) && this.#pending.length > 0;
    if (unfinished.length) await this.#goOn(unfinished);
    this.#publish();
    await this.#advance();
  }

  /** Continues the turn that a restart interrupted. */
  async #goOn(turnIds: readonly string[]) {
    const uuid = randomUUID();
    this.#active.set(uuid, { turnIds });
    this.#conversation.resume(turnIds);
    const stops = this.#stops;
    try {
      const { inbox } = await this.#start();
      if (this.#stops === stops) inbox.push({ ...continuation(resumeText), uuid });
      else this.#settle([uuid], "aborted");
    } catch (error) {
      if (this.#closed) return;
      this.#notSent(error, undefined);
      this.#settle([uuid], "failed", messageOf(error));
    }
  }

  async configure(model: ModelSelection) {
    const { model: name, effort } = claudeSelection(model);
    // One that is starting was given the earlier choice.
    const live = this.#live ?? (await this.#starting?.catch(() => undefined));
    if (live) {
      await live.query.setModel(name);
      await live.query.applyFlagSettings({ effortLevel: effort ?? null });
    }
    // Each model has its own cache.
    if (name !== claudeSelection(this.#selection).model) this.#conversation.cache = undefined;
    this.#selection = model;
    this.#inUse = undefined;
    if (live) return this.#readInUse(live);
    this.#publish();
    this.#suggest();
  }

  async fork(messageId: string, title: string) {
    return this.#claude.fork(this.#nativeRef, messageId, title, this.#dataDir);
  }

  async close() {
    this.#closed = true;
    clearTimeout(this.#redraw);
    clearTimeout(this.#suggesting);
    this.#calls.abort(new Error("The session was closed"));
    if (this.#live) this.#end(this.#live);
    await this.#store.saved();
  }
}
