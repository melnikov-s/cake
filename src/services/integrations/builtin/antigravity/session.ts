import { agentProcess } from "../../../diagnostics/agent-process";
import { randomUUID } from "node:crypto";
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
} from "../../../../integration-sdk";
import { queueUnsentNoticeId } from "../../../../contracts/conversations/conversation-notice";
import {
  neverReadMessage,
  notDeliveredNotice,
  readUnknownMessage,
  returnedNotice,
  QueueStopped,
  SessionQueue,
} from "../../host-queue";
import { resumeText } from "../../input-context";
import type { AcpConfigOption, AcpInitializeResult, AcpProcess, AcpPromptResult } from "./acp";
import {
  antigravitySelection,
  currentSelectValue,
  defaultModel,
  findConfigOption,
  provider,
  refuseCommand,
  slashCommands,
  supportsSystemPromptAppend,
  thinkingChoices,
  within,
  type AntigravityCli,
} from "./antigravity";
import type { Conversation } from "./conversation";
import { deleted, isPendingRef, type SavedConversation } from "./history";
import { antigravityPrompt, continuationPrompt } from "./input";
import { antigravityInstructions, fingerprint } from "./instructions";
import { hasNativeSession, readTranscript } from "./native";
import { checkPromptFailure, readLastStepIndex, sessionBelongsToOtherWorkspace } from "./outcome";
import { AntigravityUnavailable, supportsPromptSteer } from "./program";
import { olderPage, pageOf, usageOf } from "./snapshot";
import { sessionNotes, type Notes } from "./store";
import {
  answerElicitation,
  answerPermission,
  startCakeMcpServer,
  type RunningCakeMcp,
} from "./tools";

const stopTimeout = 5_000;
/** How long the transcript of a finished turn gets to catch up, if that decides what was read. */
const saveTimeout = 1_000;
/** Streaming text is redrawn at most this often. */
const frame = 50;
const suggestAfter = 500;
const statusKey = "antigravity";
const changedInstructions = (text: string) =>
  `These are Cake's current instructions for this session. They replace any earlier ones from Cake.\n\n${text}`;

interface InUse {
  readonly model?: string | null;
  readonly effort?: string | null;
}

interface Live {
  readonly process: AcpProcess;
  readonly initialize: AcpInitializeResult;
  readonly sessionId: string;
  readonly version: string;
  readonly mcp?: RunningCakeMcp;
}

interface Ready {
  readonly live: Live;
  readonly instructions: string;
}

/** One prompt that Antigravity got. */
interface Active {
  readonly turnIds: readonly string[];
  /** Its messages, in order. None if Cake only asked Antigravity to go on. */
  readonly inputs: readonly IntegrationInput[];
  readonly instructions?: string;
  /** It steers the turn of another prompt. Antigravity reads it after the step it is in. */
  readonly steers?: boolean;
  /** What Antigravity had reported when it got this prompt. */
  readonly updatesBefore: number;
  readonly answered?: boolean;
  /** It came too late to steer, and Antigravity worked on it after the other turn. */
  readonly hadOwnTurn?: boolean;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Outcome = "complete" | "failed" | "aborted";

/**
 * One Cake session on the user's Antigravity CLI over ACP. Cake's shared `SessionQueue` owns
 * queueing, pause/resume, editing, steering and cross-session delivery; this class focuses on
 * ACP lifecycle, single-turn execution, live model/effort changes and active-turn recovery.
 */
export class AntigravitySession implements IntegrationSession {
  readonly #cli: AntigravityCli;
  readonly #request: OpenSessionRequest;
  readonly #saved: SavedConversation;
  readonly #conversation: Conversation;
  readonly #dataDir: string | undefined;
  #nativeRef: string;
  #store: ReturnType<typeof sessionNotes>;
  #notes: Notes;
  #selection: ModelSelection | undefined;
  #inUse: InUse | undefined;
  #commands: readonly IntegrationCommand[] = [];
  #status: string | undefined;

