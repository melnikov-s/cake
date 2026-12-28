import { Option, Schema } from "effect";
import type {
  IntegrationInput,
  IntegrationQueue,
  IntegrationSession,
  IntegrationSnapshot,
  Json,
  ModelSelection,
  OpenSessionRequest,
} from "../../../../integration-sdk";
import { startCodex, type CodexServer } from "../../codex-server";
import { queueUnsentNoticeId } from "../../../../contracts/conversations/conversation-notice";
import { QueueStopped, SessionQueue } from "../../host-queue";
import { frameIntegrationInput } from "../../input-context";
import { completedReply } from "../../projection";
import { Conversation, usageOf } from "./conversation";
import { pending, receipts, replay, type Notes } from "./history";
import { hydrateImage } from "./images";
import { provider, sandbox, signedIn } from "./models";
import { Call, Item, Notice, Thread, type Turn, Usage } from "./protocol";

type Outcome = "complete" | "failed" | "aborted";
class Active {
  id?: string;
  readonly inputs: string[] = [];
  readonly seen = new Set<string>();
  readonly calls = new AbortController();
  readonly ended = Promise.withResolvers<Outcome>();
  readonly images: Promise<void>[] = [];
  stopping = false;
  compacted = false;
  constructor(readonly compact = false) {}
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const started = Schema.Struct({ turn: Schema.Struct({ id: Schema.NonEmptyString }) });

export class CodexSession implements IntegrationSession {
  readonly #request: OpenSessionRequest;
  readonly #env: NodeJS.ProcessEnv;
  readonly #dir: string | undefined;
  readonly #queue: SessionQueue<CodexServer>;
  readonly queue: IntegrationQueue;
  readonly #conversation: Conversation;
  readonly #lifetime = new AbortController();
  readonly extensions = ["compact", "compactIfIdle"];
  #model: ModelSelection | undefined;
  #effective: { model: string; effort?: string | null } | undefined;
  #active: Active | undefined;
  #server: CodexServer | undefined;
  #attached = false;
  #ref: string;
  #notes: Notes = { attempts: [] };
  #store: ReturnType<typeof receipts>;
  #loading = true;
  startingSince: number | undefined;

