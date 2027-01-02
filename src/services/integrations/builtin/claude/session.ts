import { agentProcess, type AgentProcess } from "../../../diagnostics/agent-process";
import { randomUUID } from "node:crypto";
import type {
  AccountInfo,
  HookInput,
  HookJSONOutput,
  Query,
  SDKMessage,
  SDKResultMessage,
  SDKSessionStateChangedMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Option, Predicate, Schema } from "effect";
import type {
  InputReceipt,
  IntegrationContextOutline,
  IntegrationCommand,
  IntegrationInput,
  IntegrationPart,
  IntegrationQueue,
  IntegrationSkill,
  IntegrationSession,
  IntegrationSnapshot,
  IntegrationUsage,
  ModelSelection,
  OpenSessionRequest,
  ToolPruneOutcome,
} from "../../../../integration-sdk";
import { queueUnsentNoticeId } from "../../../../contracts/conversations/conversation-notice";
import {
  neverReadMessage,
  notDeliveredNotice,
  QueueStopped,
  returnedNotice,
  SessionQueue,
} from "../../host-queue";
import { resumeText } from "../../input-context";
import { BackgroundJobs, calledCommand, leftRunning, type BackgroundTask } from "./background";
import {
  claudeSelection,
  contextIn,
  detailedContext,
  inUse,
  provider,
  refuseCommand,
  slashCommands,
  within,
  withoutOwnTools,
  type ClaudeCode,
  type InUse,
} from "./claude";
import { contextOutline } from "./context";
import type { Conversation } from "./conversation";
import { deleted, prunedEntry, type SavedConversation } from "./history";
import { claudeMessage, continuation, nativeId } from "./input";
import { claudeInstructions, fingerprint, systemPrompt } from "./instructions";
import {
  cacheUse,
  contentBlocks,
  findTranscript,
  readSent,
  readTranscript,
  toolReport,
  type NativeEntry,
} from "./native";
import {
  accountLabel,
  billedToPlan,
  ClaudeUnavailable,
  minimalEnvironment,
  claudeShell,
  sessionSettings,
  shellVariable,
  signedOut,
  userChoices,
} from "./program";
import { planLimitNotice } from "./plan-usage";
import { olderPage, pageOf, usageOf } from "./snapshot";
import { sessionNotes, type Notes } from "./store";
import { writePruned } from "./prune";
import { pluginCommand, skillPlugins } from "./skill-plugins";
import { expandedEntry, loadedSkill, skillCall, typedSkill } from "./skills";
import { cakeServer, refusals, toolOutput } from "./tools";

/**
 * Claude Code's own tools that Cake offers. Cake has sessions, forks, worktrees, schedules and
 * questions itself. Tools of MCP servers are not affected.
 */
const claudeTools = [
  "Bash",
  "Read",
  "Edit",
  "Write",
  "WebSearch",
  "WebFetch",
  "Skill",
  // Loads the tools of MCP servers, and the ones below, only when Claude needs them.
  "ToolSearch",
  // For commands in the background. Bash tells Claude to wait for one with Monitor.
  "TaskStop",
  "Monitor",
  // What MCP servers offer besides tools. Claude Code lists these only if a server has some.
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  "ReadMcpResourceDirTool",
];
/** A read-only subagent has nothing to edit, and its task names a skill's file if it needs one. */
const notInMinimalContext = new Set(["Edit", "Write", "Skill"]);
/** It needs `cake` only to read what was shared with it, which its message then says. */
const onDemandInMinimalContext = new Set(["cake"]);
const stopTimeout = 5_000;
const measureTimeout = 1_000;
/** Starting Claude Code to measure a pruned session takes longer. */
const lastMeasureTimeout = 5_000;
/** Background tasks in which a model works, unlike a shell command or a monitor. */
const agentTasks = new Set(["local_agent", "remote_agent", "local_workflow"]);
/** Streaming text is redrawn at most this often. */
const frame = 50;
const suggestAfter = 500;
const statusKey = "claude";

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
  readonly observer: AgentProcess;
  readonly query: Query;
  readonly inbox: Inbox;
  /** Every message it was given. It would drop another one with the same ID without a word. */
  readonly given: Set<string>;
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
  /** It steers a turn. Claude reads it after the step it is in. */
  readonly steers?: boolean;
  /** The message after it, which Claude answers together with this one. */
  readonly together?: string;
}
interface UnreadReport {
  /** False if the task was stopped or left without a report, so that maybe no turn follows. */
  readonly expected: boolean;
  /** It was there before the latest result of a tool, so Claude's next request carries it. */
  readonly inTime?: true;
}
/** How a turn ended that was asked to stop. */
interface Ended {
  readonly outcome: Outcome;
  readonly text?: string;
  /** The messages it had read, as far as Claude Code says. */
  readonly read: readonly string[];
}

/** Claude Code reports these, but the SDK's types leave them out. */
const isLifecycle = Schema.is(
  Schema.Struct({
    type: Schema.Literal("command_lifecycle"),
    command_uuid: Schema.String,
    state: Schema.String,
  }),
);
/** This method too. It answers whether the message was still waiting. */
const canRecall = (
  query: Query,
): query is Query & { readonly cancelAsyncMessage: (uuid: string) => Promise<boolean> } =>
  "cancelAsyncMessage" in query;

/**
 * Ends the turn and drops everything that would start another one: messages, which the answer
 * lists, and reports of background tasks. The SDK's types leave the option out.
 */
const cancelAll = (query: Query) => {
  const interrupt: (options: { readonly cancelQueued: boolean }) => ReturnType<Query["interrupt"]> =
    query.interrupt.bind(query);
  return interrupt({ cancelQueued: true });
};

const unclear = {
  title: "Cake can’t tell whether Claude goes on",
  detail:
    "Something in the background ended, and this Claude Code doesn’t say whether Claude will continue. Send a message to continue.",
};

const hasToolResult = (content: NativeEntry["content"]) =>
  !Predicate.isString(content) && content.some(({ type }) => type === "tool_result");

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Why a turn did not succeed. */
const failure = (message: SDKResultMessage) =>
  (message.subtype === "success" ? message.result : message.errors.join("\n")) ||
  "Claude Code reported an error";

/** Each of these is shown once, where it last applied. */
const accountNotice = "claude-account";

type Outcome = "complete" | "failed" | "aborted";

const milliseconds = (timestamp: string | undefined) => {
  const parsed = timestamp ? Date.parse(timestamp) : Number.NaN;
  return Number.isNaN(parsed) ? Date.now() : parsed;
};