  #live: Live | undefined;
  #starting: Promise<Live> | undefined;
  startingSince: number | undefined;
  readonly #active = new Map<string, Active>();
  /** Steering prompts that Antigravity answered before the turn that they steer. */
  readonly #acknowledged = new Set<string>();
  /** How much Antigravity had said when the last turn ended. Unset while one runs. */
  #outputsAtEnd: number | undefined;
  /** The messages of the last turn, with its steering. */
  #given = new Set<string>();
  #finishing = Promise.resolve();
  /** Takes note that a prompt has ended, while the turn is asked to stop. */
  #stopping: ((key: string) => void) | undefined;
  #calls = new AbortController();
  #closed = false;

  readonly #changed = new Map<string, IntegrationPart>();
  #redraw: NodeJS.Timeout | undefined;
  readonly #suggesting: NodeJS.Timeout;
  readonly #queue: SessionQueue<Ready>;
  readonly queue: IntegrationQueue;

  constructor(
    cli: AntigravityCli,
    request: OpenSessionRequest,
    saved: SavedConversation,
    dataDir: string | undefined,
  ) {
    this.#cli = cli;
    this.#request = request;
    this.#saved = saved;
    this.#conversation = saved.conversation;
    this.#dataDir = dataDir;
    this.#nativeRef = request.nativeRef;
    this.#store = sessionNotes(dataDir, request.nativeRef);
    this.#notes = saved.notes;
    this.#selection = request.model;
    this.#queue = new SessionQueue<Ready>({
      name: "Antigravity",
      hasActive: () => this.#active.size > 0,
      validateInput: refuseCommand,
      prepare: (isStopped) => this.#ready(isStopped),
      send: ({ live, instructions }, input, earlier) =>
        this.#send(live, input, { instructions, earlier }),
      readsTogether: true,
      canSteer: () => Boolean(this.#steerable()),
      steer: (input) => {
        const running = this.#steerable();
        if (!running)
          throw new Error("Antigravity isn’t working now. The message is still queued.");
        this.#send(running, input, { steer: true });
      },
      interrupt: () => this.#interrupt(),
      isConsumed: (turnId) =>
        [...this.#active.values()].some(({ turnIds }) => turnIds.includes(turnId)) ||
        this.#conversation.hasInput(turnId) ||
        this.#saved.hasInput(turnId),
      publish: () => this.#publish(),
      emit: (event) => this.#request.emit(event),
      onUnsentNotice: (notice) => {
        if (notice) this.#conversation.notice(notice);
        else this.#conversation.clearNotice(queueUnsentNoticeId);
      },
      startErrorTitle: (error) =>
        error instanceof AntigravityUnavailable ? "Antigravity couldn’t start" : undefined,
    });
    this.queue = this.#queue.queue;
    this.#suggesting = setTimeout(() => this.#suggest(), suggestAfter);
  }