  constructor(env: NodeJS.ProcessEnv, request: OpenSessionRequest, dir: string | undefined) {
    this.#request = request;
    this.#env = env;
    this.#dir = dir;
    this.#ref = request.nativeRef;
    this.#model = request.model;
    this.#store = receipts(dir, this.#ref);
    this.#conversation = new Conversation((part) => {
      if (!this.#loading && !this.#queue.closed) request.emit({ type: "part-updated", part });
    });
    this.#queue = new SessionQueue<CodexServer>({
      name: "Codex",
      hasActive: () => !!this.#active,
      prepare: () => this.#prepare(),
      send: (server, input) => this.#send(server, input, false),
      canSteer: () => !!this.#active?.id && !this.#active.stopping && !this.#active.compact,
      steer: async (input) => {
        if (!this.#server) throw new Error("Codex is no longer running.");
        await this.#send(this.#server, input, true);
      },
      interrupt: () => this.#interrupt(),
      isConsumed: (id) => this.#consumed(id),
      publish: () => this.#publish(),
      emit: request.emit,
      onUnsentNotice: (notice) => {
        if (notice) this.#conversation.put(notice);
        else this.#conversation.parts.delete(queueUnsentNoticeId);
      },
    });
    this.queue = this.#queue.queue;
  }

  get nativeRef() {
    return this.#ref;
  }
  async open() {
    if (this.#request.refusal)
      throw new Error(
        "Codex can’t enforce Cake’s per-command checks in permanent chats. Choose a Project Session.",
      );
    if (!this.#ref.startsWith(pending)) {
      this.#notes = await this.#store.read();
      const server = await this.#connect();
      await replay(this.#env, server, this.#ref, this.#notes, this.#conversation);
    }
    this.#loading = false;
    return this;
  }

  #consumed(id: string) {
    return this.#notes.attempts.some((a) => a.id === id);
  }
  receipt(id: string) {
    return this.#queue.receipt(id);
  }
  submit(input: IntegrationInput, signal?: AbortSignal) {
    return this.#queue.submit(input, signal);
  }
  stop() {
    return this.#queue.stop();
  }
  async snapshot() {
    return this.#snapshot();
  }
  async history(cursor: string) {
    return this.#conversation.snapshot(cursor);
  }
  #snapshot(): IntegrationSnapshot {
    const modelId = this.#model?.modelId ?? this.#effective?.model;
    return {
      ...this.#conversation.snapshot(),
      streaming: !!this.#active,
      activeTurnIds: [...(this.#active?.inputs ?? [])],
      queuePaused: this.#queue.paused,
      commands: [{ name: "compact", description: "Compact this Codex thread" }],
      ...(modelId
        ? {
            model: {
              ...this.#model,
              provider,
              modelId,
              name: this.#effective?.model ?? modelId,
              ...(this.#effective
                ? { effectiveOptions: { effort: this.#effective.effort ?? null } }
                : null),
            },
          }
        : null),
    };
  }
  #publish() {
    if (!this.#queue.closed) this.#request.emit({ type: "snapshot", snapshot: this.#snapshot() });
  }

  async configure(model: ModelSelection) {
    if (this.#active || this.#queue.sending)
      throw new Error("Wait for Codex to finish before changing models.");
    sandbox(model, this.#request.readOnly);
    const server = this.#server;
    this.#server = undefined;
    await server?.close();
    this.#effective = undefined;
    this.#model = model;
    this.#publish();
  }

  async #connect() {
    const server = await startCodex(this.#env, this.#lifetime.signal, {
      cwd: this.#request.workingDirectory,
      session: {
        notice: (method, params) => this.#notice(method, params),
        call: (method, params) => this.#call(method, params),
        exited: (error) => {
          this.#server = undefined;
          if (this.#active) this.#end(this.#active, "failed", error.message);
        },
      },
    });
    this.#server = server;
    this.#attached = false;
    await signedIn(server);
    return server;
  }

  async #prepare() {
    this.startingSince = Date.now();
    try {
      if (this.#attached && this.#server) return this.#server;
      const { host, workingDirectory, readOnly, replaceNativeRef } = this.#request;
      const { instructions, skills = [] } = await host.resources();
      const developerInstructions = [
        instructions,
        ...skills.map((s) => `- ${s.name}: ${s.description} (${s.path})`),
      ].join("\n");
      const server = this.#server ?? (await this.#connect());
      const fresh = this.#ref.startsWith(pending);
      const thread = await server.request(fresh ? "thread/start" : "thread/resume", Thread, {
        cwd: workingDirectory,
        approvalPolicy: "never",
        sandbox: sandbox(this.#model, readOnly),
        developerInstructions,
        ...(this.#model?.modelId ? { model: this.#model.modelId } : null),
        ...(fresh
          ? {
              historyMode: "paginated",
              dynamicTools: (host.tools ?? []).map(({ name, description, parameters }) => ({
                type: "function",
                name,
                description,
                inputSchema: { ...parameters, type: "object" },
                deferLoading: false,
              })),
            }
          : { threadId: this.#ref, excludeTurns: true }),
      });
      if (fresh) {
        const id = thread.thread.id;
        const store = receipts(this.#dir, id);
        await store.save(this.#notes);
        await replaceNativeRef?.(id);
        this.#ref = id;
        this.#store = store;
      }
      this.#attached = true;
      this.#effective = { model: thread.model, effort: thread.reasoningEffort ?? null };
      return server;
    } catch (error) {
      await this.#server?.close();
      this.#server = undefined;
      throw error;
    } finally {
      this.startingSince = undefined;
    }
  }

  async #call(method: string, params: Json): Promise<Json> {
    const active = this.#active;
    if (
      method !== "item/tool/call" ||
      !Schema.is(Call)(params) ||
      params.namespace ||
      params.threadId !== this.#ref ||
      !active ||
      active.stopping ||
      params.turnId !== active.id
    )
      throw new Error("Unknown Codex call");
    try {
      const tool = this.#request.host.tools?.find((t) => t.name === params.tool);
      if (!tool) throw new Error("Cake did not grant this session that tool.");
      const result = await tool.call(params.arguments, {
        callId: params.callId,
        signal: active.calls.signal,
      });
      return {
        success: true,
        contentItems: result.content.map((c): Json =>
          c.type === "text"
            ? { type: "inputText", text: c.text }
            : { type: "inputImage", imageUrl: `data:${c.mimeType};base64,${c.data}` },
        ),
      };
    } catch (error) {
      return { success: false, contentItems: [{ type: "inputText", text: message(error) }] };
    }
  }

  async #send(server: CodexServer, input: IntegrationInput, steer: boolean) {
    const compact = (input.displayText ?? input.text).trim() === "/compact";
    const active = steer ? this.#active : new Active(compact);
    if (!active || active.stopping || (steer && !active.id))
      throw new Error("That Codex turn has ended.");
    if (steer && compact) throw new Error("Compact between turns, not while steering.");
    const { turnId: id } = input;
    const frame = (this.#request.host.input?.frame ?? frameIntegrationInput)(input);
    const attempt = {
      id,
      ...(active.id ? { native: active.id } : null),
      ...(input.metadata?.markdown === true ? { markdown: true } : null),
    };
    this.#active = active;
    active.inputs.push(id);
    this.#notes = { ...this.#notes, attempts: [...this.#notes.attempts, attempt] };
    this.#publish();
    try {
      await this.#store.save(this.#notes);
      if (this.#queue.closed || this.#active !== active || active.stopping) return;
      if (compact) {
        await server.request("thread/compact/start", Schema.Unknown, { threadId: this.#ref });
        return;
      }
      const params = {
        threadId: this.#ref,
        clientUserMessageId: id,
        input: [
          { type: "text", text: frame.text },
          ...frame.images.map((image) => ({
            type: "image",
            url: `data:${image.mimeType};base64,${image.data}`,
          })),
        ],
      };
      if (steer && active.id) {
        await server.request("turn/steer", Schema.Unknown, {
          ...params,
          expectedTurnId: active.id,
        });
      } else {
        const { modelId, options } = this.#model ?? {};
        const { turn } = await server.request("turn/start", started, {
          ...params,
          ...(modelId ? { model: modelId } : null),
          ...(options?.effort ? { effort: options.effort } : null),
        });
        active.id = turn.id;
        this.#notes = {
          ...this.#notes,
          attempts: this.#notes.attempts.map((a) => (a.id === id ? { ...a, native: turn.id } : a)),
        };
      }
    } catch (error) {
      if (this.#active !== active) return;
      if (steer) {
        active.inputs.splice(active.inputs.indexOf(id), 1);
        this.#request.emit({
          type: "settled",
          turnId: id,
          outcome: "failed",
          message: message(error),
        });
        this.#publish();
      } else this.#end(active, "failed", message(error));
    }
  }

  #notice(method: string, params: Json) {
    const value = Option.getOrUndefined(Schema.decodeUnknownOption(Notice)(params));
    if (!value || value.threadId !== this.#ref) return;
    const { turn, turnId, itemId, delta, threadSettings, tokenUsage } = value;
    if (method === "thread/settings/updated" && threadSettings) {
      this.#effective = threadSettings;
      this.#publish();
    }
    if (method === "thread/tokenUsage/updated") {
      const usage = Option.getOrUndefined(Schema.decodeUnknownOption(Usage)(tokenUsage));
      if (!usage) return;
      this.#notes = { ...this.#notes, usage };
      this.#conversation.usage = usageOf(usage);
      this.#request.emit({ type: "usage-updated", usage: this.#conversation.usage });
    }
    const active = this.#active;
    if (!active || this.#queue.closed) return;
    if (method === "turn/started" && turn) active.id ??= turn.id;
    if (!active.id || active.id !== (turnId ?? turn?.id)) return;
    if (method === "turn/completed" && turn) {
      void this.#complete(active, turn);
    } else if (method === "item/started" || method === "item/completed") {
      const item = value.item;
      if (!Schema.is(Item)(item)) return;
      const done = method === "item/completed";
      if (item.type === "contextCompaction" && done) active.compacted = true;
      if (
        item.type === "imageGeneration" &&
        done &&
        item.status === "completed" &&
        !item.result &&
        this.#server
      ) {
        this.#conversation.item(item, false);
        active.images.push(
          hydrateImage(this.#env, this.#server, this.#ref, active.id, item).then((full) => {
            if (this.#active === active) this.#conversation.item(full, true);
          }),
        );
        return;
      }
      const id = item.type === "userMessage" ? (item.clientId ?? active.inputs[0]) : undefined;
      if (id) active.seen.add(id);
      this.#conversation.item(
        item,
        done,
        id,
        id ? this.#notes.attempts.find((a) => a.id === id)?.markdown : false,
      );
    } else if (itemId && delta) this.#conversation.delta(method, itemId, delta);
  }

  async #complete(active: Active, turn: Turn) {
    await Promise.all(active.images);
    if (this.#active !== active) return;
    this.#end(
      active,
      turn.status === "completed"
        ? "complete"
        : turn.status === "interrupted"
          ? "aborted"
          : "failed",
      turn.error?.message,
    );
  }

  #end(active: Active, outcome: Outcome, reason?: string) {
    if (this.#active !== active) return;
    this.#active = undefined;
    active.calls.abort();
    if (active.stopping) outcome = "aborted";
    const read = active.inputs.filter((id, index) => index === 0 || active.seen.has(id));
    const result = this.#conversation.finish(read, outcome === "complete");
    if (outcome === "failed") {
      this.#queue.onTurnFailed();
      this.#conversation.put({
        kind: "notice",
        id: (active.id ?? active.inputs[0]) + ":end",
        tone: "error",
        title: "Codex couldn’t finish",
        ...(reason ? { detail: reason } : null),
      });
    }
    void this.#store.save(this.#notes).catch(() =>
      this.#conversation.put({
        kind: "notice",
        id: "save-failed",
        tone: "error",
        title: "Cake couldn’t save the Codex delivery receipts.",
      }),
    );
    this.#publish();
    for (const [index, turnId] of active.inputs.entries()) {
      const unread = index > 0 && !active.seen.has(turnId);
      this.#request.emit({
        type: "settled",
        turnId,
        ...(unread
          ? {
              outcome: "failed" as const,
              message:
                "Codex didn’t confirm reading this steering message. Cake won’t send it again.",
            }
          : {
              outcome,
              ...(reason ? { message: reason } : null),
              ...(result !== undefined ? { result } : null),
            }),
      });
    }
    active.ended.resolve(outcome);
    void this.#queue.advance();
  }

  async #interrupt() {
    const active = this.#active;
    const server = this.#server;
    if (!active || !server) return;
    active.stopping = true;
    active.calls.abort();
    if (active.id) {
      try {
        await server.request(
          "turn/interrupt",
          Schema.Unknown,
          { threadId: this.#ref, turnId: active.id },
          5000,
        );
        await Promise.race([
          active.ended.promise,
          new Promise((resolve) => setTimeout(resolve, 5000).unref()),
        ]);
      } catch {
        /* A hung process is stopped below. */
      }
    }
    if (this.#active === active) {
      this.#server = undefined;
      await server.close();
      this.#end(active, "aborted");
    }
  }

  async recover(inputs: readonly IntegrationInput[], paused: boolean) {
    const consumed = this.#queue.queueRecovered(inputs, {
      paused,
      whole: true,
      isSaved: (id) => this.#consumed(id),
    });
    for (const { turnId } of consumed) {
      const result = completedReply(this.#snapshot(), turnId);
      if (result !== undefined)
        this.#request.emit({ type: "settled", turnId, outcome: "complete", result });
      else {
        const reason =
          "Cake restarted before it could confirm that Codex finished. The message wasn’t sent again.";
        this.#conversation.put({
          kind: "notice",
          id: turnId + ":recovery",
          tone: "warning",
          title: reason,
        });
        this.#request.emit({
          type: "settled",
          turnId,
          outcome: paused ? "aborted" : "failed",
          message: reason,
        });
      }
    }
    this.#publish();
    await this.#queue.advance();
  }

  async invoke(operation: string, args: readonly Json[]) {
    if (operation !== "compact" && operation !== "compactIfIdle")
      throw new Error("Unknown Codex operation.");
    const idle = operation === "compactIfIdle";
    if (args.some(Boolean)) throw new Error("Codex doesn’t accept custom compaction instructions.");
    if (this.#queue.sending || this.#active) {
      if (idle) return { status: "busy" };
      throw new Error("Wait for Codex to finish before compacting.");
    }
    if (this.#ref.startsWith(pending)) return idle ? { status: "unchanged" } : undefined;
    const active = new Active(true);
    this.#active = active;
    try {
      const server = await this.#prepare();
      if (this.#active !== active) throw new QueueStopped("Compaction stopped.");
      await server.request("thread/compact/start", Schema.Unknown, { threadId: this.#ref });
      if ((await active.ended.promise) !== "complete")
        throw new Error("Codex didn’t finish compacting.");
      return idle ? { status: active.compacted ? "compacted" : "unchanged" } : undefined;
    } catch (error) {
      this.#end(active, "failed", message(error));
      throw error;
    }
  }

  async close() {
    this.#queue.close();
    this.#active?.calls.abort();
    this.#active?.ended.resolve("aborted");
    const closing = this.#server?.close();
    this.#lifetime.abort();
    await closing;
    await this.#store.flush();
  }
}