/**
 * One Cake session on the user's Claude Code. Cake's shared `SessionQueue` holds the queue and
 * sends one message at a time, because Claude Code merges waiting messages and cannot give one
 * back for editing. The program starts with the first message, so looking at a session costs nothing.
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
  /** Claude Code's count of the context after the last reply or compaction. */
  #measuring: Promise<void> = Promise.resolve();
  /** Counts are numbered as Cake asks for them. One before `valid` tells of an older context. */
  readonly #counts = { asked: 0, valid: 0 };
  #commands: readonly IntegrationCommand[] = [];
  #skills: readonly IntegrationSkill[] = [];
  #status: string | undefined;

  #live: Live | undefined;
  #starting: Promise<Live> | undefined;
  startingSince: number | undefined;
  /** What Claude Code is answering, by its ID for each message. */
  readonly #active = new Map<string, Active>();
  /** Messages in there that Claude has begun to read. */
  readonly #read = new Set<string>();
  /** Claude Code says when it reads a message. */
  #tellsReads = false;
  /** Claude is working by itself, for example after a background command finished. */
  #autonomous = false;
  /** An agent that Claude started in the background is running, with or without a turn. */
  #backgroundAgents = false;
  /** So is anything else in the background, such as a shell command. */
  #backgroundCommands = false;
  #backgroundTasks: readonly BackgroundTask[] = [];
  readonly #jobs = new BackgroundJobs(
    () => this.#publish(),
    (jobId, at) => this.#request.emit({ type: "background-output", jobId, at }),
  );
  /** The commands of calls without a result yet, by call. */
  readonly #calledCommands = new Map<string, string>();
  /** What ended in the background, by task, while Claude can still get a turn to read about it. */
  readonly #unreadReports = new Map<string, UnreadReport>();
  /** The one that the running turn is about, if Claude takes it by itself. */
  #reportAtStart: string | undefined;
  /** The user stops what runs in the background. */
  #halting = false;
  /** Something runs in the background or did, and Claude Code can still go on with a turn. */
  #goesOn = false;
  /** What Claude Code last said it is doing. It is idle only once no turn follows by itself. */
  #programState: SDKSessionStateChangedMessage["state"] | undefined;
  /** Resolves when the turn that is asked to stop has ended. */
  #stopping: PromiseWithResolvers<Ended> | undefined;
  /** The chat finishes the running reply in another session. */
  #leaving = false;
  /** The user asked to stop after this step. It ends with the run. */
  #stopsAfterStep = false;
  /** The step is over, and Claude Code is ending the turn for that. */
  #endsAfterStep = false;
  /** A steering message was sent that Claude reads after the step it is in. */
  #steered = false;
  /** Skills that Claude ran, by call, whose text comes next. */
  readonly #skillCalls = new Map<string, string>();
  /** The latest error that Claude Code showed in place of a reply. */
  #refusal: string | undefined;
  /** Ends the Cake tool calls and questions of the turn that is stopped. */
  #calls = new AbortController();
  #compactedFrom: number | undefined;
  #signedOut = false;
  /** Claude Code said which limit refuses this turn. */
  #limitReported = false;
  /** A limit of the plan was reported during this turn. */
  #planOut = false;
  /** Claude's latest reply is the refusal, so it did not go on after it. */
  #refusedByPlan = false;
  #explained = false;
  #closed = false;
  readonly #closing = new AbortController();

  readonly #changed = new Map<string, IntegrationPart>();
  #redraw: NodeJS.Timeout | undefined;
  readonly #suggesting: NodeJS.Timeout;
  readonly #queue: SessionQueue<Ready>;
  readonly queue: IntegrationQueue;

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
    this.#queue = new SessionQueue<Ready>({
      name: "Claude",
      hasActive: () => this.#active.size > 0,
      isAutonomous: () => this.#autonomous,
      validateInput: refuseCommand,
      prepare: (isStopped) => this.#ready(isStopped),
      send: (ready, input, earlier) => this.#send(ready, input, { earlier }),
      readsTogether: true,
      canSteer: () => Boolean(this.#steerable()),
      steer: (input) => {
        const running = this.#steerable();
        if (!running) throw new Error("Claude isn’t working now. The message is still queued.");
        this.#send(running, input, { steer: true });
      },
      unread: () => this.#unread().map(({ input }) => ({ ...input, delivery: "steer" })),
      recall: (turnId) => this.#recall(turnId),
      interrupt: () => this.#interrupt(),
      runPrune: () => this.#pruneInTurn(),
      isConsumed: (turnId) => {
        const uuid = this.#givenId(turnId);
        return (
          this.#active.has(uuid) ||
          this.#conversation.hasInput(uuid) ||
          this.#saved.hasInput(nativeId(turnId))
        );
      },
      publish: () => this.#publish(),
      emit: (event) => this.#request.emit(event),
      onUnsentNotice: (notice) => {
        if (notice) this.#conversation.notice(notice);
        else this.#conversation.clearNotice(queueUnsentNoticeId);
      },
      startErrorTitle: (error) =>
        error instanceof ClaudeUnavailable ? "Claude couldn’t start" : undefined,
    });
    this.queue = this.#queue.queue;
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
    const asking = this.#plugins().then((plugins) =>
      current()
        ? this.#claude.report(this.#request.workingDirectory, { selection, plugins })
        : undefined,
    );
    void asking.then(
      (report) => {
        if (!report || !current()) return;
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
    // Whoever asks after a turn may decide by its context whether the next one still fits.
    await within(measureTimeout, this.#measuring);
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
      activeTurnIds: [...this.#active].flatMap(([uuid, { turnIds }]) =>
        this.#waits(uuid) ? [] : turnIds,
      ),
      backgroundWork: this.#backgroundAgents,
      backgroundCommand: this.#backgroundCommands || (this.#goesOn && !this.#backgroundAgents),
      backgroundJobs: this.#jobs.list,
      queuePaused: this.#queue.paused,
      ...(running && !this.#stopping ? { stopsAfterStep: this.#stopsAfterStep } : null),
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

  backgroundJobOutput(jobId: string) {
    return this.#jobs.output(jobId);
  }

  // Sending

  async submit(input: IntegrationInput, signal?: AbortSignal) {
    return this.#queue.submit(input, signal);
  }

  /** Everything that takes time before a message can go out. A stop in the meantime wins. */
  async #ready(isStopped: () => boolean): Promise<Ready> {
    const instructions = await this.#instructions();
    const live = await this.#start();
    if (isStopped()) throw new QueueStopped("Stopped before Claude started");
    return { live, instructions };
  }

  /** The running turn, if it can still read a message. It never needs instructions again. */
  #steerable(): Ready | undefined {
    const ending = this.#stopping || this.#leaving || this.#endsAfterStep;
    const live = this.#active.size && !ending ? this.#live : undefined;
    return live && { live, instructions: "" };
  }

  /**
   * Sends at once, so nothing can come between. A message that fails here stays in the queue.
   * Claude reads `earlier` messages together with this one, and answers them all in one turn.
   */
  #send(
    { live, instructions }: Ready,
    input: IntegrationInput,
    {
      steer = false,
      earlier = [],
    }: { readonly steer?: boolean; readonly earlier?: readonly IntegrationInput[] },
  ) {
    const current = fingerprint(instructions);
    // A fork goes on with the prompt it was copied with. Its first message says what is new.
    const updated =
      !steer && !this.#request.fork && instructions !== "" && current !== this.#notes.instructions;
    const uuid = this.#nextId(live, input.turnId);
    const messages = [
      ...earlier.map((item) => ({
        item,
        message: {
          ...claudeMessage(item, [], false),
          uuid: this.#nextId(live, item.turnId),
          // Claude Code adds it to the conversation without starting a turn.
          shouldQuery: false,
        },
        active: { together: uuid },
      })),
      {
        item: input,
        message: {
          ...claudeMessage(input, updated ? [changedInstructions(instructions)] : [], steer),
          uuid,
        },
        active: { steers: steer, ...(updated ? { instructions: current } : null) },
      },
    ];
    this.#noteGiven(
      messages.map(({ item, message, active }) => ({
        turnId: item.turnId,
        uuid: message.uuid,
        together: "together" in active,
      })),
    );
    this.#explained = false;
    this.#conversation.clearNotice(queueUnsentNoticeId);
    for (const { item, message, active } of messages) {
      const { turnId, metadata } = item;
      live.given.add(message.uuid);
      this.#active.set(message.uuid, { turnIds: [turnId], input: item, ...active });
      this.#conversation.addUser(
        {
          uuid: message.uuid,
          content: Option.getOrElse(contentBlocks(message.message.content), () => ""),
          timestamp: Date.now(),
        },
        turnId,
        metadata?.markdown === true,
      );
    }
    this.#publish();
    if (steer) this.#steered = true;
    for (const { message } of messages) live.inbox.push(message);
  }

  /** What to call a message that Claude Code gets now. */
  #nextId(live: Live, turnId: string) {
    const uuid = nativeId(turnId);
    return live.given.has(uuid) ? randomUUID() : uuid;
  }

  /** What a message was called when Claude Code last got it. */
  #givenId(turnId: string): string {
    const uuid = nativeId(turnId);
    const again = Object.entries(this.#notes.givenAgain ?? {}).findLast(
      ([, { id }]) => id === uuid,
    );
    return again?.[0] ?? uuid;
  }

  #noteGiven(
    given: readonly {
      readonly turnId: string;
      readonly uuid: string;
      readonly together: boolean;
    }[],
  ) {
    const ids = new Set<string>(given.map(({ turnId }) => nativeId(turnId)));
    const known = Object.entries(this.#notes.givenAgain ?? {});
    // Claude never read what it was given before under another ID.
    const others = known.filter(([, { id }]) => !ids.has(id));
    const again = given.flatMap(({ turnId, uuid, together }) => {
      const id = nativeId(turnId);
      return uuid === id && !together
        ? []
        : [[uuid, { id, ...(together ? { together } : null) }] as const];
    });
    if (again.length || others.length < known.length)
      this.#note({ givenAgain: Object.fromEntries([...others, ...again]) });
  }

  /** A steering message that Claude has not read, as far as Claude Code says when it does. */
  #waits(uuid: string) {
    return this.#tellsReads && this.#active.get(uuid)?.steers === true && !this.#read.has(uuid);
  }

  #unread() {
    return [...this.#active].flatMap(([uuid, { input }]) =>
      input && this.#waits(uuid) ? [{ uuid, input }] : [],
    );
  }

  async #recall(turnId: string) {
    const live = this.#live;
    const waiting = this.#unread().find(({ input }) => input.turnId === turnId);
    if (!live || !waiting || !canRecall(live.query)) return false;
    if (!(await live.query.cancelAsyncMessage(waiting.uuid))) return false;
    this.#forget(waiting.uuid);
    this.#conversation.withdraw(waiting.uuid, turnId);
    return true;
  }

  #forget(uuid: string) {
    this.#active.delete(uuid);
    this.#read.delete(uuid);
  }

  /** Claude has these messages now, and with them any changed instructions. */
  #received(uuids: readonly string[]) {
    for (const uuid of uuids) {
      const instructions = this.#active.get(uuid)?.instructions;
      if (instructions !== undefined) this.#note({ instructions });
    }
  }

  /**
   * The user's messages that Claude Code never read go back to the queue, to wait for the next one.
   * Returns those from other sessions. They fail instead, because their senders would neither
   * know to wait nor learn that a message they gave up on was sent later.
   */
  #putBack(uuids: readonly string[]) {
    const inputs: IntegrationInput[] = [];
    const byTurnId = new Map<string, string>();
    for (const uuid of uuids) {
      const input = this.#active.get(uuid)?.input;
      if (!input) continue;
      inputs.push(input);
      byTurnId.set(input.turnId, uuid);
    }
    const { returned, undelivered } = this.#queue.putBack(inputs);
    const undeliveredIds = new Set(undelivered.map(({ turnId }) => turnId));
    const undeliveredUuids: string[] = [];
    for (const input of inputs) {
      const uuid = byTurnId.get(input.turnId)!;
      if (undeliveredIds.has(input.turnId)) {
        undeliveredUuids.push(uuid);
      } else {
        this.#forget(uuid);
        this.#conversation.withdraw(uuid, input.turnId);
      }
    }
    return { returned, undelivered: undeliveredUuids };
  }

  async #instructions() {
    const { readsAgentsFile } = await userChoices(this.#claude.env);
    return claudeInstructions(this.#request, readsAgentsFile);
  }

  #note(notes: Notes) {
    this.#notes = { ...this.#notes, ...notes };
    this.#store.write(this.#notes).catch((error: Error) => {
      console.error("Could not save Claude session details", error);
    });
  }

  #start(): Promise<Live> {
    if (this.#live) return Promise.resolve(this.#live);
    if (this.#starting) return this.#starting;
    this.startingSince = Date.now();
    this.#starting = this.#launch().finally(() => {
      this.#starting = undefined;
      this.startingSince = undefined;
    });
    return this.#starting;
  }

  /** The skills that Claude Code doesn't find by itself. Without them the session still works. */
  async #plugins() {
    const { host, workingDirectory, minimalContext, onlyHostTools } = this.#request;
    if (minimalContext || onlyHostTools || !host.commandSkills) return [];
    try {
      this.#skills = await host.commandSkills();
      return await skillPlugins(this.#claude.env, this.#dataDir, workingDirectory, this.#skills);
    } catch (error) {
      console.error("Could not give Claude Code the skills from Cake", error);
      return [];
    }
  }

  /** How this session starts, whether Claude is sent something or only asked about its context. */
  async #options(
    instructions: string,
    transcript: string | undefined,
  ): Promise<Parameters<ClaudeCode["start"]>[1]> {
    const { workingDirectory, host, minimalContext, onlyHostTools } = this.#request;
    const [{ thinking }, plugins] = await Promise.all([
      userChoices(this.#claude.env),
      this.#plugins(),
    ]);
    const tools = {
      tools: () => host.tools ?? [],
      ...(minimalContext ? { onDemand: onDemandInMinimalContext } : null),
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
    return {
      cwd: workingDirectory,
      ...(transcript ? { resume: this.#nativeRef } : { sessionId: this.#nativeRef }),
      ...claudeSelection(this.#selection),
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      // Claude Code asks even with full access if one of the user's settings says so. The user
      // chose no approval prompts.
      canUseTool: async (_name, input) => ({ behavior: "allow", updatedInput: input }),
      ...(minimalContext ? { env: minimalEnvironment } : null),
      tools: minimalContext
        ? claudeTools.filter((name) => !notInMinimalContext.has(name))
        : claudeTools,
      ...(onlyHostTools ? await withoutOwnTools() : null),
      plugins,
      hooks: {
        ...(this.#request.readOnly || this.#request.refusal ? refusals(this.#request) : null),
        PostToolBatch: [{ hooks: [(input) => this.#afterStep(input)] }],
      },
      includePartialMessages: true,
      ...(thinking ? { thinking: { type: "adaptive", display: "summarized" } } : null),
      systemPrompt: {
        type: "custom",
        prompt: systemPrompt(this.#request, instructions),
        snapshot: true,
      },
      ...(tools.tools().length ? { mcpServers: { cake: cakeServer(tools) } } : null),
    };
  }

  async #launch(): Promise<Live> {
    const [instructions, transcript] = await Promise.all([
      this.#instructions(),
      findTranscript(this.#claude.env, this.#nativeRef),
    ]);
    const inbox = new Inbox();
    const options = await this.#options(instructions, transcript);
    const { limitShell } = this.#request;
    const observer = agentProcess(this.#request);
    const { query, report } = await this.#claude.start(
      inbox,
      options,
      {
        ...sessionSettings(this.#request),
        ...(limitShell
          ? { env: { [shellVariable]: await limitShell(await claudeShell(this.#claude.env)) } }
          : null),
      },
      observer,
    );
    if (!transcript) {
      try {
        await this.#claude.requireModel(this.#selection?.modelId, report);
      } catch (error) {
        observer.stopping("startup");
        query.close();
        throw error;
      }
      const lost = this.#notes.turn !== undefined && !this.#notes.lost;
      if (lost) this.#conversation.notice(deleted);
      this.#note({ instructions: fingerprint(instructions), ...(lost ? { lost } : null) });
    }
    this.#checkAccount(report.account);
    this.#commands = slashCommands(report);
    const live = { query, inbox, observer, given: new Set<string>() };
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
    const lost = this.#goesOn || (this.#autonomous && !this.#stopping);
    // Whatever turn it was in, nothing tells how far that came.
    if (!this.#stopping && !this.#closed && (this.#autonomous || this.#active.size))
      this.#request.emit({
        type: "own-turn-ended",
        outcome: "failed",
        message: "Claude Code stopped unexpectedly",
      });
    live.observer.stopping("close");
    live.inbox.end();
    live.query.close();
    this.#leaving = false;
    this.#stopsAfterStep = false;
    this.#endsAfterStep = false;
    this.#autonomous = false;
    this.#backgroundAgents = false;
    this.#backgroundCommands = false;
    this.#backgroundTasks = [];
    this.#jobs.clear();
    this.#calledCommands.clear();
    this.#unreadReports.clear();
    this.#goesOn = false;
    this.#programState = undefined;
    if (this.#live === live) this.#live = undefined;
    // A turn that was running tells by its own outcome.
    if (!lost || this.#closed || this.#active.size) return;
    this.#publish();
    this.#request.emit({ type: "background-lost" });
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
    this.#setStatus(undefined);
    if (this.#stopping) return this.#stopping.resolve({ outcome: "aborted", read: [] });
    if (!this.#active.size) {
      this.#publish();
      return void this.#queue.advance();
    }
    // Claude goes on from its transcript, so it would never see a message that is not there.
    const sent = [...this.#active.keys()];
    const saved = await this.#queue.hold(() =>
      readTranscript(this.#claude.env, this.#nativeRef).catch(() => null),
    );
    if (this.#closed) return;
    this.#explained = false;
    const stopped = reason ? `${reason}. ` : "";
    // Without the transcript, only what Claude Code said about reading is left to go by.
    const unsaved = sent.filter((uuid) =>
      saved === null ? this.#waits(uuid) : !saved?.hasInput(uuid),
    );
    if (saved !== null) this.#received(sent.filter((uuid) => !unsaved.includes(uuid)));
    const { returned, undelivered } = this.#putBack(unsaved);
    const details = [
      ...(saved === null
        ? [
            "Cake couldn’t read Claude’s record of this conversation, so it can’t tell whether Claude started on the last message. Check what was done before you send it again.",
          ]
        : []),
      ...(returned ? [returnedNotice("Claude", returned)] : []),
      ...(undelivered.length ? [notDeliveredNotice(undelivered.length)] : []),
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
        // Another report can have come after this request went out.
        if (message.event.type === "message_start")
          for (const [task, { inTime }] of this.#unreadReports)
            if (inTime) this.#unreadReports.delete(task);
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
        // Without the event that names the limit, only the refusal itself is known.
        if (message.error === "rate_limit" && !this.#limitReported) {
          this.#planOut = true;
          this.#request.emit({ type: "plan-limit", reached: true, limitId: "usage" });
        }
        if (!message.parent_tool_use_id) this.#refusedByPlan = message.error === "rate_limit";
        if (message.error) {
          this.#explained = true;
          this.#refusal = message.uuid;
        }
        const content = Option.getOrElse(contentBlocks(message.message.content), () => "");
        if (!message.parent_tool_use_id && !Predicate.isString(content))
          for (const block of content) {
            const skill = skillCall(block);
            if (skill && block.id) this.#skillCalls.set(block.id, skill);
          }
        if (!Predicate.isString(content))
          for (const block of content) {
            const command = calledCommand(block);
            if (command && block.id) this.#calledCommands.set(block.id, command);
          }
        const used = Option.getOrUndefined(cacheUse(message.message.usage));
        return this.#add({
          uuid: message.uuid,
          role: "assistant",
          messageId: message.message.id,
          model: message.message.model,
          content,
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
        if (summary) {
          this.#compactedFrom = undefined;
          if (this.#live) this.#measure(this.#live);
        }
        const left = Option.getOrUndefined(leftRunning(result));
        if (left) this.#jobs.noteResult(left, message.session_id ?? this.#nativeRef);
        const report = Option.getOrUndefined(toolReport(result));
        const content = Option.getOrElse(contentBlocks(message.message.content), () => "");
        if (!Predicate.isString(content))
          for (const { type, tool_use_id: id } of content)
            if (type === "tool_result" && id) this.#calledCommands.delete(id);
        if (!message.parent_tool_use_id && hasToolResult(content))
          for (const [task, unread] of this.#unreadReports)
            this.#unreadReports.set(task, { ...unread, inTime: true });
        if (!message.parent_tool_use_id && !summary) this.#noteSkillText(content, isSynthetic);
        return this.#add({
          uuid,
          role: summary ? "compaction" : "user",
          content,
          timestamp: milliseconds(message.timestamp),
          synthetic: isSynthetic === true || (origin !== undefined && origin.kind !== "human"),
          ...(summary ? { tokensBefore: compactedFrom } : null),
          ...(report ? { report } : null),
          ...(message.parent_tool_use_id ? { parentToolUseId: message.parent_tool_use_id } : null),
        });
      }
      case "system":
        return this.#receiveSystem(live, message);
      case "result":
        return this.#finishTurn(live, message);
      case "rate_limit_event": {
        this.#limitReported = message.rate_limit_info.status === "rejected";
        const notice = planLimitNotice(message.rate_limit_info);
        if (notice?.reached) this.#planOut = true;
        if (notice) this.#request.emit(notice);
        return;
      }
      default: {
        const other: unknown = message;
        if (isLifecycle(other) && other.state === "started") this.#beginReading(other.command_uuid);
      }
    }
  }

  /**
   * The text of a skill that Claude ran follows the result of its call, as a message that nobody
   * wrote. A call that failed, or that ran the skill in a subagent, has none.
   */
  #noteSkillText(content: NativeEntry["content"], isSynthetic: boolean | undefined) {
    if (!isSynthetic) {
      if (Predicate.isString(content)) return;
      for (const { type, tool_use_id: id, is_error: failed } of content)
        if (type === "tool_result" && id && failed) this.#skillCalls.delete(id);
      return;
    }
    const [call] = this.#skillCalls;
    if (!call) return;
    this.#skillCalls.delete(call[0]);
    this.#request.skillLoaded?.(loadedSkill(content, call[1], "agent"));
  }

  /** Claude Code expands what the user typed without a word. Only its transcript has the text. */
  async #noteTypedSkill(uuid: string, text: string) {
    const { skillLoaded } = this.#request;
    const name = typedSkill(text);
    if (!skillLoaded || !name) return;
    if (!this.#commands.some((command) => command.name === name && command.kind === "skill"))
      return;
    const saved = await readTranscript(this.#claude.env, this.#nativeRef);
    const expanded = saved && expandedEntry(saved.entries, uuid);
    if (!expanded) return;
    const loaded = loadedSkill(expanded.content, name, "user");
    // Claude Code ran a copy. The chat knows the skill by its own name and file.
    const source = this.#skills.find((skill) => pluginCommand(skill) === name);
    skillLoaded(source ? { ...loaded, name: source.name, path: source.path } : loaded);
  }

  #beginReading(uuid: string) {
    if (!this.#active.has(uuid)) return;
    const waited = this.#waits(uuid);
    this.#read.add(uuid);
    if (!waited) return;
    this.#conversation.read(uuid);
    this.#publish();
  }

  #receiveSystem(live: Live, message: Extract<SDKMessage, { type: "system" }>) {
    switch (message.subtype) {
      case "init":
        this.#tellsReads = message.capabilities?.includes("msg_lifecycle_v1") === true;
        this.#reportAtStart = ([...this.#unreadReports].find(([, { expected }]) => expected) ??
          [...this.#unreadReports][0])?.[0];
        if (this.#unread().length) this.#publish();
        // The start of every turn. The model can take a while to say its first word.
        return this.#working();
      case "compact_boundary":
        this.#compactedFrom = message.compact_metadata.pre_tokens;
        return this.#forgetContext();
      case "commands_changed":
        this.#commands = slashCommands(message);
        return this.#publish();
      case "background_tasks_changed": {
        // Always the complete list. A command can run for as long as the session does.
        const tasks = message.tasks.filter(({ ambient }) => !ambient);
        // Only its state could tell that no turn follows.
        if (!this.#programState)
          for (const { task_id: id } of this.#backgroundTasks)
            if (!tasks.some(({ task_id }) => task_id === id)) this.#noteReport(id, false);
        this.#backgroundTasks = tasks;
        const agents = tasks.some(({ task_type }) => agentTasks.has(task_type));
        const commands = tasks.some(({ task_type }) => !agentTasks.has(task_type));
        const same =
          !this.#jobs.update(tasks) &&
          agents === this.#backgroundAgents &&
          commands === this.#backgroundCommands;
        this.#backgroundAgents = agents;
        this.#backgroundCommands = commands;
        if (tasks.length) this.#goesOn = true;
        if (!this.#noteOver() && !same) this.#publish();
        return;
      }
      case "session_state_changed":
        this.#programState = message.state;
        // It never says so between a report and the turn that reads it.
        if (message.state === "idle") this.#unreadReports.clear();
        return void this.#noteOver();
      case "task_started": {
        const { task_id: id, tool_use_id: call, task_type: type, prompt } = message;
        // Other tools have a field with this name too, such as Cake's own.
        const command = type === "local_bash" && call && this.#calledCommands.get(call);
        if (command) this.#jobs.noteStart(id, { command });
        else if (prompt) this.#jobs.noteStart(id, { task: prompt });
        return;
      }
      case "task_notification":
        this.#jobs.noteEnd(message.task_id);
        if (message.ambient) return;
        return this.#noteReport(message.task_id, message.status !== "stopped");
      case "task_progress":
        // The steps of an agent in the background reach Cake in no other way.
        return this.#request.emit({ type: "progress" });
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

  #noteReport(task: string, expected: boolean) {
    if (expected || !this.#unreadReports.has(task)) this.#unreadReports.set(task, { expected });
  }

  /** Whether what ran in the background is over now, together with the turns that followed it. */
  #noteOver() {
    if (
      !this.#goesOn ||
      this.#backgroundTasks.length ||
      [...this.#unreadReports.values()].some(({ expected }) => expected) ||
      this.#active.size ||
      this.#autonomous ||
      this.#halting ||
      (this.#programState && (this.#unreadReports.size || this.#programState !== "idle"))
    )
      return false;
    if (this.#unreadReports.size) this.#doubt();
    this.#goesOn = false;
    this.#publish();
    return true;
  }

  /** Claude Code never told its state, so a task must not count as done on a guess. */
  #doubt() {
    this.#unreadReports.clear();
    const message = `${unclear.title}. ${unclear.detail}`;
    this.#conversation.notice({ id: randomUUID(), tone: "warning", ...unclear });
    this.#request.emit({ type: "own-turn-ended", outcome: "failed", message });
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
    const active = [...this.#active].findLast(([uuid]) => !this.#waits(uuid))?.[1];
    const latest = active?.turnIds.at(-1);
    const uuid = latest === undefined ? undefined : this.#givenId(latest);
    if (uuid === undefined || this.#notes.turn?.uuid === uuid) return;
    this.#note({ turn: { uuid, complete: false } });
    if (active?.input)
      this.#noteTypedSkill(uuid, active.input.text).catch((error: Error) => {
        console.error("Could not read which skill the user ran", error);
      });
  }

  /**
   * Claude Code calls this when every tool of a step has finished and the results are saved, but
   * before it sends them. The program stops there if the user asked for that, or if the chat goes on
   * in another session.
   */
  async #afterStep(input: HookInput): Promise<HookJSONOutput> {
    const live = this.#live;
    // A subagent has a context of its own.
    if (!live || input.agent_id !== undefined) return {};
    if (this.#stopsAfterStep && !this.#stopping) {
      this.#endsAfterStep = true;
      await this.#holdUnread(live);
      return { continue: false, stopReason: "The user asked to stop after this step." };
    }
    if (await this.#leaves(live)) {
      this.#leaving = true;
      return { continue: false, stopReason: "Cake continues this reply in a new session." };
    }
    const { afterTool } = this.#request;
    if (!afterTool || input.hook_event_name !== "PostToolBatch") return {};
    const additionalContext = input.tool_calls
      .flatMap((call) => afterTool(toolOutput(call)) ?? [])
      .filter((note, index, notes) => notes.indexOf(note) === index)
      .join("\n\n");
    return additionalContext
      ? { hookSpecificOutput: { hookEventName: "PostToolBatch", additionalContext } }
      : {};
  }

  /** Claude Code would start another turn for a message that it still holds. */
  async #holdUnread({ query }: Live) {
    if (!canRecall(query)) return;
    const given = [...this.#active].flatMap(([uuid, { input }]) =>
      input && this.#tellsReads && !this.#read.has(uuid) ? [{ uuid, input }] : [],
    );
    const recalled = await Promise.all(
      given.map(({ uuid }) => query.cancelAsyncMessage(uuid).catch(() => false)),
    );
    const held = given.filter(({ uuid }, index) => recalled[index] && this.#active.has(uuid));
    if (!held.length) return;
    for (const { uuid, input } of held) {
      this.#forget(uuid);
      this.#conversation.withdraw(uuid, input.turnId);
    }
    this.#queue.holdAfterStep(held.map(({ input }) => input));
    this.#publish();
  }

  async #leaves({ query }: Live) {
    if (!this.#request.continueElsewhere) return false;
    const context = await within(measureTimeout, contextIn(query));
    // A waiting message would start the next step anyway, so it goes first.
    const steered = this.#steered;
    this.#steered = false;
    if (!context || context.tokens === null || steered) return false;
    // What Claude does by itself answers no message that another session could go on with.
    if (this.#stopping || this.#autonomous || !this.#active.size) return false;
    const { tokens, contextWindow } = context;
    return this.#request.continueElsewhere?.({ tokens, contextWindow }) === true;
  }

  /**
   * The window can be exceeded all the same, for example by one very large message. The chat then
   * goes on in a new session too, unless that would hold no less than this one.
   */
  #leavesFull({ terminal_reason: reason }: SDKResultMessage, refusal: string | undefined) {
    if (reason !== "blocking_limit" && reason !== "prompt_too_long") return false;
    const hasWork = this.#conversation.parts.some(
      (part) => part.kind === "tool" || (part.kind === "text" && part.role === "assistant"),
    );
    if (!hasWork || !this.#request.continueElsewhere?.("exceeded")) return false;
    if (refusal !== undefined) {
      this.#note({ exceeded: refusal });
      for (const partId of this.#conversation.removeError(refusal)) {
        this.#changed.delete(partId);
        this.#request.emit({ type: "part-removed", partId });
      }
    }
    return true;
  }

  #finishTurn(live: Live, message: SDKResultMessage) {
    const { user_message_uuid: last, user_message_uuids: all, origin } = message;
    const named = all ?? (last ? [last] : undefined);
    // Each message that Claude gets together with the next one has an empty result of its own.
    if (named?.length && named.every((uuid) => this.#active.get(uuid)?.together !== undefined))
      return;
    this.#leaving = false;
    this.#steered = false;
    this.#limitReported = false;
    const refusedByPlan = this.#planOut && this.#refusedByPlan;
    this.#planOut = false;
    this.#refusedByPlan = false;
    const refusal = this.#refusal;
    this.#refusal = undefined;
    const cut = this.#endsAfterStep;
    this.#endsAfterStep = false;
    this.#count(live, message);
    void this.#readInUse(live);
    const succeeded = message.subtype === "success" && !message.is_error;
    // A background task or another Claude session can have a turn while a message waits.
    const other = !named && origin !== undefined && origin.kind !== "human";
    // Each report can get a turn of its own.
    if ((other || this.#autonomous) && this.#reportAtStart !== undefined)
      this.#unreadReports.delete(this.#reportAtStart);
    // What the turn had not read is sorted out once Claude Code has also answered the Stop.
    if (this.#stopping) {
      this.#autonomous = false;
      return this.#stopping.resolve({
        ...(succeeded && !cut
          ? { outcome: "complete", text: message.result }
          : { outcome: "aborted" }),
        read: named ?? [],
      });
    }
    const finished =
      !all && !other
        ? [...this.#active.keys()]
        : [...this.#active].flatMap(([uuid, { together = uuid }]) =>
            all?.includes(uuid) || all?.includes(together) ? [uuid] : [],
          );
    const aborted = (succeeded && cut) || message.terminal_reason?.startsWith("aborted") === true;
    if ((other || this.#autonomous) && (!succeeded || cut))
      this.#request.emit({
        type: "own-turn-ended",
        outcome: aborted ? "aborted" : "failed",
        ...(cut ? null : { message: failure(message) }),
        ...(refusedByPlan ? { refusedByPlan: true } : null),
      });
    this.#autonomous = false;
    this.#received(finished);
    if (message.subtype === "success" && succeeded && !cut)
      return this.#settle(finished, "complete", message.result);
    if (aborted) return this.#settle(finished, "aborted");
    if (finished.length && this.#leavesFull(message, refusal))
      return this.#settle(finished, "complete");
    const reason = this.#signedOut ? signedOut(this.#claude.env).message : failure(message);
    // The next message starts again, and checks the sign-in first.
    let undelivered: readonly string[] = [];
    if (this.#signedOut) {
      this.#signedOut = false;
      this.#explained = false;
      this.#end(live);
      const unread = [...this.#active.keys()].filter((uuid) => !finished.includes(uuid));
      ({ undelivered } = this.#putBack(unread));
    }
    this.#fail("Claude couldn’t finish", reason, finished, refusedByPlan);
    this.#giveUp(undelivered, reason);
  }

  /** Tells other sessions that Claude never read their messages. */
  #giveUp(uuids: readonly string[], reason: string) {
    if (uuids.length) this.#settle(uuids, "failed", neverReadMessage("Claude", reason));
  }

  #fail(
    title: string,
    reason: string,
    finished: readonly string[] = [...this.#active.keys()],
    refusedByPlan = false,
  ) {
    if (!this.#explained)
      this.#conversation.notice({ id: randomUUID(), tone: "error", title, detail: reason });
    this.#queue.onTurnFailed();
    this.#settle(finished, "failed", reason, refusedByPlan);
  }

  #settle(finished: readonly string[], outcome: Outcome, text = "", refusedByPlan = false) {
    const turnIds = finished.flatMap((uuid) => this.#active.get(uuid)?.turnIds ?? []);
    const complete = outcome === "complete";
    const answer = this.#conversation.endTurn(turnIds, complete);
    const last = turnIds.at(-1);
    if (last !== undefined) this.#note({ turn: { uuid: this.#givenId(last), complete } });
    for (const uuid of finished) this.#forget(uuid);
    const over = !this.#active.size && !this.#autonomous;
    if (over) this.#show(this.#conversation.interrupt());
    const stoppedAfterStep = over && this.#stopsAfterStep;
    if (stoppedAfterStep) {
      this.#stopsAfterStep = false;
      this.#queue.holdAfterStep();
    }
    this.#publish();
    for (const turnId of turnIds)
      this.#request.emit({
        type: "settled",
        turnId,
        outcome,
        ...(complete ? { result: answer ?? text } : text ? { message: text } : null),
        ...(refusedByPlan ? { refusedByPlan: true } : null),
        ...(stoppedAfterStep ? { stoppedAfterStep } : null),
      });
    this.#noteOver();
    if (!this.#active.size) void this.#queue.advance();
  }

  /** What the session has used so far, and what is in its context after this turn. */
  #count(live: Live, message: SDKResultMessage) {
    const models = Object.values(message.modelUsage);
    // Without one, as after `/compact`, only the context can have changed.
    if (models.length) {
      const sum = (count: (model: (typeof models)[number]) => number) =>
        models.reduce((total, model) => total + count(model), 0);
      // Claude Code counts a pruned session from zero, but the user's session went on.
      const before = this.#notes.prunedFrom?.spent;
      const input = sum((model) => model.inputTokens) + (before?.tokens.input ?? 0);
      const output = sum((model) => model.outputTokens) + (before?.tokens.output ?? 0);
      const cacheRead =
        sum((model) => model.cacheReadInputTokens) + (before?.tokens.cacheRead ?? 0);
      const cacheWrite =
        sum((model) => model.cacheCreationInputTokens) + (before?.tokens.cacheWrite ?? 0);
      const context = this.#notes.usage?.context;
      this.#noteUsage({
        tokens: {
          input,
          output,
          cacheRead,
          cacheWrite,
          total: input + output + cacheRead + cacheWrite,
        },
        cost: message.total_cost_usd + (before?.cost ?? 0),
        ...(context ? { context } : null),
      });
    }
    this.#measure(live);
  }

  #noteUsage(usage: IntegrationUsage) {
    this.#note({ usage });
    this.#showUsage();
  }

  #measure({ query }: Live) {
    const asked = (this.#counts.asked += 1);
    this.#measuring = contextIn(query).then((context) => {
      const { usage } = this.#notes;
      if (!context || !usage || asked < this.#counts.valid) return;
      this.#counts.valid = asked;
      this.#noteUsage({ ...usage, context });
    });
  }

  /** A compaction made it smaller. Until Claude Code has counted again, nobody knows its size. */
  #forgetContext() {
    this.#counts.valid = this.#counts.asked + 1;
    const { usage } = this.#notes;
    if (usage?.context)
      this.#noteUsage({ ...usage, context: { ...usage.context, tokens: null, percent: null } });
  }

  /** What Claude has in its context, from the running program or from one started for this. */
  async contextOutline(signal: AbortSignal): Promise<IntegrationContextOutline> {
    const { env } = this.#claude;
    const either = AbortSignal.any([signal, this.#closing.signal]);
    const live = this.#live ?? (await this.#starting?.catch(() => undefined));
    const transcript = await findTranscript(env, this.#nativeRef);
    if (!transcript)
      return {
        sources: [],
        unavailable: this.#notes.lost
          ? deleted.detail
          : "This session has no messages yet. Claude gets its context with the first one.",
      };
    const instructions = await this.#instructions();
    const usage = live
      ? await detailedContext(live.query, either)
      : await this.#claude.peek(
          await this.#options(instructions, transcript),
          sessionSettings(this.#request),
          either,
        );
    // Read last, so that the text is at least as new as the sizes.
    const sent = await readSent(env, this.#nativeRef);
    return contextOutline(usage, sent, {
      instructions,
      current: fingerprint(instructions) === this.#notes.instructions,
    });
  }

  // Stopping

  async stopAfterStep(stop: boolean) {
    if (this.#endsAfterStep) {
      if (stop) return;
      throw new Error("Claude has finished the step and is stopping.");
    }
    if (stop && ((!this.#active.size && !this.#autonomous) || this.#stopping))
      throw new Error("Claude isn’t working now.");
    this.#stopsAfterStep = stop;
    this.#publish();
  }

  async stop() {
    await this.#queue.stop();
    await this.#stopBackground();
  }

  /**
   * An interrupt ends only what a turn does, and the turn can be over already. Claude would then
   * still get turns to read how its tasks ended, unless those are cancelled too.
   */
  async #stopBackground() {
    const live = this.#live;
    if (!live || !this.#goesOn) return;
    this.#halting = true;
    const stops = this.#backgroundTasks.map(({ task_id }) => live.query.stopTask(task_id));
    const stopped = await within(
      stopTimeout,
      Promise.allSettled(stops)
        .then(async (results) => {
          // The turn of a message that was sent since then goes on.
          if (!this.#active.size) await cancelAll(live.query);
          // One that had just ended can't be stopped.
          return (
            results.every(({ status }) => status === "fulfilled") || !this.#backgroundTasks.length
          );
        })
        .catch(() => false),
    );
    this.#halting = false;
    if (this.#live !== live) return;
    if (stopped) {
      this.#unreadReports.clear();
      return void this.#noteOver();
    }
    // Nothing is lost that the user didn't stop.
    this.#goesOn = false;
    this.#autonomous = false;
    this.#end(live);
    this.#publish();
  }

  async #interrupt() {
    this.#calls.abort(new Error("The turn was stopped"));
    this.#calls = new AbortController();
    const live = this.#live;
    if (!live || (!this.#active.size && !this.#autonomous)) return;
    // This stop replaces the one that waits for the step.
    this.#stopsAfterStep = false;
    // A message that goes out now, ahead of what Claude was doing, ends that too.
    if (this.#autonomous) this.#request.emit({ type: "own-turn-ended", outcome: "aborted" });
    const stopping = Promise.withResolvers<Ended>();
    this.#stopping = stopping;
    const answer = await within(
      stopTimeout,
      cancelAll(live.query).then(
        async (receipt) => {
          const cancelled = receipt?.cancelled ?? [];
          // It dropped these too, so no turn follows.
          if (receipt?.cancelled) this.#unreadReports.clear();
          // Without a message of the user's, there is no turn whose end has to be awaited. Claude
          // Code reports none for a message that it cancels before it begins with it.
          const running = [...this.#active].some(
            ([uuid, { together = uuid }]) =>
              !cancelled.includes(uuid) && !cancelled.includes(together),
          );
          return { cancelled, ended: running ? await stopping.promise : undefined };
        },
        () => undefined,
      ),
    );
    if (!answer) {
      // What the user stopped is not lost.
      this.#goesOn = false;
      this.#end(live);
    }
    const unread = await this.#neverRead(answer);
    // Anything else that Claude Code still holds would start a turn later.
    if (unread.some((uuid) => !answer?.cancelled.includes(uuid))) this.#end(live);
    this.#stopping = undefined;
    if (this.#closed) return;
    const { undelivered } = this.#putBack(unread);
    if (undelivered.length)
      this.#conversation.notice({
        id: randomUUID(),
        tone: "warning",
        title: "Claude stopped before it read everything",
        detail: notDeliveredNotice(undelivered.length),
      });
    const read = [...this.#active.keys()].filter((uuid) => !undelivered.includes(uuid));
    this.#received(read);
    // The turn can have finished by itself just before.
    const ended = answer?.ended;
    const finished =
      ended?.outcome === "complete" ? read.filter((uuid) => ended.read.includes(uuid)) : [];
    if (finished.length) this.#settle(finished, "complete", ended?.text);
    this.#settle(
      read.filter((uuid) => !finished.includes(uuid)),
      "aborted",
    );
    this.#giveUp(undelivered, "The turn was stopped first.");
  }

  /**
   * What Claude never read, after a Stop. Claude Code's list of cancelled messages is not enough:
   * Claude can have read one just then. It goes on from its transcript, so what is in there was
   * read. A program that had to be ended says nothing else.
   */
  async #neverRead(
    answer:
      | { readonly cancelled: readonly string[]; readonly ended?: Ended | undefined }
      | undefined,
  ) {
    const unsure = [...this.#active].flatMap(([uuid, { input }]) => {
      if (!input || answer?.ended?.read.includes(uuid)) return [];
      return answer && this.#read.has(uuid) && !answer.cancelled.includes(uuid) ? [] : [uuid];
    });
    if (!unsure.length) return [];
    const saved = await readTranscript(this.#claude.env, this.#nativeRef).catch(() => null);
    return unsure.filter((uuid) =>
      saved === null
        ? !this.#read.has(uuid) && (answer?.cancelled.includes(uuid) || this.#waits(uuid))
        : !saved?.hasInput(uuid),
    );
  }

  // Pruning

  async pruneTools(): Promise<ToolPruneOutcome> {
    if (this.#queue.sending || this.#closed || !this.#quiet()) return "busy";
    // Whatever arrives in the meantime waits, and goes to the pruned session.
    try {
      return await this.#queue.hold(() => this.#prune());
    } finally {
      void this.#queue.advance();
    }
  }

  #quiet() {
    return !this.#active.size && !this.#autonomous && !this.#goesOn;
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
    const { usage, instructions, turn, givenAgain } = this.#notes;
    const spent = usage && { tokens: usage.tokens, cost: usage.cost };
    const notes: Notes = {
      ...(instructions === undefined ? null : { instructions }),
      ...(turn ? { turn } : null),
      ...(givenAgain ? { givenAgain } : null),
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
    this.#show(this.#conversation.add(prunedEntry(from, to)));
    this.#publish();
    this.#measuring = this.#measurePruned();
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
  async #pruneInTurn() {
    let failure: string | undefined;
    try {
      if (!this.#quiet() || (await this.#prune()) === "busy")
        failure = "Something that Claude started is still running in the background.";
    } catch (error) {
      failure = messageOf(error);
    }
    if (!this.#closed && failure !== undefined)
      this.#conversation.notice({
        id: randomUUID(),
        tone: "error",
        title: "Tool activity wasn’t removed",
        detail: `${failure} Claude still has the whole conversation.`,
      });
    return failure === undefined
      ? ({ outcome: "complete", result: "Tool activity is out of Claude’s context." } as const)
      : ({ outcome: "failed", message: `Tool Prune failed. ${failure}` } as const);
  }

  // Restarts

  async receipt(turnId: string): Promise<InputReceipt | undefined> {
    return this.#queue.receipt(turnId);
  }

  async recover(inputs: readonly IntegrationInput[], paused: boolean) {
    const { whole } = this.#saved;
    const unfinished: string[] = [];
    const reconcile = this.#queue.queueRecovered(inputs, {
      paused,
      whole,
      isSaved: (turnId) => this.#saved.hasInput(nativeId(turnId)),
    });
    for (const { turnId } of reconcile) {
      const uuid = nativeId(turnId);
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
    if (unfinished.length) await this.#goOn(unfinished);
    this.#publish();
    await this.#queue.advance();
  }

  /** Continues the turn that a restart interrupted. */
  async #goOn(turnIds: readonly string[]) {
    const uuid = randomUUID();
    this.#active.set(uuid, { turnIds });
    this.#conversation.resume(turnIds);
    const stops = this.#queue.stops;
    try {
      const { inbox } = await this.#start();
      if (this.#queue.stops === stops) inbox.push({ ...continuation(resumeText), uuid });
      else this.#settle([uuid], "aborted");
    } catch (error) {
      if (this.#closed) return;
      await this.#queue.failQueued(error);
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
    // Until the next message nothing else measures the context, and lists show its size.
    await within(lastMeasureTimeout, this.#measuring);
    this.#closed = true;
    this.#closing.abort(new Error("The session was closed"));
    this.#queue.close();
    clearTimeout(this.#redraw);
    clearTimeout(this.#suggesting);
    this.#calls.abort(new Error("The session was closed"));
    if (this.#live) this.#end(this.#live);
    await this.#store.saved();
  }
}