  #suggest() {
    if (this.#live || this.#starting) return;
    const selection = this.#selection;
    const current = () =>
      !this.#closed && !this.#live && !this.#starting && this.#selection === selection;
    void this.#cli.report(this.#request.workingDirectory).then(
      (report) => {
        if (!current()) return;
        const chosen = antigravitySelection(selection);
        const model = chosen.model ?? report.defaultModelId;
        const entry = report.models.find(({ id }) => id === model);
        this.#inUse = {
          model: model ?? null,
          effort: chosen.effort ?? entry?.defaultEffort ?? report.defaultEffort ?? null,
        };
        this.#commands = slashCommands(report.commands);
        this.#publish();
      },
      () => {
        if (!current()) return;
        this.#inUse = {};
        this.#publish();
      },
    );
  }

  #observeConfigOptions(configOptions: readonly AcpConfigOption[] | null | undefined) {
    if (!configOptions) return;
    const model = currentSelectValue(findConfigOption(configOptions, "model"));
    const thinking = thinkingChoices(configOptions);
    const next: InUse = {
      model: model ?? this.#inUse?.model ?? null,
      effort: thinking.current ?? null,
    };
    const same =
      this.#inUse !== undefined &&
      this.#inUse.model === next.model &&
      this.#inUse.effort === next.effort;
    this.#inUse = next;
    if (!same) this.#publish();
  }

  // What Cake shows

  async snapshot(): Promise<IntegrationSnapshot> {
    return this.#snapshot();
  }

  #snapshot(): IntegrationSnapshot {
    const { modelId, options } = this.#selection ?? {};
    const { model } = antigravitySelection(this.#selection);
    const running = this.#active.size > 0;
    const hasEffort = this.#cli.hasEffort(modelId) ?? this.#inUse?.effort !== undefined;
    const usage = usageOf(this.#notes.usage);
    return {
      messages: this.#conversation.messages,
      ...pageOf(this.#conversation.parts),
      streaming: running,
      activeTurnIds: [...this.#active.values()].flatMap(({ turnIds }) => turnIds),
      queuePaused: this.#queue.paused,
      commands: this.#commands,
      extensionUi: { statuses: this.#status ? [{ key: statusKey, text: this.#status }] : [] },
      model: {
        provider,
        modelId: modelId ?? defaultModel,
        name: this.#cli.modelName(modelId, this.#inUse?.model) ?? model ?? "Default",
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

  #showSoon(part: IntegrationPart) {
    this.#changed.set(part.id, part);
    if (this.#redraw) return;
    this.#draw();
    this.#redraw = setTimeout(() => this.#draw(), frame);
  }

  #showUsage() {
    const usage = usageOf(this.#notes.usage);
    if (usage && !this.#closed) this.#request.emit({ type: "usage-updated", usage });
  }

  async history(cursor: string) {
    return olderPage(this.#conversation, cursor);
  }

  // Sending

  async submit(input: IntegrationInput, signal?: AbortSignal) {
    return this.#queue.submit(input, signal);
  }

  async #ready(isStopped: () => boolean): Promise<Ready> {
    const instructions = await this.#instructions();
    const live = await this.#start(instructions);
    if (isStopped()) throw new QueueStopped("Stopped before Antigravity started");
    return { live, instructions };
  }

  #steerable(): Live | undefined {
    const live = this.#active.size && !this.#stopping ? this.#live : undefined;
    return live && supportsPromptSteer(live.version) ? live : undefined;
  }

  /** Antigravity reads `earlier` messages in the same prompt, before this one. */
  #send(
    live: Live,
    input: IntegrationInput,
    {
      instructions = "",
      steer = false,
      earlier = [],
    }: {
      readonly instructions?: string;
      readonly steer?: boolean;
      readonly earlier?: readonly IntegrationInput[];
    },
  ) {
    const key = input.turnId;
    const current = fingerprint(instructions);
    const updated = !steer && instructions !== "" && current !== this.#notes.instructions;
    const notes = updated ? [changedInstructions(instructions)] : [];
    const messages = [...earlier, input].map((message) => ({
      message,
      blocks: antigravityPrompt(message, message === input ? notes : []),
    }));
    const inputs = messages.map(({ message }) => message);
    const turnIds = inputs.map(({ turnId }) => turnId);
    this.#active.set(key, {
      turnIds,
      inputs,
      steers: steer,
      updatesBefore: this.#conversation.updates,
      ...(updated ? { instructions: current } : null),
    });
    this.#given = new Set([...(steer ? this.#given : []), ...turnIds]);
    this.#conversation.clearNotice(queueUnsentNoticeId);
    for (const { message, blocks } of messages) {
      const rawText = blocks
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n\n");
      const images = blocks.flatMap((block) =>
        block.type === "image" ? [{ data: block.data, mimeType: block.mimeType }] : [],
      );
      this.#conversation.addUser(message.turnId, rawText, images, {
        markdown: message.metadata?.markdown === true,
      });
    }
    // Steering is noted once it was read. After a restart the transcript decides until then.
    if (!steer) this.#note({ turn: { id: key, complete: false }, turnIds: this.#known(turnIds) });
    this.#publish();
    void this.#runPrompt(
      live,
      key,
      messages.flatMap(({ blocks }) => blocks),
    );
  }

  #known(turnIds: readonly string[]) {
    return [...new Set([...(this.#notes.turnIds ?? []), ...turnIds])];
  }

  async #runPrompt(live: Live, key: string, blocks: ReturnType<typeof antigravityPrompt>) {
    if (!this.#active.get(key)?.steers) this.#outputsAtEnd = undefined;
    const startIndex = await readLastStepIndex(this.#cli.env, live.sessionId);
    let result: AcpPromptResult;
    try {
      result = await live.process.prompt(live.sessionId, blocks);
    } catch (error) {
      if (this.#closed || !this.#active.has(key)) return;
      if (this.#endedByStop(key)) return;
      // The program is gone, and `#onUnexpectedExit` finds out what it had read.
      if (this.#live !== live) return;
      return this.#failPrompt(key, messageOf(error));
    }
    if (this.#closed || !this.#active.has(key)) return;
    this.#recordPromptUsage(result);
    if (this.#endedByStop(key)) return;
    const active = this.#noteAnswer(key);
    if (active?.instructions !== undefined) this.#note({ instructions: active.instructions });
    if (result.stopReason === "cancelled")
      return this.#cutShort(key, "The turn was stopped first.", (keys) =>
        this.#settle(keys, "aborted"),
      );
    // The answer to a steering prompt doesn't say that it was read. The turn it steers goes on.
    if (active?.steers && [...this.#active.values()].some(({ steers }) => !steers))
      return void this.#acknowledged.add(key);
    // One after another, so that steering which goes back to the queue keeps its order.
    const finish = async () => {
      const hiddenFailure = await checkPromptFailure(
        this.#cli.env,
        live.sessionId,
        startIndex,
        result.stopReason,
      );
      if (this.#endedByStop(key)) return;
      if (this.#closed || !this.#active.has(key)) return;
      if (hiddenFailure) return this.#failPrompt(key, hiddenFailure);
      await this.#finish(key);
    };
    this.#finishing = this.#finishing.then(finish, finish);
    await this.#finishing;
  }

  #noteAnswer(key: string): Active | undefined {
    const prompt = this.#active.get(key);
    if (!prompt) return undefined;
    const { outputs } = this.#conversation;
    const open = [...this.#active].find(([, { steers, answered }]) => steers && !answered)?.[0];
    const hadOwnTurn =
      open === key && this.#outputsAtEnd !== undefined && outputs > this.#outputsAtEnd;
    if (!prompt.steers || this.#outputsAtEnd !== undefined) this.#outputsAtEnd = outputs;
    const answered = { ...prompt, answered: true, hadOwnTurn };
    this.#active.set(key, answered);
    return answered;
  }

  /**
   * Ends a turn that Antigravity finished. Steering can have come too late for it, and then goes
   * out next. A message that steered nothing anymore ends here by itself.
   */
  async #finish(key: string) {
    const steers = this.#active.get(key)?.steers === true;
    const steering = () => (steers ? [key] : [...this.#acknowledged]);
    const sorted = await this.#queue.hold(() => this.#sortSteering(steering));
    if (this.#endedByStop(key)) return;
    if (this.#closed || !this.#active.has(key)) return;
    const { read, unread, unsure } = sorted;
    let undelivered: readonly string[] = [];
    // What came after a message that waits is newer, and must not overtake it.
    if (unsure.length || (unread.length && this.#queue.holdsUnread(this.#given)))
      ({ undelivered } = this.#putBack([...unsure, ...unread], new Set(unsure)));
    else if (unread.length) {
      this.#queue.sendUnread(unread.flatMap((id) => this.#active.get(id)?.inputs ?? []));
      this.#withdraw(unread);
    }
    this.#settle(steers ? read : [key, ...read], "complete");
    for (const isUnsure of [true, false])
      this.#giveUp(
        {
          undelivered: undelivered.filter((id) => unsure.includes(id) === isUnsure),
          unsure: isUnsure,
        },
        "The turn ended first.",
      );
  }

  /**
   * Sorts steering by whether Antigravity read it before it finished. It still runs, so its
   * transcript can lack a message that it read. Such a message counts as unread only if nothing
   * that Antigravity did can be an answer to it.
   */
  async #sortSteering(steering: () => readonly string[]) {
    const deadline = Date.now() + saveTimeout;
    while (true) {
      const saved = steering().length
        ? await readTranscript(this.#cli.env, this.#nativeRef).catch(() => undefined)
        : undefined;
      const step = saved?.entries.at(-1);
      const asked = saved?.entries.findLast(({ role }) => role === "user")?.turnId;
      const read: string[] = [];
      const unread: string[] = [];
      const unsure: string[] = [];
      // Read last, because steering can be answered while the file is read.
      for (const key of steering()) {
        const prompt = this.#active.get(key);
        if (!prompt) continue;
        const isLastStep =
          step?.role === "assistant" &&
          asked !== undefined &&
          this.#given.has(asked) &&
          this.#conversation.beganBefore(key, step);
        if (saved?.hasInput(key) || prompt.hadOwnTurn) read.push(key);
        else if (prompt.updatesBefore === this.#conversation.updates || isLastStep)
          unread.push(key);
        else unsure.push(key);
      }
      if (!unsure.length || this.#stopping || this.#closed || Date.now() >= deadline)
        return { read, unread, unsure };
      await new Promise((resolve) => setTimeout(resolve, frame));
    }
  }

  #endedByStop(key: string) {
    this.#stopping?.(key);
    return this.#stopping !== undefined;
  }

  #failPrompt(key: string, reason: string) {
    return this.#cutShort(key, reason, (keys) =>
      this.#fail("Antigravity couldn’t finish", reason, keys),
    );
  }

  /** Ends a turn early, with the steering that Antigravity read in it. */
  async #cutShort(key: string, reason: string, settle: (keys: readonly string[]) => void) {
    if (!this.#acknowledged.size) return settle([key]);
    const steering = await this.#queue.hold(() => this.#takeBackUnread([...this.#acknowledged]));
    if (this.#closed) return;
    settle([key, ...steering.read]);
    this.#giveUp(steering, reason);
  }

  /**
   * Returns prompts to the queue that Antigravity ended without reading. Its transcript has every
   * message that it read. If that is missing, damaged or behind, nobody can tell, and the queue
   * says so. The rest, and what other sessions sent, is left to settle.
   */
  async #takeBackUnread(keys: readonly string[]) {
    const saved = await readTranscript(this.#cli.env, this.#nativeRef).catch(() => null);
    const isSaved = ({ inputs }: Active) =>
      inputs.every(({ turnId }) => saved?.hasInput(turnId) === true);
    const wentOn = ({ inputs, steers }: Active) => {
      const last = inputs.at(-1);
      return !steers && last !== undefined && this.#conversation.wentOnAfter(last.turnId);
    };
    const behind = [...this.#active.values()].some((prompt) => wentOn(prompt) && !isSaved(prompt));
    const unread = keys.filter((key) => {
      const prompt = this.#active.get(key);
      return prompt?.inputs.length && !isSaved(prompt) && !wentOn(prompt);
    });
    const inputs = unread.flatMap((key) => this.#active.get(key)?.inputs ?? []);
    const unsure = new Set(saved?.whole && !behind ? [] : inputs.map(({ turnId }) => turnId));
    const { returned, undelivered } = this.#putBack(unread, unsure);
    return {
      read: keys.filter((key) => !unread.includes(key)),
      undelivered,
      returned: unsure.size ? 0 : returned,
      unsure: unsure.size > 0,
    };
  }

  /** Leaves the prompts to settle whose senders have to be told. */
  #putBack(keys: readonly string[], unsure: ReadonlySet<string>) {
    const inputs = keys.flatMap((key) => this.#active.get(key)?.inputs ?? []);
    const { returned, undelivered } = this.#queue.putBack(inputs, unsure);
    const failed = undelivered.map(({ turnId }) => turnId);
    this.#withdraw(keys.filter((key) => !failed.includes(key)));
    return { returned, undelivered: failed };
  }

  /** Takes messages out of the conversation that wait in the queue again. */
  #withdraw(keys: readonly string[]) {
    const waiting = new Set(keys.flatMap((key) => this.#active.get(key)?.turnIds ?? []));
    for (const key of keys) this.#forget(key);
    for (const turnId of waiting) this.#conversation.withdraw(turnId);
    if (waiting.size) {
      const { turn, turnIds = [], ...notes } = this.#notes;
      this.#notes = notes;
      this.#note({
        turnIds: turnIds.filter((id) => !waiting.has(id)),
        ...(turn && !waiting.has(turn.id) ? { turn } : null),
      });
    }
  }

  /** Tells other sessions that Antigravity never read their messages, or may not have. */
  #giveUp(
    { undelivered, unsure }: { undelivered: readonly string[]; unsure: boolean },
    reason: string,
  ) {
    if (undelivered.length)
      this.#settle(
        undelivered,
        "failed",
        (unsure ? readUnknownMessage : neverReadMessage)("Antigravity", reason),
      );
  }

  #forget(key: string) {
    this.#active.delete(key);
    this.#acknowledged.delete(key);
  }

  #recordPromptUsage(result: AcpPromptResult) {
    if (!result.usage) return;
    const prev = this.#notes.usage?.tokens;
    const input = (prev?.input ?? 0) + (result.usage.inputTokens ?? 0);
    const output = (prev?.output ?? 0) + (result.usage.outputTokens ?? 0);
    const cacheRead = (prev?.cacheRead ?? 0) + (result.usage.cachedReadTokens ?? 0);
    const cacheWrite = (prev?.cacheWrite ?? 0) + (result.usage.cachedWriteTokens ?? 0);
    const total =
      result.usage.totalTokens !== undefined
        ? (prev?.total ?? 0) + result.usage.totalTokens
        : input + output + cacheRead + cacheWrite;
    const usage: IntegrationUsage = {
      tokens: { input, output, cacheRead, cacheWrite, total },
      cost: this.#notes.usage?.cost ?? 0,
      ...(this.#notes.usage?.context ? { context: this.#notes.usage.context } : null),
    };
    this.#note({ usage });
    this.#showUsage();
  }

  async #instructions() {
    const { host, workingDirectory } = this.#request;
    return antigravityInstructions(host, workingDirectory);
  }

  #note(notes: Notes) {
    this.#notes = { ...this.#notes, ...notes };
    this.#store.write(this.#notes).catch((error: Error) => {
      console.error("Could not save Antigravity session details", error);
    });
  }

  #start(instructions?: string): Promise<Live> {
    if (this.#live) return Promise.resolve(this.#live);
    if (this.#starting) return this.#starting;
    this.startingSince = Date.now();
    this.#starting = this.#launch(instructions).finally(() => {
      this.#starting = undefined;
      this.startingSince = undefined;
    });
    return this.#starting;
  }

  async #launch(providedInstructions?: string): Promise<Live> {
    const { workingDirectory, host, limitShell } = this.#request;
    const instructions = providedInstructions ?? (await this.#instructions());
    const toolHost = {
      tools: () => host.tools ?? [],
      stopped: () => this.#calls.signal,
      rowOf: async (tool: string, input: Parameters<Conversation["findCall"]>[1]) => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const row = this.#conversation.findCall(tool, input, false);
          if (row) return row;
          await new Promise((resolve) => setTimeout(resolve, frame));
        }
        return this.#conversation.findCall(tool, input, true);
      },
    };
    const mcp = toolHost.tools().length ? await startCakeMcpServer(toolHost) : undefined;
    const pending = isPendingRef(this.#nativeRef);
    const existingOnDisk =
      !pending &&
      (await hasNativeSession(this.#cli.env, this.#nativeRef)) &&
      !(await sessionBelongsToOtherWorkspace(this.#cli.env, this.#nativeRef, workingDirectory));

    let liveRef: Live | undefined;
    const handlers = {
      onSessionUpdate: (notification: Parameters<Conversation["applyUpdate"]>[0]) => {
        if (this.#closed || (liveRef && this.#live !== liveRef)) return;
        const { update } = notification;
        if (update.sessionUpdate === "available_commands_update" && update.availableCommands) {
          this.#commands = slashCommands(update.availableCommands);
          this.#publish();
          return;
        }
        if (update.sessionUpdate === "config_option_update" && update.configOptions) {
          this.#observeConfigOptions(update.configOptions);
          return;
        }
        if (update.sessionUpdate === "usage_update") {
          const used = update.used;
          const size = update.size;
          if (used !== undefined && size !== undefined && size > 0) {
            const existing = this.#notes.usage;
            const usage: IntegrationUsage = {
              tokens: existing?.tokens ?? {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
              cost: update.cost?.amount ?? existing?.cost ?? 0,
              context: {
                tokens: used,
                contextWindow: size,
                percent: Math.min(100, (used / size) * 100),
              },
            };
            this.#note({ usage });
            this.#showUsage();
          }
          return;
        }
        const parts = this.#conversation.applyUpdate(notification);
        for (const part of parts) this.#showSoon(part);
      },
      onRequestPermission: (request: Parameters<typeof answerPermission>[1]) =>
        answerPermission(toolHost, request, this.#request),
      onElicitation: (request: Parameters<typeof answerElicitation>[1]) =>
        answerElicitation(toolHost, request),
      onExit: (reason: string) => {
        if (liveRef && this.#live === liveRef) void this.#onUnexpectedExit(liveRef, reason);
      },
    };

    let opened: Awaited<ReturnType<AntigravityCli["openSession"]>>;
    try {
      opened = await this.#cli.openSession({
        observer: agentProcess(this.#request),
        cwd: workingDirectory,
        ...(existingOnDisk ? { resumeSessionId: this.#nativeRef } : null),
        mcpServers: mcp ? [mcp.server] : [],
        instructions,
        handlers,
        ...(limitShell ? { limitShell } : null),
      });
    } catch (error) {
      await mcp?.close();
      throw error;
    }

    const live: Live = {
      process: opened.process,
      initialize: opened.initialize,
      sessionId: opened.sessionId,
      version: opened.version,
      ...(mcp ? { mcp } : null),
    };
    liveRef = live;

    if (this.#closed) {
      await this.#end(live);
      throw new Error("The session was closed");
    }

    if (opened.sessionId !== this.#nativeRef) {
      const lost =
        !pending && !existingOnDisk && this.#notes.turn !== undefined && !this.#notes.lost;
      if (lost) this.#conversation.notice(deleted);
      if (this.#request.replaceNativeRef) await this.#request.replaceNativeRef(opened.sessionId);
      await this.#store.saved();
      this.#nativeRef = opened.sessionId;
      this.#store = sessionNotes(this.#dataDir, opened.sessionId);
      const nextNotes: Notes = {
        ...this.#notes,
        ...(supportsSystemPromptAppend(opened.initialize)
          ? { instructions: fingerprint(instructions) }
          : null),
        ...(lost ? { lost } : null),
      };
      this.#note(nextNotes);
    } else if (!existingOnDisk && supportsSystemPromptAppend(opened.initialize)) {
      this.#note({ instructions: fingerprint(instructions) });
    }

    this.#live = live;
    this.#observeConfigOptions(opened.setup.configOptions);
    await this.#applySelection(live, this.#selection, opened.setup.configOptions);
    return live;
  }

  async #applySelection(
    live: Live,
    selection: ModelSelection | undefined,
    initialOptions?: readonly AcpConfigOption[] | null,
  ) {
    const { model, effort } = antigravitySelection(selection);
    let latestOptions = initialOptions ?? undefined;
    if (model) {
      const updated = await live.process
        .setConfigOption(live.sessionId, "model", model)
        .catch(() => undefined);
      if (updated) latestOptions = updated;
    }
    if (effort) {
      const updated = await live.process
        .setConfigOption(live.sessionId, "thought_level", effort)
        .catch(() => undefined);
      if (updated) latestOptions = updated;
    }
    if (latestOptions) this.#observeConfigOptions(latestOptions);
  }

  async #end(live: Live) {
    if (this.#live === live) this.#live = undefined;
    await Promise.all([
      live.process.close().catch(() => undefined),
      live.mcp?.close().catch(() => undefined),
    ]);
  }

  async #onUnexpectedExit(live: Live, reason: string) {
    if (this.#live !== live || this.#closed) return;
    await this.#end(live);
    if (!this.#active.size) {
      this.#publish();
      return void this.#queue.advance();
    }
    if (this.#stopping) {
      for (const key of this.#active.keys()) this.#stopping(key);
      return;
    }
    const sorted = await this.#queue.hold(() => this.#takeBackUnread([...this.#active.keys()]));
    if (this.#closed) return;
    const { read, returned, undelivered } = sorted;
    const details = [
      ...(returned ? [returnedNotice("Antigravity", returned)] : []),
      ...(undelivered.length ? [notDeliveredNotice(undelivered.length)] : []),
    ];
    this.#fail(
      "Antigravity stopped unexpectedly",
      `${reason ? `${reason}. ` : ""}${details.join(" ") || "Send a message to continue."}`,
      read,
    );
    this.#giveUp(sorted, "Antigravity stopped unexpectedly.");
  }

  #fail(title: string, reason: string, finished: readonly string[]) {
    this.#conversation.notice({ id: randomUUID(), tone: "error", title, detail: reason });
    this.#queue.onTurnFailed();
    this.#settle(finished, "failed", reason);
  }

  #settle(finished: readonly string[], outcome: Outcome, text = "") {
    const turnIds = finished.flatMap((key) => this.#active.get(key)?.turnIds ?? []);
    const complete = outcome === "complete";
    const answer = this.#conversation.endTurn(turnIds, complete);
    const last = turnIds.at(-1);
    if (last !== undefined)
      this.#note({ turn: { id: last, complete }, turnIds: this.#known(turnIds) });
    for (const key of finished) this.#forget(key);
    if (!this.#active.size) this.#conversation.interrupt();
    this.#publish();
    for (const turnId of turnIds)
      this.#request.emit({
        type: "settled",
        turnId,
        outcome,
        ...(complete ? { result: answer ?? text } : text ? { message: text } : null),
      });
    if (!this.#active.size) void this.#queue.advance();
  }

  // Stopping

  async stop() {
    return this.#queue.stop();
  }

  async #interrupt() {
    this.#calls.abort(new Error("The turn was stopped"));
    this.#calls = new AbortController();
    const live = this.#live;
    if (!live || !this.#active.size) return;
    const running = new Set([...this.#active.keys()].filter((key) => !this.#acknowledged.has(key)));
    const ended = Promise.withResolvers<void>();
    this.#stopping = (key) => {
      running.delete(key);
      if (!running.size) ended.resolve();
    };
    live.process.cancel(live.sessionId);
    await within(stopTimeout, ended.promise);
    // Recycle agy on explicit Stop so an off-by-one/wedged prompt cannot poison later turns. It
    // also reads nothing more then, so its transcript is final.
    await this.#end(live);
    const sorted = await this.#takeBackUnread([...this.#active.keys()]);
    this.#stopping = undefined;
    if (this.#closed) return;
    if (sorted.undelivered.length)
      this.#conversation.notice({
        id: randomUUID(),
        tone: "warning",
        title: "Antigravity stopped before it read everything",
        detail: notDeliveredNotice(sorted.undelivered.length),
      });
    for (const key of sorted.read) {
      const instructions = this.#active.get(key)?.instructions;
      if (instructions !== undefined) this.#note({ instructions });
    }
    this.#settle(sorted.read, "aborted");
    this.#giveUp(sorted, "The turn was stopped first.");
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
      isSaved: (turnId) => this.#saved.hasInput(turnId),
    });
    for (const { turnId } of reconcile) {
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
            "Cake restarted and can’t read all of this conversation, so it can’t tell whether Antigravity finished.",
        });
    }
    if (unfinished.length) await this.#goOn(unfinished);
    this.#publish();
    await this.#queue.advance();
  }

  async #goOn(turnIds: readonly string[]) {
    const key = randomUUID();
    this.#active.set(key, {
      turnIds,
      inputs: [],
      updatesBefore: this.#conversation.updates,
    });
    this.#conversation.resume(turnIds);
    const stops = this.#queue.stops;
    try {
      const live = await this.#start();
      if (this.#queue.stops === stops)
        void this.#runPrompt(live, key, continuationPrompt(resumeText));
      else this.#settle([key], "aborted");
    } catch (error) {
      if (this.#closed) return;
      await this.#queue.failQueued(error);
      this.#settle([key], "failed", messageOf(error));
    }
  }

  async configure(model: ModelSelection) {
    this.#selection = model;
    this.#inUse = undefined;
    const live = this.#live;
    if (live) {
      await this.#applySelection(live, model);
      return;
    }
    this.#publish();
    this.#suggest();
  }

  async close() {
    this.#closed = true;
    this.#queue.close();
    clearTimeout(this.#redraw);
    clearTimeout(this.#suggesting);
    this.#calls.abort(new Error("The session was closed"));
    if (this.#live) await this.#end(this.#live);
    await this.#store.saved();
  }
}
