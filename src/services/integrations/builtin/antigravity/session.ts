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
import { antigravityPrompt, continuationPrompt, fromAnotherSession } from "./input";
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
/** Streaming text is redrawn at most this often. */
const frame = 50;
const suggestAfter = 500;
const statusKey = "antigravity";
const resumeText =
  "Cake restarted while you were working on the previous message. Continue from where you stopped. Don’t repeat work that is already done.";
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

interface Active {
  readonly turnIds: readonly string[];
  readonly input?: IntegrationInput;
  readonly instructions?: string;
}

class Stopped extends Error {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const notDelivered = (count: number) =>
  count === 1
    ? "A message from another session wasn’t delivered, and won’t be sent later."
    : `${count} messages from other sessions weren’t delivered, and won’t be sent later.`;
const neverRead = (reason: string) =>
  `Antigravity never read this message, and Cake won’t send it again. ${reason}`;
const unsentNotice = "antigravity-unsent";

type Outcome = "complete" | "failed" | "aborted";

/**
 * One Cake session on the user's Antigravity CLI over ACP. Cake holds the queue and sends one
 * message at a time, starting `agy acp` lazily when the first message arrives so viewing a
 * session costs nothing.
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
  readonly #active = new Map<string, Active>();
  readonly #pending: IntegrationInput[] = [];
  readonly #canceled = new Set<string>();
  #paused = false;
  #released: string | undefined;
  #sending = false;
  #stops = 0;
  #stopping = false;
  #calls = new AbortController();
  #idle: (() => void)[] = [];
  #closed = false;

  readonly #changed = new Map<string, IntegrationPart>();
  #redraw: NodeJS.Timeout | undefined;
  readonly #suggesting: NodeJS.Timeout;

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
      queuePaused: this.#paused,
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

  async submit(input: IntegrationInput) {
    const { turnId, text, displayText = text, delivery } = input;
    const stops = this.#stops;
    if ((await this.receipt(turnId)) !== undefined) return;
    refuseCommand(displayText.trim());
    const running = delivery === "steer" ? this.#steerable() : undefined;
    if (running) return void this.#send(running, input, "", true);
    if (this.#active.size || this.#sending || (this.#paused && delivery !== "prompt")) {
      this.#pending.push({ ...input, delivery: "follow-up" });
      this.#publish();
      return;
    }
    this.#sending = true;
    try {
      const instructions = await this.#instructions();
      const live = await this.#start(instructions);
      if (this.#stops !== stops) throw new Stopped("Stopped before Antigravity started");
      if (this.#paused && delivery !== "prompt") {
        this.#pending.unshift({ ...input, delivery: "follow-up" });
        return this.#publish();
      }
      this.#send(live, input, instructions, false);
      if (input.metadata?.resumeQueue === true) this.#paused = false;
    } finally {
      this.#sending = false;
      void this.#advance();
    }
  }

  #steerable(): Live | undefined {
    const live = this.#active.size && !this.#stopping ? this.#live : undefined;
    return live && supportsPromptSteer(live.version) ? live : undefined;
  }

  #send(live: Live, input: IntegrationInput, instructions: string, steer: boolean) {
    const { turnId, metadata } = input;
    const current = fingerprint(instructions);
    const updated = !steer && instructions !== "" && current !== this.#notes.instructions;
    const notes = updated ? [changedInstructions(instructions)] : [];
    const blocks = antigravityPrompt(input, notes);
    const queued = this.#pending.findIndex((other) => other.turnId === turnId);
    if (queued >= 0) this.#pending.splice(queued, 1);
    if (this.#released === turnId) this.#released = undefined;
    this.#active.set(turnId, {
      turnIds: [turnId],
      input,
      ...(updated ? { instructions: current } : null),
    });
    this.#conversation.clearNotice(unsentNotice);
    const rawText = blocks
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n\n");
    const images = blocks.flatMap((block) =>
      block.type === "image" ? [{ data: block.data, mimeType: block.mimeType }] : [],
    );
    this.#conversation.addUser(turnId, rawText, images, { markdown: metadata?.markdown === true });
    this.#rememberTurn(turnId);
    this.#publish();
    void this.#runPrompt(live, turnId, blocks);
  }

  #rememberTurn(turnId: string) {
    const existing = this.#notes.turnIds ?? [];
    const turnIds = existing.includes(turnId) ? existing : [...existing, turnId];
    this.#note({ turn: { id: turnId, complete: false }, turnIds });
  }

  async #runPrompt(live: Live, key: string, blocks: ReturnType<typeof antigravityPrompt>) {
    const startIndex = await readLastStepIndex(this.#cli.env, live.sessionId);
    let result: AcpPromptResult;
    try {
      result = await live.process.prompt(live.sessionId, blocks);
    } catch (error) {
      if (this.#closed || !this.#active.has(key)) return;
      if (this.#stopping) return this.#settle([key], "aborted");
      this.#fail("Antigravity couldn’t finish", messageOf(error), [key]);
      return;
    }
    if (this.#closed || !this.#active.has(key)) return;
    const instructions = this.#active.get(key)?.instructions;
    if (instructions !== undefined) this.#note({ instructions });
    this.#recordPromptUsage(result);
    if (this.#stopping || result.stopReason === "cancelled") return this.#settle([key], "aborted");
    const hiddenFailure = await checkPromptFailure(
      this.#cli.env,
      live.sessionId,
      startIndex,
      result.stopReason,
    );
    if (hiddenFailure) return this.#fail("Antigravity couldn’t finish", hiddenFailure, [key]);
    this.#settle([key], "complete");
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
    this.#starting ??= this.#launch(instructions).finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #launch(providedInstructions?: string): Promise<Live> {
    const { workingDirectory, host } = this.#request;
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
        answerPermission(toolHost, request),
      onElicitation: (request: Parameters<typeof answerElicitation>[1]) =>
        answerElicitation(toolHost, request),
      onExit: (reason: string) => {
        if (liveRef && this.#live === liveRef) void this.#onUnexpectedExit(liveRef, reason);
      },
    };

    let opened: Awaited<ReturnType<AntigravityCli["openSession"]>>;
    try {
      opened = await this.#cli.openSession({
        cwd: workingDirectory,
        ...(existingOnDisk ? { resumeSessionId: this.#nativeRef } : null),
        mcpServers: mcp ? [mcp.server] : [],
        instructions,
        handlers,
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
      return void this.#advance();
    }
    if (this.#stopping) return this.#settle([...this.#active.keys()], "aborted");
    const sent = [...this.#active.keys()];
    const saved = await readTranscript(this.#cli.env, this.#nativeRef).catch(() => null);
    if (this.#closed) return;
    const stopped = reason ? `${reason}. ` : "";
    const unsaved = saved ? sent.filter((turnId) => !saved.hasInput(turnId)) : [];
    const { returned, undelivered } = this.#putBack(unsaved);
    const details = [
      ...(returned
        ? [
            `${returned === 1 ? "A message" : `${returned} messages`} that Antigravity hadn’t saved went back to the queue. Resume the queue to continue.`,
          ]
        : []),
      ...(undelivered.length ? [notDelivered(undelivered.length)] : []),
    ];
    this.#fail(
      "Antigravity stopped unexpectedly",
      `${stopped}${details.join(" ") || "Send a message to continue."}`,
      sent.filter((id) => this.#active.has(id) && !undelivered.includes(id)),
    );
    if (undelivered.length)
      this.#settle(undelivered, "failed", neverRead("Antigravity stopped unexpectedly."));
  }

  #putBack(turnIds: readonly string[]) {
    const undelivered: string[] = [];
    const inputs = turnIds.flatMap((turnId) => {
      const input = this.#active.get(turnId)?.input;
      if (!input) return [];
      if (fromAnotherSession(input)) {
        undelivered.push(turnId);
        return [];
      }
      this.#active.delete(turnId);
      this.#conversation.withdraw(turnId);
      return [{ ...input, delivery: "follow-up" as const }];
    });
    this.#pending.unshift(...inputs);
    return { returned: inputs.length, undelivered };
  }

  #fail(title: string, reason: string, finished: readonly string[] = [...this.#active.keys()]) {
    this.#conversation.notice({ id: randomUUID(), tone: "error", title, detail: reason });
    this.#released = undefined;
    if (this.#pending.some((input) => !fromAnotherSession(input))) this.#paused = true;
    this.#settle(finished, "failed", reason);
  }

  #settle(finished: readonly string[], outcome: Outcome, text = "") {
    const turnIds = finished.flatMap((key) => this.#active.get(key)?.turnIds ?? []);
    const complete = outcome === "complete";
    const answer = this.#conversation.endTurn(turnIds, complete);
    const last = turnIds.at(-1);
    if (last !== undefined) this.#note({ turn: { id: last, complete } });
    for (const key of finished) this.#active.delete(key);
    if (!this.#active.size) this.#conversation.interrupt();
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

  // Stopping and queue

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
    if (!live || !this.#active.size) return;
    this.#stopping = true;
    const idle = new Promise<void>((resolve) => {
      this.#idle.push(resolve);
    });
    live.process.cancel(live.sessionId);
    const stopped = await within(
      stopTimeout,
      idle.then(() => true),
    );
    // Recycle agy on explicit Stop so an off-by-one/wedged prompt cannot poison later turns.
    await this.#end(live);
    if (!stopped && this.#active.size) this.#settle([...this.#active.keys()], "aborted");
    this.#stopping = false;
  }

  #nextUp() {
    const [first] = this.#pending;
    return this.#paused && first?.turnId !== this.#released ? undefined : first;
  }

  async #advance() {
    if (this.#active.size || this.#sending || this.#closed) return;
    const first = this.#nextUp();
    if (!first) return;
    this.#sending = true;
    let next: IntegrationInput | undefined;
    try {
      const instructions = await this.#instructions();
      const live = await this.#start(instructions);
      if (!this.#active.size) next = this.#nextUp();
      if (next) return this.#send(live, next, instructions, false);
    } catch (error) {
      if (!this.#closed) this.#notSent(error, next);
      return;
    } finally {
      this.#sending = false;
    }
    if (next) await this.#advance();
  }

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
          error instanceof AntigravityUnavailable
            ? "Antigravity couldn’t start"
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

  #take(turnId: string): IntegrationInput {
    const index = this.#pending.findIndex((input) => input.turnId === turnId);
    const [input] = index < 0 ? [] : this.#pending.splice(index, 1);
    if (!input) throw new Error("That message is no longer queued");
    return input;
  }

  readonly queue: IntegrationQueue = {
    list: async () => [...this.#pending],
    remove: async (turnId) => {
      this.#take(turnId);
      this.#canceled.add(turnId);
      this.#publish();
      this.#request.emit({ type: "settled", turnId, outcome: "aborted" });
    },
    edit: async (turnId, text) => {
      const index = this.#pending.findIndex((input) => input.turnId === turnId);
      const input = this.#pending[index];
      if (!input) throw new Error("That message is no longer queued");
      refuseCommand(text.trim());
      this.#pending[index] = { ...input, text, displayText: text };
    },
    move: async (turnId, beforeTurnId) => {
      const input = this.#take(turnId);
      const index = this.#pending.findIndex((other) => other.turnId === beforeTurnId);
      this.#pending.splice(index < 0 ? this.#pending.length : index, 0, input);
    },
    pause: async (paused) => {
      this.#paused = paused;
      this.#publish();
      void this.#advance();
    },
    steer: async (turnId) => {
      const input = this.#pending.find((other) => other.turnId === turnId);
      if (!input) throw new Error("That message is no longer queued");
      const running = this.#steerable();
      if (!running) throw new Error("Antigravity isn’t working now. The message is still queued.");
      this.#send(running, input, "", true);
    },
    sendNow: async (turnId) => {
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
    const consumed =
      this.#active.has(turnId) ||
      this.#conversation.hasInput(turnId) ||
      this.#saved.hasInput(turnId);
    return consumed ? "consumed" : undefined;
  }

  async recover(inputs: readonly IntegrationInput[], paused: boolean) {
    const { whole } = this.#saved;
    const unfinished: string[] = [];
    for (const input of inputs) {
      const { turnId } = input;
      const waits = whole || paused || !fromAnotherSession(input);
      if (!this.#saved.hasInput(turnId) && waits) {
        this.#pending.push({ ...input, delivery: "follow-up" });
        continue;
      }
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
    this.#paused = (paused || !whole) && this.#pending.length > 0;
    if (unfinished.length) await this.#goOn(unfinished);
    this.#publish();
    await this.#advance();
  }

  async #goOn(turnIds: readonly string[]) {
    const key = randomUUID();
    this.#active.set(key, { turnIds });
    this.#conversation.resume(turnIds);
    const stops = this.#stops;
    try {
      const live = await this.#start();
      if (this.#stops === stops) void this.#runPrompt(live, key, continuationPrompt(resumeText));
      else this.#settle([key], "aborted");
    } catch (error) {
      if (this.#closed) return;
      this.#notSent(error, undefined);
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
    clearTimeout(this.#redraw);
    clearTimeout(this.#suggesting);
    this.#calls.abort(new Error("The session was closed"));
    if (this.#live) await this.#end(this.#live);
    await this.#store.saved();
  }
}
